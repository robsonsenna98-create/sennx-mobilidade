// mob-sender — consome mob_fila_envio pendente e envia via Evolution
// (POST {EVOLUTION_API_URL}/message/sendText/{instancia}, header apikey
// EVOLUTION_API_KEY, instância de mob_config.whatsapp.instancia).
// Marca enviado/falha + tentativas. Se a Evolution não estiver configurada,
// marca falha com erro claro e não quebra a execução.
// Invocado manualmente ou por cron; processa até 10 itens por chamada.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  getMobConfig,
  getSupabaseClient,
  jsonResponse,
  sendButtonsViaEvolution,
  sendViaEvolution,
  exigirAutenticado,
} from "../_shared/mob.ts";

const BATCH_LIMIT = 10;
const MAX_TENTATIVAS = 3;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();
  const naoAutenticado = await exigirAutenticado(req, supabase);
  if (naoAutenticado) return naoAutenticado;

  try {
    const config = await getMobConfig(supabase);
    const instancia = config.whatsapp.instancia;
    const evolutionOk =
      Boolean(Deno.env.get("EVOLUTION_API_URL")) &&
      Boolean(Deno.env.get("EVOLUTION_API_KEY")) &&
      Boolean(instancia);

    const { data: itens, error } = await supabase
      .from("mob_fila_envio")
      .select("id, telefone_destino, corpo, tipo, corrida_id, tentativas")
      .eq("status", "pendente")
      .order("created_at", { ascending: true })
      .limit(BATCH_LIMIT);
    if (error) {
      console.error("[mob-sender] Erro ao ler fila:", error);
      return jsonResponse({ error: error.message }, 500);
    }

    let enviados = 0;
    let falhas = 0;

    for (const item of itens ?? []) {
      const tentativas = (item.tentativas ?? 0) + 1;

      if (!evolutionOk) {
        const erro =
          "Evolution não configurada: defina EVOLUTION_API_URL e EVOLUTION_API_KEY como segredos da edge function e a instância em mob_config.whatsapp.instancia.";
        console.error(`[mob-sender] Item ${item.id}: ${erro}`);
        await supabase
          .from("mob_fila_envio")
          .update({ status: "falha", tentativas, erro })
          .eq("id", item.id);
        falhas++;
        continue;
      }

      try {
        if (item.tipo === "botoes") {
          let payload:any={}; try{payload=JSON.parse(item.corpo);}catch{}
          const texto=String(payload.texto??item.corpo); const botoes=Array.isArray(payload.botoes)?payload.botoes:[];
          try { await sendButtonsViaEvolution(item.telefone_destino, texto, botoes, instancia); }
          catch(e){ console.warn("[mob-sender] Botões recusados, fallback texto:", e);
            const opcoes=botoes.map((b:any)=>b.texto).join(" ou ");
            await sendViaEvolution(item.telefone_destino, opcoes?`${texto}\n\nResponda: ${opcoes}`:texto, instancia); }
        } else {
          await sendViaEvolution(item.telefone_destino, item.corpo, instancia);
        }
        await supabase
          .from("mob_fila_envio")
          .update({
            status: "enviado",
            tentativas,
            erro: null,
            enviado_at: new Date().toISOString(),
          })
          .eq("id", item.id);
        enviados++;
        console.log(`[mob-sender] Enviado: ${item.id} -> ${item.telefone_destino}`);
      } catch (err) {
        const erro = err instanceof Error ? err.message : "Unknown error";
        console.error(`[mob-sender] Falha item ${item.id} (tentativa ${tentativas}):`, erro);
        const esgotado = tentativas >= MAX_TENTATIVAS;
        await supabase
          .from("mob_fila_envio")
          .update({
            status: esgotado ? "falha" : "pendente",
            tentativas,
            erro,
          })
          .eq("id", item.id);
        falhas++;
      }
    }

    return jsonResponse({
      ok: true,
      processados: (itens ?? []).length,
      enviados,
      falhas,
      evolution_configurada: evolutionOk,
    });
  } catch (error) {
    console.error("[mob-sender] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
