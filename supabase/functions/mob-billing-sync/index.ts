// mob-billing-sync — sincronização automática de bloqueio Sennx Evolutia
// → Sennx Mobilidade.
//
// A Sennx Evolutia (financeiro) chama esta função quando a fatura do cliente
// vence há mais de 7 dias (bloqueio) ou quando o pagamento é confirmado
// (desbloqueio). A função atualiza mob_config 'operacao_status', que é a
// fonte da verdade do bloqueio lida por mob-webhook, mob-orchestrator, as
// RPCs de despacho e a Central. O formato da chave NÃO muda: só passam a
// existir os campos origem/motivo/fatura_id/atualizado_em no valor.
//
// verify_jwt = false em supabase/config.toml: a autenticação é HMAC-SHA256
// com o segredo MOB_BILLING_SYNC_SECRET (o mesmo segredo é configurado no
// lado Sennx, que assina cada chamada). O segredo é lido SOMENTE de
// Deno.env e nunca é devolvido na resposta nem registrado em log.
//
// Autenticação (cada chamada, inclusive {action:"status"}):
//   headers: X-Mob-Sync-Timestamp (unix, segundos) e
//            X-Mob-Sync-Signature: sha256=<hex>
//   assinatura = HMAC-SHA256(segredo, timestamp + "." + corpo_bruto)
//   janela de timestamp: ±5 minutos (anti-replay).
//
// Contrato de entrada (sync):
//   { event_id (uuid), tipo ("bloqueio"|"desbloqueio"),
//     empresa: { sennx_company_id (uuid, obrigatório), nome (opcional) },
//     motivo, fatura_id (opcional), vencimento (opcional), dias_atraso,
//     emitido_em }
// Respostas:
//   200 {ok:true, aplicado:true, status, event_id} — aplicado
//   200 {ok:true, aplicado:false, motivo:"evento_duplicado"} — idempotente
//   401 {ok:false, erro:"assinatura_invalida"}
//   400 {ok:false, erro:"payload_invalido"}
//   404 {ok:false, erro:"empresa_nao_encontrada"}
//   500 {ok:false, erro:"segredo_nao_configurado"} — segredo ainda não
//       configurado no Supabase (ver README/CONTRACT).
//
// Mapeamento de empresa: mob_config 'empresa' =
// {"sennx_company_id":"...","nome":"..."}. Se não há mapeamento, o primeiro
// sync ADOTA o mapeamento (com log); syncs seguintes exigem correspondência
// exata, senão 404.
//
// Auditoria (migration 0005): mob_sync_eventos (idempotência por event_id)
// e mob_bloqueios_log (status anterior/novo, origem, fatura, hash).
//
// POST {action:"status"} (com a mesma assinatura) devolve o
// operacao_status atual, sem gravar nada.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  getSupabaseClient,
  jsonResponse,
} from "../_shared/mob.ts";

