// mob-cron-dispatch — re-despacha ofertas 'enviado' há mais de 3 minutos
// sem resposta: marca o despacho como expirado e chama mob-dispatch para a
// corrida (a RPC escolhe o próximo motorista disponível).
// Invocável manualmente (POST, sem corpo necessário); o cron do Supabase
// fica para depois (ver CONTRACT.md).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  getSupabaseClient,
  invokeFunction,
  jsonResponse,
} from "../_shared/mob.ts";

const EXPIRACAO_MINUTOS = 3;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();

  try {
    const limite = new Date(Date.now() - EXPIRACAO_MINUTOS * 60 * 1000).toISOString();

    const { data: expirados, error } = await supabase
      .from("mob_despachos")
      .select("id, corrida_id, motorista_id")
      .eq("status", "enviado")
      .lt("enviado_at", limite);
    if (error) {
      console.error("[mob-cron-dispatch] Erro ao buscar despachos:", error);
      return jsonResponse({ error: error.message }, 500);
    }

    const resultados: any[] = [];
    for (const despacho of expirados ?? []) {
      // Marca expirado (só se ainda estiver 'enviado' — evita condição de corrida).
      const { error: updError } = await supabase
        .from("mob_despachos")
        .update({ status: "expirado", respondido_at: new Date().toISOString() })
        .eq("id", despacho.id)
        .eq("status", "enviado");
      if (updError) {
        console.error(`[mob-cron-dispatch] Erro ao expirar ${despacho.id}:`, updError);
        resultados.push({ despacho_id: despacho.id, ok: false, erro: updError.message });
        continue;
      }

      // Re-despacha a corrida para o próximo motorista disponível.
      const r = await invokeFunction("mob-dispatch", { corrida_id: despacho.corrida_id });
      console.log(
        `[mob-cron-dispatch] Despacho ${despacho.id} expirado; re-despacho da corrida ${despacho.corrida_id}: ok=${r.ok}`,
      );
      resultados.push({
        despacho_id: despacho.id,
        corrida_id: despacho.corrida_id,
        ok: r.ok,
        resultado: r.data ?? null,
      });
    }

    return jsonResponse({
      ok: true,
      expirados: resultados.length,
      resultados,
    });
  } catch (error) {
    console.error("[mob-cron-dispatch] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
