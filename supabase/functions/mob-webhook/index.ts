// mob-webhook — recebe o webhook da Evolution API (instância
// "sennx-mobilidade"), ignora mensagens fromMe, normaliza o telefone BR,
// grava mob_mensagens (entrada) e mob_conversas e invoca mob-orchestrator.
// verify_jwt = false em supabase/config.toml (webhook público da Evolution).
// Não envia nada direto: as respostas saem via mob_fila_envio + mob-sender.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  getSupabaseClient,
  invokeFunction,
  jsonResponse,
  normalizeBrazilianPhone,
} from "../_shared/mob.ts";

declare const EdgeRuntime: {
  waitUntil(promise: Promise<any>): void;
};

interface EvolutionWebhookPayload {
  event: string;
  instance: string;
  data: any;
  sender?: string;
}

interface MessageData {
  key: {
    remoteJid: string;
    remoteJidAlt?: string;
    fromMe: boolean;
    id: string;
  };
  pushName?: string;
  senderPn?: string;
  message?: {
    conversation?: string;
    extendedTextMessage?: { text: string };
    locationMessage?: {
      degreesLatitude?: number;
      degreesLongitude?: number;
      comment?: string;
    };
    imageMessage?: { caption?: string };
    audioMessage?: Record<string, unknown>;
  };
  messageType?: string;
  messageTimestamp?: number;
}

function extractContent(messageData: MessageData): string | null {
  const msg = messageData.message;
  if (!msg) return null;
  if (msg.conversation) return msg.conversation;
  if (msg.extendedTextMessage?.text) return msg.extendedTextMessage.text;
  if (msg.locationMessage) {
    const lat = msg.locationMessage.degreesLatitude;
    const lng = msg.locationMessage.degreesLongitude;
    if (typeof lat === "number" && typeof lng === "number") {
      // Marcador que o mob-orchestrator entende como localização enviada.
      return `LOCALIZACAO:${lat},${lng}`;
    }
    return null;
  }
  if (msg.imageMessage) return msg.imageMessage.caption || "[Imagem]";
  if (msg.audioMessage) return "[Áudio]";
  return null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();

  try {
    const payload: EvolutionWebhookPayload = await req.json();
    console.log(`[mob-webhook] Event: ${payload.event}, Instance: ${payload.instance}`);

    if (payload.event !== "messages.upsert") {
      // Outros eventos (connection.update, qrcode.updated etc.) não interessam
      // ao MVP: só logamos e respondemos 200.
      return jsonResponse({ success: true, ignored: payload.event });
    }

    const messageData = payload.data as MessageData;
    if (!messageData?.key) {
      return jsonResponse({ success: true, ignored: "sem chave de mensagem" });
    }

    // Mensagens enviadas por nós (fromMe=true): ignorar, sem processar pela IA.
    if (messageData.key.fromMe) {
      return jsonResponse({ success: true, ignored: "fromMe" });
    }

    const remoteJid = messageData.key.remoteJid ?? "";
    // Ignorar grupos e status.
    if (remoteJid.includes("@g.us") || remoteJid === "status@broadcast") {
      return jsonResponse({ success: true, ignored: "grupo/status" });
    }

    // Ignorar cartões de contato.
    const firstMessageKey = Object.keys(messageData.message ?? {})[0];
    if (firstMessageKey === "contactMessage" || firstMessageKey === "contactsArrayMessage") {
      return jsonResponse({ success: true, ignored: "cartao de contato" });
    }

    // Resolver número real quando @lid (remoteJidAlt > senderPn > remoteJid).
    const isLid = remoteJid.includes("@lid");
    let whatsappId: string = remoteJid;
    if (isLid && messageData.key.remoteJidAlt) whatsappId = messageData.key.remoteJidAlt;
    else if (isLid && messageData.senderPn) whatsappId = messageData.senderPn;
    const rawPhone = whatsappId.replace("@s.whatsapp.net", "").replace("@lid", "");
    const telefone = normalizeBrazilianPhone(rawPhone);
    if (!telefone) {
      console.log("[mob-webhook] Telefone inválido, ignorado:", rawPhone);
      return jsonResponse({ success: true, ignored: "telefone invalido" });
    }

    const content = extractContent(messageData);
    if (!content || !content.trim()) {
      return jsonResponse({ success: true, ignored: "sem conteudo de texto" });
    }

    const contactName = messageData.pushName || null;

    // 1. Passageiro (upsert por telefone).
    let { data: passageiro } = await supabase
      .from("mob_passageiros")
      .select("id, nome")
      .eq("telefone", telefone)
      .maybeSingle();
    if (!passageiro) {
      const { data: novo, error } = await supabase
        .from("mob_passageiros")
        .insert({ telefone, nome: contactName })
        .select("id, nome")
        .single();
      if (error) {
        console.error("[mob-webhook] Erro ao criar passageiro:", error);
        return jsonResponse({ error: "erro ao criar passageiro" }, 500);
      }
      passageiro = novo;
    } else if (contactName && !passageiro.nome) {
      await supabase.from("mob_passageiros").update({ nome: contactName }).eq("id", passageiro.id);
    }

    // 2. Conversa ativa (uma por telefone; cria se não existir).
    let { data: conversa } = await supabase
      .from("mob_conversas")
      .select("id, estado")
      .eq("telefone", telefone)
      .eq("status", "ativa")
      .maybeSingle();
    if (!conversa) {
      const { data: nova, error } = await supabase
        .from("mob_conversas")
        .insert({ passageiro_id: passageiro.id, telefone, estado: {}, status: "ativa" })
        .select("id, estado")
        .single();
      if (error) {
        console.error("[mob-webhook] Erro ao criar conversa:", error);
        return jsonResponse({ error: "erro ao criar conversa" }, 500);
      }
      conversa = nova;
    }

    // 3. Gravar mensagem de entrada.
    const { error: msgError } = await supabase.from("mob_mensagens").insert({
      conversa_id: conversa.id,
      direcao: "entrada",
      corpo: content,
    });
    if (msgError) {
      console.error("[mob-webhook] Erro ao gravar mensagem:", msgError);
      return jsonResponse({ error: "erro ao gravar mensagem" }, 500);
    }

    await supabase
      .from("mob_conversas")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", conversa.id);

    // 4. Invocar o orquestrador em background (não bloqueia o webhook).
    EdgeRuntime.waitUntil(
      invokeFunction("mob-orchestrator", {
        conversa_id: conversa.id,
        telefone,
        texto: content,
      }).then((r) => {
        if (!r.ok) console.error("[mob-webhook] mob-orchestrator falhou:", r.status, r.data);
      }).catch((err) =>
        console.error("[mob-webhook] Erro ao invocar mob-orchestrator:", err)
      ),
    );

    return jsonResponse({ success: true, conversa_id: conversa.id });
  } catch (error) {
    console.error("[mob-webhook] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
