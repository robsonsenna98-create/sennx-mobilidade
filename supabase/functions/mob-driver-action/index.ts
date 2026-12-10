// mob-driver-action — endpoint público do motorista (link com token).
// verify_jwt = false em supabase/config.toml.
//
// GET ?token=<token> — dados da oferta (corrida, motorista, origem, destino,
//   preço, status). Nunca expõe dados de outras corridas/motoristas.
// POST {token, acao} — acao aceitar|recusar chama mob_responder_despacho;
//   acao concluir chama mob_concluir_corrida validando o motorista da oferta.
// POST {token, acao:"localizacao", lat, lng} — atualiza a posição GPS do
//   motorista (throttle de 5s); lat/lng só são aceitos com token válido.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  formatBRL,
  getSupabaseClient,
  jsonResponse,
} from "../_shared/mob.ts";

async function buscarOferta(supabase: any, token: string) {
  const { data: despacho, error } = await supabase
    .from("mob_despachos")
    .select("id, corrida_id, motorista_id, token, status, enviado_at, respondido_at")
    .eq("token", token)
    .maybeSingle();
  if (error || !despacho) return null;

  const { data: corrida } = await supabase
    .from("mob_corridas")
    .select(
      "id, status, preco, distancia_km, tempo_min, origem_texto, destino_texto, origem_bairro, destino_bairro, motorista_id, aceita_at, concluida_at",
    )
    .eq("id", despacho.corrida_id)
    .maybeSingle();

  const { data: motorista } = await supabase
    .from("mob_motoristas")
    .select("id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at")
    .eq("id", despacho.motorista_id)
    .maybeSingle();

  return { despacho, corrida, motorista };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();

  try {
    // ---------- GET: consulta da oferta ----------
    if (req.method === "GET") {
      const token = new URL(req.url).searchParams.get("token") ?? "";
      if (!token) {
        return jsonResponse({ ok: false, erro: "token_obrigatorio" }, 400);
      }
      const oferta = await buscarOferta(supabase, token);
      if (!oferta || !oferta.corrida || !oferta.motorista) {
        return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
      }
      const { despacho, corrida, motorista } = oferta;
      return jsonResponse({
        ok: true,
        despacho: {
          id: despacho.id,
          status: despacho.status,
          enviado_at: despacho.enviado_at,
          respondido_at: despacho.respondido_at,
        },
        corrida: {
          id: corrida.id,
          status: corrida.status,
          origem: corrida.origem_texto,
          origem_bairro: corrida.origem_bairro,
          destino: corrida.destino_texto,
          destino_bairro: corrida.destino_bairro,
          distancia_km: corrida.distancia_km,
          tempo_min: corrida.tempo_min,
          preco: corrida.preco,
          preco_formatado: `R$ ${formatBRL(corrida.preco)}`,
          aceita_at: corrida.aceita_at,
          concluida_at: corrida.concluida_at,
        },
        motorista: {
          id: motorista.id,
          nome: motorista.nome,
          carro_modelo: motorista.carro_modelo,
          carro_cor: motorista.carro_cor,
          carro_placa: motorista.carro_placa,
        },
      });
    }

    // ---------- POST: ação do motorista ----------
    if (req.method === "POST") {
      const body = await req.json();
      const token: string = body?.token ?? "";
      const acao: string = body?.acao ?? "";
      if (!token || !acao) {
        return jsonResponse({ ok: false, erro: "token e acao são obrigatórios" }, 400);
      }

      if (acao === "aceitar" || acao === "recusar") {
        const { data, error } = await supabase.rpc("mob_responder_despacho", {
          p_token: token,
          p_acao: acao,
        });
        if (error) {
          console.error("[mob-driver-action] RPC error:", error);
          return jsonResponse({ error: error.message }, 500);
        }
        if (!data?.ok) {
          return jsonResponse({ ok: false, erro: data?.erro ?? "acao_falhou", detalhe: data }, 400);
        }
        return jsonResponse({ ok: true, ...data });
      }

      if (acao === "concluir") {
        const oferta = await buscarOferta(supabase, token);
        if (!oferta || !oferta.corrida || !oferta.motorista) {
          return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
        }
        // Valida que quem conclui é o motorista da oferta (não outro).
        if (oferta.corrida.motorista_id !== undefined && oferta.corrida.motorista_id !== null) {
          // A corrida já tem motorista atribuído: tem que ser o da oferta.
          if (oferta.corrida.motorista_id !== oferta.motorista.id) {
            return jsonResponse({ ok: false, erro: "motorista_diferente" }, 403);
          }
        }
        const { data, error } = await supabase.rpc("mob_concluir_corrida", {
          p_corrida_id: oferta.corrida.id,
          p_motorista_id: oferta.motorista.id,
        });
        if (error) {
          console.error("[mob-driver-action] RPC error:", error);
          return jsonResponse({ error: error.message }, 500);
        }
        if (!data?.ok) {
          return jsonResponse({ ok: false, erro: data?.erro ?? "conclusao_falhou", detalhe: data }, 400);
        }
        return jsonResponse({ ok: true, ...data });
      }

      if (acao === "a_caminho") {
        const oferta = await buscarOferta(supabase, token);
        if (!oferta || !oferta.corrida || !oferta.motorista) {
          return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
        }
        if (oferta.corrida.status !== "aceita") {
          return jsonResponse({ ok: false, erro: "status_invalido", status: oferta.corrida.status }, 400);
        }
        if (oferta.corrida.motorista_id !== oferta.motorista.id) {
          return jsonResponse({ ok: false, erro: "motorista_diferente" }, 403);
        }
        const { error } = await supabase
          .from("mob_corridas")
          .update({ status: "a_caminho", updated_at: new Date().toISOString() })
          .eq("id", oferta.corrida.id)
          .eq("status", "aceita");
        if (error) {
          return jsonResponse({ error: error.message }, 500);
        }
        return jsonResponse({ ok: true, acao: "a_caminho", corrida_id: oferta.corrida.id });
      }

      if (acao === "online" || acao === "offline") {
        const oferta = await buscarOferta(supabase, token);
        if (!oferta || !oferta.motorista) {
          return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
        }
        const { error } = await supabase
          .from("mob_motoristas")
          .update({
            online: acao === "online",
            ultima_localizacao_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", oferta.motorista.id);
        if (error) {
          return jsonResponse({ error: error.message }, 500);
        }
        return jsonResponse({ ok: true, acao, motorista_id: oferta.motorista.id });
      }

      if (acao === "localizacao") {
        const oferta = await buscarOferta(supabase, token);
        if (!oferta || !oferta.motorista) {
          return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
        }
        // lat/lng só são aceitos com token válido (oferta acima) e motorista existente.
        const lat = Number(body?.lat);
        const lng = Number(body?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          return jsonResponse({ ok: false, erro: "lat_lng_invalidos" }, 400);
        }
        // Limites do Brasil (aproximados): lat [-33, 5], lng [-74, -34].
        if (lat < -33 || lat > 5 || lng < -74 || lng > -34) {
          return jsonResponse({ ok: false, erro: "lat_lng_fora_do_brasil" }, 400);
        }
        // Throttle: ignora atualizações com menos de 5s desde a última.
        const ultima = oferta.motorista.ultima_localizacao_at
          ? new Date(oferta.motorista.ultima_localizacao_at).getTime()
          : null;
        if (ultima !== null && Date.now() - ultima < 5000) {
          return jsonResponse({ ok: true, limitado: true });
        }
        const agora = new Date().toISOString();
        const { error } = await supabase
          .from("mob_motoristas")
          .update({ lat, lng, ultima_localizacao_at: agora, updated_at: agora })
          .eq("id", oferta.motorista.id);
        if (error) {
          return jsonResponse({ error: error.message }, 500);
        }
        return jsonResponse({ ok: true, motorista_id: oferta.motorista.id, lat, lng });
      }

      return jsonResponse(
        { ok: false, erro: "acao_invalida", detalhe: "acao deve ser aceitar, recusar, concluir, a_caminho, online, offline ou localizacao" },
        400,
      );
    }

    return jsonResponse({ error: "Método não suportado" }, 405);
  } catch (error) {
    console.error("[mob-driver-action] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
