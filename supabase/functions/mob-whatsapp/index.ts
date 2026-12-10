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

/** Lista as instâncias e diz se a nossa existe. */
async function instanciaExiste(
  baseUrl: string,
  apiKey: string,
): Promise<boolean | null> {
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
    return lista.some(
      (i: any) =>
        i?.instanceName === INSTANCE_NAME || i?.name === INSTANCE_NAME,
    );
  } catch (err) {
    console.error("[mob-whatsapp] fetchInstances erro de rede:", err);
    return null;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Use POST com {action}." }, 405);
  }

  let body: { action?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ success: false, error: "Corpo JSON inválido." }, 400);
  }
  const action = body.action;
  if (action !== "status" && action !== "connect" && action !== "disconnect") {
    return jsonResponse(
      { success: false, error: "Ação inválida. Use status, connect ou disconnect." },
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
  const webhookUrl = `${functionsBaseUrl()}/mob-webhook`;

  try {
    // ---------- STATUS ----------
    if (action === "status") {
      const existe = await instanciaExiste(baseUrl, apiKey);
      if (existe === null) {
        return jsonResponse({
          success: false,
          error: "Não foi possível falar com o servidor Evolution. Tente novamente.",
        });
      }
      if (!existe) {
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
      const conectado = estado === "open";
      const numeroConectado = conectado
        ? numeroDeJid(extrairOwnerJid(stateCall))
        : null;
      await salvarWhatsapp(supabase, whatsapp, { conectado });
      return jsonResponse({
        success: true,
        existe: true,
        conectado,
        estado: estado || "desconhecido",
        instancia: INSTANCE_NAME,
        numero_central: whatsapp.numero_central,
        numero_conectado: numeroConectado,
        qr_code: null,
      });
    }

    // ---------- CONNECT ----------
    if (action === "connect") {
      // A instância já existe? Reaproveita e gera um QR novo.
      const existe = await instanciaExiste(baseUrl, apiKey);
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
    const logoutCall = await evo(
      baseUrl,
      apiKey,
      `/instance/logout/${INSTANCE_NAME}`,
      { method: "DELETE" },
    );
    if (!logoutCall.ok && logoutCall.status !== 404) {
      return jsonResponse({
        success: false,
        error: friendlyEvolutionError(logoutCall.status, logoutCall.text),
      });
    }
    await salvarWhatsapp(supabase, whatsapp, { conectado: false });
    return jsonResponse({
      success: true,
      existe: true,
      conectado: false,
      estado: "disconnected",
      instancia: INSTANCE_NAME,
      numero_central: whatsapp.numero_central,
      numero_conectado: null,
      qr_code: null,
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
