// mob-webhook — recebe o webhook da Evolution API (instância
// "sennx-mobilidade"), ignora mensagens fromMe, normaliza o telefone BR,
// grava mob_mensagens (entrada) e mob_conversas e invoca mob-orchestrator.
// verify_jwt = false em supabase/config.toml (webhook público da Evolution).
// Não envia nada direto: as respostas saem via mob_fila_envio + mob-sender.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  enqueueMessage,
  getMobConfig,
  getOperacaoStatus,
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
    buttonsResponseMessage?: { selectedButtonId?: string; selectedDisplayText?: string };
    templateButtonReplyMessage?: { selectedId?: string; selectedDisplayText?: string };
    listResponseMessage?: { title?: string; singleSelectReply?: { selectedRowId?: string } };
    interactiveResponseMessage?: { nativeFlowResponseMessage?: { paramsJson?: string } };
    audioMessage?: Record<string, unknown>;
  };
  messageType?: string;
  messageTimestamp?: number;
}

function extractContent(messageData: MessageData): string | null {
  const msg = messageData.message;
  if (!msg) return null;
  const btnId=msg.buttonsResponseMessage?.selectedButtonId||msg.templateButtonReplyMessage?.selectedId||msg.listResponseMessage?.singleSelectReply?.selectedRowId;
  const btnTxt=msg.buttonsResponseMessage?.selectedDisplayText||msg.templateButtonReplyMessage?.selectedDisplayText||msg.listResponseMessage?.title;
  const mapaBtn:Record<string,string>={pag_pix:"Pix",pag_dinheiro:"Dinheiro",confirmar_sim:"Sim, confirmar",confirmar_nao:"Não"};
  if(btnId&&mapaBtn[btnId]) return mapaBtn[btnId];
  if(btnTxt) return btnTxt;
  if(msg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson){try{const pj=JSON.parse(msg.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);const id=pj.id||pj.selected_id;if(id&&mapaBtn[id])return mapaBtn[id];}catch{}}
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

    if (payload.event === "connection.update") {
      // Mantém mob_config.whatsapp.conectado igual à conexão real, para o
      // painel não mostrar "Conectado" com a sessão caída/travada.
      const estado = payload.data?.state ?? payload.data?.status ?? "";
      const { data: atual } = await supabase
        .from("mob_config").select("value").eq("key", "whatsapp").maybeSingle();
      await supabase.from("mob_config").upsert({
        key: "whatsapp",
        value: { ...(atual?.value ?? {}), instancia: "sennx-mobilidade", conectado: estado === "open" },
      });
      return jsonResponse({ success: true, estado });
    }
    if (payload.event !== "messages.upsert") {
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
      .select("id, estado, atendimento_humano")
      .eq("telefone", telefone)
      .eq("status", "ativa")
      .maybeSingle();
    if (!conversa) {
      const { data: nova, error } = await supabase
        .from("mob_conversas")
        .insert({ passageiro_id: passageiro.id, telefone, estado: {}, status: "ativa" })
        .select("id, estado, atendimento_humano")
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

    // 4. Pausa da Eva / atendimento humano: a mensagem de entrada já foi
    // gravada acima, mas NÃO se invoca o orchestrator e NÃO se responde
    // automaticamente — um atendente da central assume na Central.
    const config = await getMobConfig(supabase);
    const atendimentoHumano = conversa.atendimento_humano === true;
    if (config.eva_pausada || atendimentoHumano) {
      console.log(
        `[mob-webhook] Sem resposta automática (conversa ${conversa.id}): eva_pausada=${config.eva_pausada}, atendimento_humano=${atendimentoHumano}`,
      );
      return jsonResponse({
        success: true,
        conversa_id: conversa.id,
        eva_pausada: config.eva_pausada,
        atendimento_humano: atendimentoHumano,
      });
    }

    // 4b. Bloqueio por inadimplência (mob_config 'operacao_status',
    // helper getOperacaoStatus em _shared/mob.ts — valor jsonb
    // {"status":"ativa"} ou {"status":"bloqueada"}):
    // com a operação bloqueada, a Eva não atende novas corridas — enfileira
    // só a resposta curta e NÃO invoca o orchestrator. Exceção: passageiro
    // com corrida em andamento (aceita, a_caminho, cheguei ou em_andamento)
    // continua sendo atendido normalmente (consulta de status da corrida em
    // andamento). Sem a chave no banco, considera a operação ativa.
    const operacaoBloqueada =
      (await getOperacaoStatus(supabase)).status === "bloqueada";
    if (operacaoBloqueada) {
      const { data: corridaAtiva } = await supabase
        .from("mob_corridas")
        .select("id")
        .eq("passageiro_id", passageiro.id)
        .in("status", ["aceita", "a_caminho", "cheguei", "em_andamento"])
        .limit(1)
        .maybeSingle();
      if (!corridaAtiva) {
        const msgBloqueio =
          "A central está temporariamente indisponível para novas corridas. Por favor, fale com o suporte da Sennx Evolutia.";
        console.log(
          `[mob-webhook] Operação bloqueada (conversa ${conversa.id}): resposta curta enfileirada, orchestrator não invocado.`,
        );
        await supabase.from("mob_mensagens").insert({
          conversa_id: conversa.id,
          direcao: "saida",
          corpo: msgBloqueio,
        });
        await enqueueMessage(supabase, telefone, msgBloqueio, {});
        return jsonResponse({
          success: true,
          conversa_id: conversa.id,
          operacao_bloqueada: true,
        });
      }
      console.log(
        `[mob-webhook] Operação bloqueada, mas passageiro tem corrida em andamento — orchestrator invocado normalmente (conversa ${conversa.id}).`,
      );
    }

    // 5. Invocar o orquestrador em background (não bloqueia o webhook).
    EdgeRuntime.waitUntil(
      invokeFunction("mob-orchestrator", {
        conversa_id: conversa.id,
        telefone,
        texto: content,
      }).then(async (r) => {
        if (!r.ok) console.error("[mob-webhook] mob-orchestrator falhou:", r.status, r.data);
        // Sem isto a resposta da Eva ficava presa em mob_fila_envio:
        // nenhum cron invocava o mob-sender.
        const s = await invokeFunction("mob-sender", {});
        if (!s.ok) console.error("[mob-webhook] mob-sender falhou:", s.status, s.data);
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
