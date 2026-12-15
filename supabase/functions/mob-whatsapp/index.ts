// mob-whatsapp — conexão do WhatsApp da operação (Evolution API) pela Central.
// verify_jwt = false em supabase/config.toml: a Central chama esta função com
// a chave publicável (anon), como mob-driver-action e mob-tracking.
// A chave da Evolution NUNCA sai daqui: ela é lida só de Deno.env
// (segredos EVOLUTION_API_URL / EVOLUTION_API_KEY) e nunca é devolvida
// na resposta nem registrada em log.
//
// POST {action: "status" | "connect" | "disconnect"}:
// - status: devolve se a instância sennx-mobilidade existe, o estado da
//   conexão (open = conectado) e o numero_central salvo em mob_config.
// - connect: cria a instância se não existir (com webhook para o
//   mob-webhook), e devolve o QR Code (base64) para escanear com o
//   WhatsApp do telefone da operação.
// - disconnect: desloga a instância (DELETE /instance/logout).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  functionsBaseUrl,
  getSupabaseClient,
  jsonResponse,
  exigirAutenticado,
} from "../_shared/mob.ts";

const INSTANCE_NAME = "sennx-mobilidade";

interface WhatsappRow {
  numero_central: string | null;
  instancia: string;
  conectado?: boolean;
  observacao?: string;
  [key: string]: unknown;
}

function evolutionConfig(): { baseUrl: string; apiKey: string } | null {
  const baseUrl = (Deno.env.get("EVOLUTION_API_URL") ?? "").replace(/\/$/, "");
  const apiKey = Deno.env.get("EVOLUTION_API_KEY") ?? "";
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

function friendlyEvolutionError(status: number, bodyText: string): string {
  if (status === 401 || status === 403) {
    return "Chave da Evolution API inválida. Verifique o segredo EVOLUTION_API_KEY no Supabase.";
  }
  if (status === 404) {
    return "Instância não encontrada no servidor Evolution.";
  }
  const trecho = bodyText.substring(0, 200).replace(/\s+/g, " ").trim();
  return trecho
    ? `A Evolution API recusou a operação (erro ${status}): ${trecho}`
    : `A Evolution API recusou a operação (erro ${status}).`;
}

async function lerWhatsapp(supabase: any): Promise<WhatsappRow> {
  const { data } = await supabase
    .from("mob_config")
    .select("value")
    .eq("key", "whatsapp")
    .maybeSingle();
  const v = (data?.value ?? {}) as WhatsappRow;
  return {
    numero_central: v.numero_central ?? null,
    instancia: v.instancia ?? INSTANCE_NAME,
    conectado: v.conectado === true,
    observacao: v.observacao,
  };
}

async function salvarWhatsapp(
  supabase: any,
  atual: WhatsappRow,
  patch: Partial<WhatsappRow>,
): Promise<void> {
  const { error } = await supabase.from("mob_config").upsert({
    key: "whatsapp",
    value: { ...atual, ...patch, instancia: INSTANCE_NAME },
  });
  if (error) console.error("[mob-whatsapp] Erro ao salvar mob_config whatsapp:", error);
}

interface EvolutionCall {
  ok: boolean;
  status: number;
  data: any;
  text: string;
}

async function evo(
  baseUrl: string,
  apiKey: string,
  path: string,
  init: RequestInit = {},
): Promise<EvolutionCall> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    // Sem timeout, uma Evolution travada congelava a função e, no painel,
    // todos os botões ficavam desativados para sempre (carregando eterno).
    signal: AbortSignal.timeout(8000),
    headers: { ...(init.headers ?? {}), apikey: apiKey },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    // resposta não-JSON: segue com text
  }
  return { ok: res.ok, status: res.status, data, text };
}

function extrairEstado(call: EvolutionCall): string {
  return (
    call.data?.state ??
    call.data?.instance?.state ??
    ""
  );
}

function extrairOwnerJid(call: EvolutionCall): string | null {
  return (
    call.data?.instance?.ownerJid ??
    call.data?.ownerJid ??
    call.data?.instance?.owner ??
    null
  );
}

