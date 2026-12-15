// mob-route — geocodifica origem/destino com Nominatim e calcula a rota
// com o OSRM público. Nunca inventa endereço: se a geocodificação falhar,
// retorna {ok:false, erro} para a IA pedir esclarecimento ao passageiro.
//
// POST { origem: string | {lat,lng}, destino: string | {lat,lng}, geometria?: boolean }
// -> {ok:true, origem:{lat,lng,texto,bairro}, destino:{...}, distancia_km, tempo_min}
//    com geometria:true, inclui ainda rota: [[lat,lng], ...] (GeoJSON [lng,lat] invertido).
// -> {ok:false, erro}

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  exigirAutenticado,
  getMobConfig,
  getSupabaseClient,
  jsonResponse,
  type Cobertura,
} from "../_shared/mob.ts";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const OSRM_URL = "https://router.project-osrm.org/route/v1/driving";
const USER_AGENT = "SennxMobilidade/1.0";

interface Ponto {
  lat: number;
  lng: number;
  texto: string;
  bairro: string | null;
}

async function geocode(
  query: string | { lat: number; lng: number },
  cobertura: Cobertura,
): Promise<Ponto | null> {
  if (typeof query === "object" && query !== null) {
    const lat = Number(query.lat);
    const lng = Number(query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng, texto: "Localização enviada", bairro: null };
  }
  const texto = String(query ?? "").trim();
  if (!texto) return null;

  // Cidade atendida vem de Configurações → Cobertura (cadastro por CEP):
  // o mesmo sistema geocodifica em Marataízes/ES ou em qualquer cidade
  // cadastrada, sem viés fixo no código.
  const params = new URLSearchParams({
    q: `${texto}, ${cobertura.cidade_nome}, ${cobertura.uf}, Brasil`,
    format: "json",
    addressdetails: "1",
    limit: "1",
    countrycodes: "br",
  });
  const res = await fetch(`${NOMINATIM_URL}?${params}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) {
    console.error("[mob-route] Nominatim error:", res.status);
    return null;
  }
  const results = await res.json();
  if (!Array.isArray(results) || results.length === 0) return null;

  const r = results[0];
  const addr = r.address ?? {};
  let bairro =
    addr.suburb ?? addr.neighbourhood ?? addr.quarter ?? addr.district ?? null;
  // Se o passageiro citou um bairro da cobertura cadastrada, usa o nome
  // canônico da lista (casa com os Preços por bairro mesmo se o mapa
  // devolver outro nome para o mesmo lugar).
  const normalizar = (s: string) =>
    s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const textoNorm = normalizar(texto);
  const bairroCadastrado = cobertura.bairros.find(
    (b) => b.length >= 3 && textoNorm.includes(normalizar(b)),
  );
  if (bairroCadastrado) bairro = bairroCadastrado;
  return {
    lat: parseFloat(r.lat),
    lng: parseFloat(r.lon),
    texto: r.display_name ?? texto,
    bairro,
  };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  const naoAutenticado = await exigirAutenticado(req, getSupabaseClient());
  if (naoAutenticado) return naoAutenticado;
  try {
    const body = await req.json();
    const config = await getMobConfig(getSupabaseClient());
    const origem = await geocode(body?.origem, config.cobertura);
    if (!origem) {
      return jsonResponse({
        ok: false,
        erro: "origem_nao_encontrada",
        detalhe: "Não consegui localizar o endereço de origem. Peça um endereço mais completo (rua, número e bairro).",
      });
    }
    const destino = await geocode(body?.destino, config.cobertura);
    if (!destino) {
      return jsonResponse({
        ok: false,
        erro: "destino_nao_encontrado",
        detalhe: "Não consegui localizar o endereço de destino. Peça um endereço mais completo (rua, número e bairro).",
      });
    }

    const comGeometria = body?.geometria === true;
    const osrmUrl =
      `${OSRM_URL}/${origem.lng},${origem.lat};${destino.lng},${destino.lat}` +
      (comGeometria
        ? `?overview=full&geometries=geojson&steps=false`
        : `?overview=false&steps=false`);
    const routeRes = await fetch(osrmUrl, {
      headers: { "User-Agent": USER_AGENT },
    });
    if (!routeRes.ok) {
      console.error("[mob-route] OSRM error:", routeRes.status);
      return jsonResponse({
        ok: false,
        erro: "rota_nao_calculada",
        detalhe: "Não consegui calcular a rota entre os dois endereços.",
      });
    }
    const routeData = await routeRes.json();
    const route = routeData?.routes?.[0];
    if (!route || routeData?.code !== "Ok") {
      return jsonResponse({
        ok: false,
        erro: "rota_nao_calculada",
        detalhe: "Não consegui calcular a rota entre os dois endereços.",
      });
    }

    const distanciaKm = Math.round((route.distance / 1000) * 100) / 100;
    const tempoMin = Math.max(1, Math.round(route.duration / 60));

    // GeoJSON devolve coordenadas [lng,lat]; o mapa usa [lat,lng].
    let rota: Array<[number, number]> | undefined;
    if (comGeometria && Array.isArray(route.geometry?.coordinates)) {
      rota = route.geometry.coordinates.map(
        ([lng, lat]: [number, number]) => [lat, lng] as [number, number],
      );
    }

    return jsonResponse({
      ok: true,
      origem,
      destino,
      distancia_km: distanciaKm,
      tempo_min: tempoMin,
      ...(rota ? { rota } : {}),
    });
  } catch (error) {
    console.error("[mob-route] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ ok: false, erro: "erro_interno", detalhe: message }, 500);
  }
});