const JANELA_TIMESTAMP_SEGUNDOS = 5 * 60;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Comparação em tempo constante para não vazar o HMAC por timing. */
function comparacaoSegura(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

interface EmpresaMapeada {
  sennx_company_id: string;
  nome?: string | null;
}

async function lerEmpresa(
  supabase: any,
): Promise<EmpresaMapeada | null> {
  const { data } = await supabase
    .from("mob_config")
    .select("value")
    .eq("key", "empresa")
    .maybeSingle();
  const v = (data?.value ?? {}) as EmpresaMapeada;
  if (typeof v.sennx_company_id === "string" && UUID_RE.test(v.sennx_company_id)) {
    return { sennx_company_id: v.sennx_company_id, nome: v.nome ?? null };
  }
  return null;
}

async function lerOperacaoStatus(
  supabase: any,
): Promise<{ status: string; [key: string]: unknown }> {
  const { data } = await supabase
    .from("mob_config")
    .select("value")
    .eq("key", "operacao_status")
    .maybeSingle();
  const v = (data?.value ?? {}) as { status?: unknown; [key: string]: unknown };
  return {
    ...v,
    status: v.status === "bloqueada" ? "bloqueada" : "ativa",
  };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, erro: "Use POST." }, 405);
  }

  const segredo = Deno.env.get("MOB_BILLING_SYNC_SECRET") ?? "";
  if (!segredo) {
    console.error(
      "[mob-billing-sync] MOB_BILLING_SYNC_SECRET não configurado.",
    );
    return jsonResponse({ ok: false, erro: "segredo_nao_configurado" }, 500);
  }

  // ---------- Autenticação HMAC (antes de qualquer outra leitura) ----------
  const timestampHeader = req.headers.get("X-Mob-Sync-Timestamp") ?? "";
  const signatureHeader = req.headers.get("X-Mob-Sync-Signature") ?? "";
  const rawBody = await req.text();

  const timestamp = Number(timestampHeader);
  const agoraSeg = Math.floor(Date.now() / 1000);
  if (
    !Number.isInteger(timestamp) ||
    Math.abs(agoraSeg - timestamp) > JANELA_TIMESTAMP_SEGUNDOS
  ) {
    return jsonResponse({ ok: false, erro: "assinatura_invalida" }, 401);
  }
  const esperado = await hmacHex(segredo, `${timestampHeader}.${rawBody}`);
  const recebido = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : "";
  if (!recebido || !comparacaoSegura(recebido.toLowerCase(), esperado)) {
    return jsonResponse({ ok: false, erro: "assinatura_invalida" }, 401);
  }

  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, erro: "payload_invalido" }, 400);
  }

  let supabase: any;
  try {
    supabase = getSupabaseClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return jsonResponse({ ok: false, erro: message }, 500);
  }

  try {
    // ---------- Ação opcional: status atual (só leitura) ----------
    if (body?.action === "status") {
      const atual = await lerOperacaoStatus(supabase);
      return jsonResponse({
        ok: true,
        status: atual.status,
        origem: atual.origem ?? null,
        motivo: atual.motivo ?? null,
        fatura_id: atual.fatura_id ?? null,
        atualizado_em: atual.atualizado_em ?? null,
      });
    }

    // ---------- Validação do payload de sync ----------
    const eventId = body?.event_id;
    const tipo = body?.tipo;
    const empresa = body?.empresa ?? {};
    const sennxCompanyId = empresa?.sennx_company_id;
    if (
      typeof eventId !== "string" ||
      !UUID_RE.test(eventId) ||
      (tipo !== "bloqueio" && tipo !== "desbloqueio") ||
      typeof sennxCompanyId !== "string" ||
      !UUID_RE.test(sennxCompanyId)
    ) {
      return jsonResponse({ ok: false, erro: "payload_invalido" }, 400);
    }
    const motivo =
      typeof body?.motivo === "string" && body.motivo.trim()
        ? body.motivo.trim()
        : tipo === "bloqueio"
          ? "Fatura vencida há mais de 7 dias (Sennx Evolutia)."
          : "Pagamento confirmado (Sennx Evolutia).";
    const faturaId =
      typeof body?.fatura_id === "string" && body.fatura_id.trim()
        ? body.fatura_id.trim()
        : null;
    const statusNovo = tipo === "bloqueio" ? "bloqueada" : "ativa";

    // ---------- Idempotência por event_id ----------
    const { data: existente } = await supabase
      .from("mob_sync_eventos")
      .select("id")
      .eq("event_id", eventId)
      .maybeSingle();
    if (existente) {
      return jsonResponse({
        ok: true,
        aplicado: false,
        motivo: "evento_duplicado",
        event_id: eventId,
      });
    }

    // ---------- Resolução do mapeamento de empresa ----------
    let empresaMapeada = await lerEmpresa(supabase);
    if (!empresaMapeada) {
      // Primeiro sync: adota o mapeamento informado (com log).
      const { error } = await supabase.from("mob_config").upsert({
        key: "empresa",
        value: {
          sennx_company_id: sennxCompanyId,
          nome: empresa?.nome ?? null,
        },
      });
      if (error) {
        console.error("[mob-billing-sync] Erro ao adotar mapeamento:", error);
        throw new Error(error.message);
      }
      empresaMapeada = {
        sennx_company_id: sennxCompanyId,
        nome: empresa?.nome ?? null,
      };
      console.log(
        `[mob-billing-sync] Mapeamento de empresa adotado: ${sennxCompanyId} (${empresa?.nome ?? "sem nome"}).`,
      );
    }
    if (empresaMapeada.sennx_company_id !== sennxCompanyId) {
      return jsonResponse({ ok: false, erro: "empresa_nao_encontrada" }, 404);
    }

    // ---------- Aplica o status + auditoria ----------
    const atual = await lerOperacaoStatus(supabase);
    const statusAnterior = atual.status;
    const atualizadoEm = new Date().toISOString();
    const novoValor = {
      ...atual,
      status: statusNovo,
      origem: "sennx",
      motivo,
      fatura_id: faturaId,
      atualizado_em: atualizadoEm,
    };
    const { error: updError } = await supabase
      .from("mob_config")
      .upsert({ key: "operacao_status", value: novoValor });
    if (updError) {
      console.error("[mob-billing-sync] Erro ao salvar operacao_status:", updError);
      throw new Error(updError.message);
    }

    const payloadHash = await sha256Hex(rawBody);

    // Registra o evento (a unique de event_id protege contra corrida:
    // se outro processo gravou o mesmo event_id no meio do caminho, o
    // insert falha com 23505 e o evento é tratado como duplicado).
    const { error: evtError } = await supabase.from("mob_sync_eventos").insert({
      event_id: eventId,
      tipo,
      empresa_ref: sennxCompanyId,
      fatura_id: faturaId,
      resultado: "aplicado",
      payload: body,
    });
    if (evtError) {
      if ((evtError as any).code === "23505") {
        return jsonResponse({
          ok: true,
          aplicado: false,
          motivo: "evento_duplicado",
          event_id: eventId,
        });
      }
      console.error("[mob-billing-sync] Erro ao gravar mob_sync_eventos:", evtError);
      throw new Error(evtError.message);
    }

    const { error: logError } = await supabase.from("mob_bloqueios_log").insert({
      event_id: eventId,
      status_anterior: statusAnterior,
      status_novo: statusNovo,
      origem: "sennx",
      fatura_id: faturaId,
      payload_hash: payloadHash,
    });
    if (logError) {
      console.error("[mob-billing-sync] Erro ao gravar mob_bloqueios_log:", logError);
      throw new Error(logError.message);
    }

    console.log(
      `[mob-billing-sync] ${tipo} aplicado: ${statusAnterior} -> ${statusNovo} (evento ${eventId}, fatura ${faturaId ?? "—"}).`,
    );
    return jsonResponse({
      ok: true,
      aplicado: true,
      status: statusNovo,
      event_id: eventId,
      empresa: {
        sennx_company_id: sennxCompanyId,
        nome: empresaMapeada.nome ?? null,
      },
    });
  } catch (err) {
    console.error("[mob-billing-sync] Error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return jsonResponse({ ok: false, erro: message }, 500);
  }
});
