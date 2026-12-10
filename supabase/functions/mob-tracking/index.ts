// mob-tracking — acompanhamento público da corrida (mapa ao vivo).
// verify_jwt = false em supabase/config.toml.
//
// GET ?id=<uuid da corrida> — retorna SOMENTE dados seguros para o
// passageiro acompanhar a corrida: status, preço, origem/destino e a
// posição atual do motorista. NUNCA retorna telefone, token de despacho
// ou dados de outras corridas.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders, getSupabaseClient, jsonResponse } from "../_shared/mob.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "GET") {
    return jsonResponse({ error: "Método não suportado" }, 405);
  }

  try {
    const id = new URL(req.url).searchParams.get("id") ?? "";
    if (!id || !UUID_RE.test(id)) {
      return jsonResponse({ ok: false, erro: "corrida_nao_encontrada" }, 404);
    }

    const supabase = getSupabaseClient();

    const { data: corrida, error } = await supabase
      .from("mob_corridas")
      .select(
        "id, status, preco, distancia_km, tempo_min, " +
          "origem_texto, origem_lat, origem_lng, origem_bairro, " +
          "destino_texto, destino_lat, destino_lng, destino_bairro, " +
          "aceita_at, concluida_at, motorista_id, passageiro_id",
      )
      .eq("id", id)
      .maybeSingle();
    if (error || !corrida) {
      return jsonResponse({ ok: false, erro: "corrida_nao_encontrada" }, 404);
    }

    let motorista = null;
    if (corrida.motorista_id) {
      const { data } = await supabase
        .from("mob_motoristas")
        .select("id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at")
        .eq("id", corrida.motorista_id)
        .maybeSingle();
      if (data) {
        motorista = {
          id: data.id,
          nome: data.nome,
          carro_modelo: data.carro_modelo,
          carro_cor: data.carro_cor,
          carro_placa: data.carro_placa,
          lat: data.lat,
          lng: data.lng,
          ultima_localizacao_at: data.ultima_localizacao_at,
        };
      }
    }

    let passageiro_nome: string | null = null;
    if (corrida.passageiro_id) {
      const { data } = await supabase
        .from("mob_passageiros")
        .select("nome")
        .eq("id", corrida.passageiro_id)
        .maybeSingle();
      passageiro_nome = data?.nome ?? null;
    }

    return jsonResponse({
      ok: true,
      corrida: {
        id: corrida.id,
        status: corrida.status,
        preco: corrida.preco,
        distancia_km: corrida.distancia_km,
        tempo_min: corrida.tempo_min,
        origem_texto: corrida.origem_texto,
        origem_lat: corrida.origem_lat,
        origem_lng: corrida.origem_lng,
        origem_bairro: corrida.origem_bairro,
        destino_texto: corrida.destino_texto,
        destino_lat: corrida.destino_lat,
        destino_lng: corrida.destino_lng,
        destino_bairro: corrida.destino_bairro,
        aceita_at: corrida.aceita_at,
        concluida_at: corrida.concluida_at,
      },
      motorista,
      passageiro_nome,
    });
  } catch (error) {
    console.error("[mob-tracking] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ ok: false, erro: "erro_interno", detalhe: message }, 500);
  }
});
