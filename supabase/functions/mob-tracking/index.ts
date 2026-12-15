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

/** Velocidade média usada no tempo estimado (km/h). */
const VELOCIDADE_MEDIA_KMH = 30;

/** Distância em linha reta (haversine) entre dois pontos, em km. */
function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371; // raio da Terra em km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Distância e tempo estimado do motorista até o alvo da corrida.
 * Alvo: embarque (origem) — ou destino quando a corrida está
 * 'em_andamento'. Sem GPS do motorista ou sem coordenadas do alvo,
 * devolve null nos três campos (nunca quebra a resposta).
 */
function estimarChegada(
  corrida: any,
  motorista: any,
): { distancia_km: number | null; tempo_estimado_min: number | null; alvo: "embarque" | "destino" | null } {
  const nulo = { distancia_km: null, tempo_estimado_min: null, alvo: null as null };
  if (motorista?.lat == null || motorista?.lng == null) return nulo;
  const mLat = Number(motorista.lat);
  const mLng = Number(motorista.lng);
  if (!Number.isFinite(mLat) || !Number.isFinite(mLng)) return nulo;
  const emAndamento = corrida.status === "em_andamento";
  const alvo = emAndamento ? "destino" as const : "embarque" as const;
  const alvoLat = emAndamento ? corrida.destino_lat : corrida.origem_lat;
  const alvoLng = emAndamento ? corrida.destino_lng : corrida.origem_lng;
  if (alvoLat == null || alvoLng == null) return nulo;
  const tLat = Number(alvoLat);
  const tLng = Number(alvoLng);
  if (!Number.isFinite(tLat) || !Number.isFinite(tLng)) return nulo;
  const distanciaKm = Math.round(haversineKm(mLat, mLng, tLat, tLng) * 100) / 100;
  const tempoEstimadoMin = Math.round((distanciaKm / VELOCIDADE_MEDIA_KMH) * 60);
  return { distancia_km: distanciaKm, tempo_estimado_min: tempoEstimadoMin, alvo };
}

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

    const estimativa = estimarChegada(corrida, motorista);

    // Pagamento (Pix copia e cola/QR na tela de acompanhamento). Leitura
    // tolerante: sem as colunas da migration 0007, pagamento vem null.
    // A forma escolhida pelo passageiro manda no meio (dinheiro não mostra Pix).
    let pagamento: any = null;
    if (corrida.status === "concluida") {
      const { data: pg, error: erroPg } = await supabase
        .from("mob_pagamentos")
        .select("meio, valor, status, copia_e_cola, cobranca_obs")
        .eq("corrida_id", id)
        .maybeSingle();
      if (!erroPg && pg) {
        let formaPagamento: string | null = null;
        const { data: corridaPg, error: erroForma } = await supabase
          .from("mob_corridas")
          .select("forma_pagamento")
          .eq("id", id)
          .maybeSingle();
        if (!erroForma && corridaPg) formaPagamento = corridaPg.forma_pagamento ?? null;
        pagamento = {
          meio: formaPagamento ?? pg.meio ?? "pix",
          valor: pg.valor,
          status: pg.status,
          copia_e_cola: formaPagamento === "dinheiro" ? null : pg.copia_e_cola ?? null,
          cobranca_obs: pg.cobranca_obs ?? null,
        };
      }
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
      pagamento,
      distancia_km: estimativa.distancia_km,
      tempo_estimado_min: estimativa.tempo_estimado_min,
      alvo: estimativa.alvo,
    });
  } catch (error) {
    console.error("[mob-tracking] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ ok: false, erro: "erro_interno", detalhe: message }, 500);
  }
});