function extrairQr(call: EvolutionCall): string | null {
  return call.data?.base64 ?? call.data?.qrcode?.base64 ?? null;
}

function numeroDeJid(jid: string | null): string | null {
  if (!jid) return null;
  const digitos = String(jid).replace("@s.whatsapp.net", "").replace("@lid", "").replace(/\D/g, "");
  return digitos || null;
}

/** Lista as instâncias e devolve os dados da nossa (status real incluído). */
async function instanciaInfo(
  baseUrl: string,
  apiKey: string,
): Promise<{ existe: boolean; connectionStatus: string; ownerJid: string | null } | null> {
  try {
    const call = await evo(baseUrl, apiKey, "/instance/fetchInstances");
    if (!call.ok) {
      console.error(`[mob-whatsapp] fetchInstances falhou (${call.status})`);
      return null;
    }
    const lista = Array.isArray(call.data)
      ? call.data
      : Array.isArray(call.data?.instance)
        ? call.data.instance
        : [];
    const nossa = lista.find(
      (i: any) =>
        i?.instanceName === INSTANCE_NAME || i?.name === INSTANCE_NAME,
    );
    if (!nossa) return { existe: false, connectionStatus: "", ownerJid: null };
    return {
      existe: true,
      connectionStatus: nossa.connectionStatus ?? nossa.status ?? "",
      ownerJid: nossa.ownerJid ?? nossa.owner ?? null,
    };
  } catch (err) {
    console.error("[mob-whatsapp] fetchInstances erro de rede:", err);
    return null;
  }
}

/**
 * Confere o webhook da instância e corrige se estiver errado/desligado.
 * Sessão "open" com webhook quebrado = Eva muda (mensagem não chega).
 */
