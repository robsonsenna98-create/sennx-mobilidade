// mob-dispatch — chama a RPC mob_despachar_corrida, monta a mensagem de
// oferta ao motorista (passageiro, origem, destino, data/hora, distância,
// tempo, valor) com o link de aceite ${MOB_APP_URL}/motorista?token=<token>
// e enfileira em mob_fila_envio. Se não houver motorista, enfileira aviso
// ao passageiro.
// POST { corrida_id }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  enqueueMessage,
  formatBRL,
  getSupabaseClient,
  jsonResponse,
} from "../_shared/mob.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();

  try {
    const body = await req.json();
    const corridaId: string | undefined = body?.corrida_id;
    if (!corridaId) {
      return jsonResponse({ error: "corrida_id é obrigatório" }, 400);
    }

    // Corrida + passageiro (para o aviso de sem_motorista).
    const { data: corrida, error: corridaError } = await supabase
      .from("mob_corridas")
      .select(
        "id, status, preco, distancia_km, tempo_min, origem_texto, destino_texto, agendada_para, passageiro_id",
      )
      .eq("id", corridaId)
      .single();
    if (corridaError || !corrida) {
      return jsonResponse({ error: "corrida não encontrada" }, 404);
    }

    const { data: passageiro } = await supabase
      .from("mob_passageiros")
      .select("telefone, nome")
      .eq("id", corrida.passageiro_id)
      .maybeSingle();

    // 1. Despachar (a RPC escolhe o motorista e cria o despacho com token).
    const { data: resultado, error: rpcError } = await supabase.rpc(
      "mob_despachar_corrida",
      { p_corrida_id: corridaId },
    );
    if (rpcError) {
      console.error("[mob-dispatch] RPC error:", rpcError);
      return jsonResponse({ error: rpcError.message }, 500);
    }

    if (!resultado?.ok) {
      // Sem motorista disponível: avisa o passageiro.
      console.log("[mob-dispatch] Sem motorista:", resultado);
      if (passageiro?.telefone) {
        await enqueueMessage(
          supabase,
          passageiro.telefone,
          `No momento não há motoristas disponíveis 😔 Pode tentar novamente em alguns minutos?`,
          { corrida_id: corridaId },
        );
      }
      return jsonResponse({ ok: false, erro: resultado?.erro ?? "sem_motorista_disponivel" });
    }

    // 2. Monta a oferta ao motorista.
    const motorista = resultado.motorista;
    const appUrl = (Deno.env.get("MOB_APP_URL") ?? "").replace(/\/$/, "");
    const link = appUrl
      ? `${appUrl}/motorista?token=${resultado.token}`
      : `token=${resultado.token}`;

    // Data/hora: agendada (formatada) ou imediata ("Agora").
    const quando = corrida.agendada_para
      ? new Intl.DateTimeFormat("pt-BR", {
          timeZone: "America/Sao_Paulo",
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(corrida.agendada_para))
      : "Agora";

    const corpo =
      `🚗 Nova corrida — Sennx Mobilidade\n\n` +
      `👤 Passageiro: ${passageiro?.nome ?? "—"} • 📞 ${passageiro?.telefone ?? "—"}\n` +
      `📍 Origem: ${corrida.origem_texto}\n` +
      `🎯 Destino: ${corrida.destino_texto}\n` +
      `🕐 Quando: ${quando}\n` +
      `🛣️ Distância: ${corrida.distancia_km ?? "—"} km • ⏱️ ~${corrida.tempo_min ?? "—"} min\n` +
      `💰 Valor: R$ ${formatBRL(corrida.preco)}\n\n` +
      `Para aceitar ou recusar, abra o link:\n${link}`;

    await enqueueMessage(supabase, motorista.telefone, corpo, {
      corrida_id: corridaId,
    });

    return jsonResponse({
      ok: true,
      despacho_id: resultado.despacho_id,
      motorista_id: motorista.id,
    });
  } catch (error) {
    console.error("[mob-dispatch] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