async function garantirWebhook(
  baseUrl: string,
  apiKey: string,
  webhookUrl: string,
): Promise<{ webhook_ok: boolean; webhook_corrigido: boolean }> {
  try {
    const find = await evo(baseUrl, apiKey, `/webhook/find/${INSTANCE_NAME}`);
    const atual = find.data?.webhook ?? find.data ?? {};
    const eventos: string[] = atual.events ?? [];
    const ok =
      find.ok &&
      atual.enabled !== false &&
      atual.url === webhookUrl &&
      eventos.some((e) => String(e).toUpperCase() === "MESSAGES_UPSERT");
    if (ok) return { webhook_ok: true, webhook_corrigido: false };
    const set = await evo(baseUrl, apiKey, `/webhook/set/${INSTANCE_NAME}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: webhookUrl,
          webhook_by_events: false,
          webhook_base64: false,
          events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE", "QRCODE_UPDATED"],
        },
      }),
    });
    console.warn(
      `[mob-whatsapp] Webhook estava incorreto (url=${atual.url ?? "?"}, enabled=${atual.enabled}); correção ${set.ok ? "aplicada" : `falhou (${set.status})`}.`,
    );
    return { webhook_ok: set.ok, webhook_corrigido: set.ok };
  } catch (err) {
    console.warn("[mob-whatsapp] Falha ao conferir webhook:", err);
    return { webhook_ok: false, webhook_corrigido: false };
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Use POST com {action}." }, 405);
  }

  let body: { action?: string; numero?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ success: false, error: "Corpo JSON inválido." }, 400);
  }
  const action = body.action;
  if (
    action !== "status" && action !== "connect" && action !== "disconnect" &&
    action !== "recreate" && action !== "pairing" && action !== "diagnose" && action !== "restart"
  ) {
    return jsonResponse(
      { success: false, error: "Ação inválida. Use status, connect, disconnect, recreate, pairing, diagnose ou restart." },
      400,
    );
  }

  const evoCfg = evolutionConfig();
  if (!evoCfg) {
    return jsonResponse(
      {
        success: false,
        error:
          "Evolution não configurada: defina EVOLUTION_API_URL e EVOLUTION_API_KEY como segredos da edge function.",
      },
      400,
    );
  }
  const { baseUrl, apiKey } = evoCfg;

  let supabase: any;
  try {
    supabase = getSupabaseClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return jsonResponse({ success: false, error: message }, 500);
  }

  const whatsapp = await lerWhatsapp(supabase);
  const naoAutenticado = await exigirAutenticado(req, supabase);
  if (naoAutenticado) return naoAutenticado;
  const webhookUrl = `${functionsBaseUrl()}/mob-webhook`;

  try {
    // ---------- DIAGNOSE ----------
    // Estado bruto (sanitizado) da instância + versão do servidor Evolution.
    if (action === "diagnose") {
      const root = await evo(baseUrl, apiKey, "/").catch(() => null);
      const info = await instanciaInfo(baseUrl, apiKey);
      const stateCall = await evo(baseUrl, apiKey, `/instance/connectionState/${INSTANCE_NAME}`);
      const listCall = await evo(baseUrl, apiKey, "/instance/fetchInstances");
      const lista = Array.isArray(listCall.data) ? listCall.data : [];
      const nossa = lista.find((i: any) => i?.instanceName === INSTANCE_NAME || i?.name === INSTANCE_NAME) ?? {};
      const { token: _t, apikey: _a, ...seguro } = nossa;
      // Evidência de chegada/resposta: últimas mensagens, conversas e fila.
      const [{ data: msgs }, { data: convs }, { data: fila }, { data: cfgs }] =
        await Promise.all([
          supabase.from("mob_mensagens")
            .select("created_at,direcao,corpo,conversa_id")
            .order("created_at", { ascending: false }).limit(10),
          supabase.from("mob_conversas")
            .select("id,telefone,status,atendimento_humano,updated_at")
            .order("updated_at", { ascending: false }).limit(5),
          supabase.from("mob_fila_envio")
            .select("created_at,telefone_destino,status,corpo,tentativas,erro,enviado_at")
            .order("created_at", { ascending: false }).limit(10),
          supabase.from("mob_config").select("key,value")
            .in("key", ["whatsapp", "eva", "operacao_status"]),
        ]);
      // Mensagens recentes na própria Evolution (chegou à instância?).
      let evoMsgs: unknown = null;
      try {
        const fm = await evo(baseUrl, apiKey, `/chat/findMessages/${INSTANCE_NAME}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ where: {}, limit: 10 }),
        });
        const recs = fm.data?.messages?.records ?? fm.data?.records ??
          (Array.isArray(fm.data) ? fm.data : []);
        evoMsgs = {
          status: fm.status,
          total: fm.data?.messages?.total ?? recs.length,
          recentes: recs.slice(0, 10).map((r: any) => ({
            ts: r.messageTimestamp ?? r.message?.messageTimestamp ?? null,
            fromMe: r.key?.fromMe ?? null,
            remote: String(r.key?.remoteJid ?? "").replace(/\d(?=\d{4})/g, "*"),
            texto: String(
              r.message?.conversation ?? r.message?.extendedTextMessage?.text ?? "",
            ).slice(0, 120),
          })),
        };
      } catch (err) {
        evoMsgs = { erro: String(err) };
      }
      const whFind = await evo(baseUrl, apiKey, `/webhook/find/${INSTANCE_NAME}`).catch(() => null);
      const webhookDetalhe = whFind?.data?.webhook ?? whFind?.data ?? null;
      const mascarar = (t: unknown) => {
        const d = String(t ?? "").replace(/\D/g, "");
        return d.length > 4 ? `***${d.slice(-4)}` : d;
      };
      return jsonResponse({
        success: true,
        servidor: root?.data ?? null,
        existe: info?.existe ?? false,
        estado: extrairEstado(stateCall),
        connection_status: info?.connectionStatus ?? "",
        instancia_detalhe: seguro,
        total_instancias: lista.length,
        agora: new Date().toISOString(),
        ultimas_mensagens: (msgs ?? []).map((m: any) => ({
          created_at: m.created_at, direcao: m.direcao,
          corpo: String(m.corpo ?? "").slice(0, 200),
        })),
        ultimas_conversas: (convs ?? []).map((c: any) => ({
          telefone: mascarar(c.telefone), status: c.status,
          atendimento_humano: c.atendimento_humano, updated_at: c.updated_at,
        })),
        fila_envio: (fila ?? []).map((f: any) => ({
          created_at: f.created_at, telefone: mascarar(f.telefone_destino),
          status: f.status, texto: String(f.corpo ?? "").slice(0, 200), enviado_at: f.enviado_at,
          tentativas: f.tentativas, erro: f.erro,
        })),
        config: cfgs ?? [],
        evolution_mensagens: evoMsgs,
        webhook: webhookDetalhe,
      });
    }

    // ---------- PAIRING ----------
    // Código de pareamento (alternativa ao QR): Evolution v2 aceita
    // GET /instance/connect/{instancia}?number=55... e devolve pairingCode.
    if (action === "pairing") {
      const numero = String(body.numero ?? whatsapp.numero_central ?? "").replace(/\D/g, "");
      if (!numero) {
        return jsonResponse({ success: false, error: "Número não informado." }, 400);
      }
      const call = await evo(
        baseUrl,
        apiKey,
        `/instance/connect/${INSTANCE_NAME}?number=${numero}`,
      );
      if (!call.ok) {
        return jsonResponse({
          success: false,
          error: friendlyEvolutionError(call.status, call.text),
          status_evolution: call.status,
        });
      }
      const pairingCode =
        call.data?.pairingCode ?? call.data?.code ?? call.data?.qrcode?.pairingCode ?? null;
      return jsonResponse({
        success: true,
        conectado: extrairEstado(call) === "open",
        estado: extrairEstado(call) || "pairing",
        instancia: INSTANCE_NAME,
        numero,
        pairing_code: pairingCode,
        tem_qr: Boolean(extrairQr(call)),
        gerado_em: new Date().toISOString(),
      });
    }

    // ---------- RESTART ----------
    // Reinicia o socket sem logout/QR novo: destrava sincronização parada
    // (instância "open" mas mensagens novas não chegam ao webhook).
    if (action === "restart") {
      const r = await evo(baseUrl, apiKey, `/instance/restart/${INSTANCE_NAME}`, { method: "POST" });
      await new Promise((res) => setTimeout(res, 5000));
      const stateCall = await evo(baseUrl, apiKey, `/instance/connectionState/${INSTANCE_NAME}`);
      const estado = extrairEstado(stateCall);
      const webhook = await garantirWebhook(baseUrl, apiKey, webhookUrl);
      await salvarWhatsapp(supabase, whatsapp, { conectado: estado === "open" });
      return jsonResponse({
        success: r.ok, restart_status: r.status, estado,
        conectado: estado === "open", instancia: INSTANCE_NAME, ...webhook,
      });
    }

    // ---------- STATUS ----------
    if (action === "status") {
      const info = await instanciaInfo(baseUrl, apiKey);
      if (info === null) {
        return jsonResponse({
          success: false,
          error: "Não foi possível falar com o servidor Evolution. Tente novamente.",
        });
      }
      if (!info.existe) {
        await salvarWhatsapp(supabase, whatsapp, { conectado: false });
        return jsonResponse({
          success: true,
          existe: false,
          conectado: false,
          estado: "sem_instancia",
          instancia: INSTANCE_NAME,
          numero_central: whatsapp.numero_central,
          numero_conectado: null,
          qr_code: null,
          webhook_ok: false,
        });
      }
      const stateCall = await evo(
        baseUrl,
        apiKey,
        `/instance/connectionState/${INSTANCE_NAME}`,
      );
      if (!stateCall.ok) {
        return jsonResponse({
          success: false,
          error: friendlyEvolutionError(stateCall.status, stateCall.text),
        });
      }
      const estado = extrairEstado(stateCall);
      // Saúde real: connectionState E fetchInstances precisam dizer "open".
      // Divergência = sessão travada/zumbi — não mostrar "Conectado".
      const divergente =
        info.connectionStatus !== "" && info.connectionStatus !== estado;
      const conectado = estado === "open" && !divergente;
      const webhook = await garantirWebhook(baseUrl, apiKey, webhookUrl);
      const numeroConectado = conectado
        ? numeroDeJid(extrairOwnerJid(stateCall) ?? info.ownerJid)
        : null;
      await salvarWhatsapp(supabase, whatsapp, { conectado });
      return jsonResponse({
        success: true,
        existe: true,
        conectado,
        estado: divergente ? "instavel" : estado || "desconhecido",
        estado_evolution: estado,
        connection_status: info.connectionStatus,
        instancia: INSTANCE_NAME,
        numero_central: whatsapp.numero_central,
        numero_conectado: numeroConectado,
        qr_code: null,
        ...webhook,
      });
    }

    // ---------- RECREATE ----------
    // Instância corrompida (QR recusado pelo WhatsApp após sessão zumbi):
    // apaga SÓ a sennx-mobilidade e cai no fluxo de criação abaixo.
    if (action === "recreate") {
      const del = await evo(
        baseUrl,
        apiKey,
        `/instance/delete/${INSTANCE_NAME}`,
        { method: "DELETE" },
      );
      if (!del.ok && del.status !== 404) {
        return jsonResponse({
          success: false,
          error: friendlyEvolutionError(del.status, del.text),
        });
      }
      await salvarWhatsapp(supabase, whatsapp, { conectado: false });
      await new Promise((r) => setTimeout(r, 2000));
    }

    // ---------- CONNECT ----------
    if (action === "connect" || action === "recreate") {
      // A instância já existe? Reaproveita e gera um QR novo.
      const info = await instanciaInfo(baseUrl, apiKey);
      const existe = info?.existe ?? null;
      if (existe === null) {
        return jsonResponse({
          success: false,
          error: "Não foi possível falar com o servidor Evolution. Tente novamente.",
        });
      }
      if (existe) {
        const connectCall = await evo(
          baseUrl,
          apiKey,
          `/instance/connect/${INSTANCE_NAME}`,
        );
        if (connectCall.ok) {
          const estado = extrairEstado(connectCall);
          if (estado === "open") {
            const numeroConectado = numeroDeJid(extrairOwnerJid(connectCall));
            await garantirWebhook(baseUrl, apiKey, webhookUrl);
            await salvarWhatsapp(supabase, whatsapp, { conectado: true });
            return jsonResponse({
              success: true,
              existe: true,
              conectado: true,
              estado: "open",
              instancia: INSTANCE_NAME,
              numero_central: whatsapp.numero_central,
              numero_conectado: numeroConectado,
              qr_code: null,
            });
          }
          const qr = extrairQr(connectCall);
          await salvarWhatsapp(supabase, whatsapp, { conectado: false });
          return jsonResponse({
            success: true,
            existe: true,
            conectado: false,
            estado: estado || "qr_required",
            instancia: INSTANCE_NAME,
            numero_central: whatsapp.numero_central,
            numero_conectado: null,
            qr_code: qr,
          });
        }
        if (connectCall.status !== 404) {
          return jsonResponse({
            success: false,
            error: friendlyEvolutionError(connectCall.status, connectCall.text),
          });
        }
        // 404 no connect apesar de existir na lista: segue para criar.
      }

      // Criar a instância com o webhook apontando para o mob-webhook.
      const createCall = await evo(baseUrl, apiKey, "/instance/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceName: INSTANCE_NAME,
          qrcode: true,
          integration: "WHATSAPP-BAILEYS",
          groupsIgnore: true,
          webhookUrl,
          webhookByEvents: true,
          webhookBase64: false,
          events: ["messages.upsert", "connection.update"],
        }),
      });
      if (!createCall.ok && createCall.status !== 201) {
        // 409 = já existe (condição de corrida com a lista): tenta o QR.
        if (createCall.status !== 409) {
          return jsonResponse({
            success: false,
            error: friendlyEvolutionError(createCall.status, createCall.text),
          });
        }
      }

      // Garantir o webhook (melhor esforço, não trava a conexão).
      try {
        await evo(baseUrl, apiKey, `/webhook/set/${INSTANCE_NAME}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            webhook: {
              enabled: true,
              url: webhookUrl,
              webhook_by_events: false,
              webhook_base64: false,
              events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE", "QRCODE_UPDATED"],
            },
          }),
        });
      } catch (err) {
        console.warn("[mob-whatsapp] Falha ao configurar webhook (não fatal):", err);
      }

      // Buscar o QR Code (o create pode já trazer; senão, pede no connect).
      let qr: string | null =
        createCall.data?.qrcode?.base64 ?? createCall.data?.hash?.qrcode ?? null;
      if (!qr) {
        await new Promise((r) => setTimeout(r, 1500));
        const connectCall = await evo(
          baseUrl,
          apiKey,
          `/instance/connect/${INSTANCE_NAME}`,
        );
        if (connectCall.ok) {
          if (extrairEstado(connectCall) === "open") {
            const numeroConectado = numeroDeJid(extrairOwnerJid(connectCall));
            await salvarWhatsapp(supabase, whatsapp, { conectado: true });
            return jsonResponse({
              success: true,
              existe: true,
              conectado: true,
              estado: "open",
              instancia: INSTANCE_NAME,
              numero_central: whatsapp.numero_central,
              numero_conectado: numeroConectado,
              qr_code: null,
            });
          }
          qr = extrairQr(connectCall);
        }
      }
      await salvarWhatsapp(supabase, whatsapp, { conectado: false });
      return jsonResponse({
        success: true,
        existe: true,
        conectado: false,
        estado: qr ? "qr_required" : "aguardando_qr",
        instancia: INSTANCE_NAME,
        numero_central: whatsapp.numero_central,
        numero_conectado: null,
        qr_code: qr,
      });
    }

    // ---------- DISCONNECT ----------
    // Logout simples não basta em sessão travada: verifica e escala
    // (restart + logout, por fim apagar a instância — o connect recria).
    let logoutCall = await evo(
      baseUrl,
      apiKey,
      `/instance/logout/${INSTANCE_NAME}`,
      { method: "DELETE" },
    );
    if (!logoutCall.ok && logoutCall.status !== 404) {
      console.warn(`[mob-whatsapp] logout falhou (${logoutCall.status}); tentando restart.`);
    }
    const aindaAberta = async () => {
      try {
        const c = await evo(baseUrl, apiKey, `/instance/connectionState/${INSTANCE_NAME}`);
        return c.ok && extrairEstado(c) === "open";
      } catch {
        return false;
      }
    };
    if (await aindaAberta()) {
      await evo(baseUrl, apiKey, `/instance/restart/${INSTANCE_NAME}`, { method: "POST" })
        .catch(() => null);
      await new Promise((r) => setTimeout(r, 2000));
      logoutCall = await evo(baseUrl, apiKey, `/instance/logout/${INSTANCE_NAME}`, {
        method: "DELETE",
      });
    }
    // Sem apagar a instância: se mesmo após restart+logout ela seguir
    // "open", devolve estado instavel para o painel mostrar o problema.
    const existe = true;
    const travada = await aindaAberta();
    await salvarWhatsapp(supabase, whatsapp, { conectado: false });
    return jsonResponse({
      success: true,
      existe,
      conectado: travada,
      estado: travada ? "instavel" : "disconnected",
      instancia: INSTANCE_NAME,
      numero_central: whatsapp.numero_central,
      numero_conectado: null,
      qr_code: null,
      webhook_ok: false,
    });
  } catch (err) {
    console.error("[mob-whatsapp] Error:", err);
    const raw = err instanceof Error ? err.message : "Unknown error";
    const isNetwork =
      raw.includes("fetch") ||
      raw.includes("ConnectError") ||
      raw.includes("timed out") ||
      raw.includes("refused") ||
      raw.includes("dns");
    return jsonResponse(
      {
        success: false,
        error: isNetwork
          ? "Não foi possível alcançar o servidor Evolution. Verifique se ele está no ar e tente novamente."
          : raw,
      },
      500,
    );
  }
});
