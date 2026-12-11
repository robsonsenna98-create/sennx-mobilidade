// mob-driver-action — endpoint público do motorista (link com token).
// verify_jwt = false em supabase/config.toml.
//
// GET ?token=<token> — dados da oferta (corrida, motorista, passageiro,
//   origem, destino, preço, status). Nunca expõe dados de outras
//   corridas/motoristas/passageiros: só a corrida atribuída ao token.
// POST {token, acao} — acao aceitar|recusar chama mob_responder_despacho;
//   acao a_caminho|cheguei|iniciada|finalizada chama
//   mob_atualizar_status_corrida (migration 0004) validando o motorista
//   da oferta; acao concluir chama mob_concluir_corrida validando o
//   motorista da oferta.
// POST {token, acao:"localizacao", lat, lng} — atualiza a posição GPS do
//   motorista (throttle de 5s); lat/lng só são aceitos com token válido.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  enqueueMessage,
  enviarLinkAcompanhamento,
  formatBRL,
  getSupabaseClient,
  jsonResponse,
  linkAcompanhamento,
} from "../_shared/mob.ts";
import { montarPixCopiaECola } from "../_shared/pix.ts";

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
      "id, passageiro_id, status, preco, distancia_km, tempo_min, origem_texto, destino_texto, origem_bairro, destino_bairro, origem_lat, origem_lng, motorista_id, aceita_at, concluida_at",
    )
    .eq("id", despacho.corrida_id)
    .maybeSingle();

  const { data: motorista } = await supabase
    .from("mob_motoristas")
    .select("id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at")
    .eq("id", despacho.motorista_id)
    .maybeSingle();

  // Passageiro da corrida atribuída a este token (nunca de outra corrida).
  let passageiro: any = null;
  if (corrida?.passageiro_id) {
    const { data } = await supabase
      .from("mob_passageiros")
      .select("id, nome, telefone")
      .eq("id", corrida.passageiro_id)
      .maybeSingle();
    passageiro = data ?? null;
  }

  // Campos da migration 0004 (qtd_passageiros, agendada_para, *_at).
  // Consulta separada e tolerante: até a 0004 ser aplicada, as colunas não
  // existem e o select falha — nesse caso os campos ficam null e a oferta
  // continua carregando normalmente.
  let camposNovos: Record<string, unknown> = {};
  const { data: corridaExtra, error: erroExtra } = await supabase
    .from("mob_corridas")
    .select("qtd_passageiros, agendada_para, cheguei_at, a_caminho_at, em_andamento_at")
    .eq("id", despacho.corrida_id)
    .maybeSingle();
  if (!erroExtra && corridaExtra) camposNovos = corridaExtra as Record<string, unknown>;

  return { despacho, corrida, motorista, passageiro, camposNovos };
}

/**
 * Geração da cobrança Pix na finalização (migration 0007).
 * Chamado DEPOIS da finalização confirmada ("finalizada" via
 * mob_atualizar_status_corrida e "concluir" via mob_concluir_corrida).
 * Nunca quebra a resposta ao motorista: qualquer erro aqui é registrado
 * e a cobrança é omitida (o motorista já recebeu o ok da finalização).
 * Retorna 'gerada' | 'sem_chave' | 'nao_pix', ou null quando não há o que
 * informar (sem pagamento registrado ainda, ou falha ao gravar — ex.:
 * colunas da 0007 ainda não aplicadas).
 */
async function gerarCobrancaPix(
  supabase: any,
  corridaId: string,
  telefonePassageiro: string | null | undefined,
): Promise<"gerada" | "sem_chave" | "nao_pix" | null> {
  try {
    // Forma de pagamento: leitura tolerante — até a 0007 ser aplicada a
    // coluna não existe e o select falha; nesse caso vale null (padrão Pix).
    let formaPagamento: string | null = null;
    let precoCorrida: number | null = null;
    const { data: corridaPg, error: erroPg } = await supabase
      .from("mob_corridas")
      .select("forma_pagamento, preco")
      .eq("id", corridaId)
      .maybeSingle();
    if (!erroPg && corridaPg) {
      formaPagamento = corridaPg.forma_pagamento ?? null;
      precoCorrida = Number(corridaPg.preco);
    }

    // Dinheiro: não gera cobrança.
    if (formaPagamento === "dinheiro") return "nao_pix";

    // Chave Pix e recebedor cadastrados pela central (mob_config.pagamento
    // {pix_chave, pix_recebedor} — os campos são criados em Configurações
    // pela frente de frontend; aqui só LEIA essa chave).
    const { data: cfgPag } = await supabase
      .from("mob_config")
      .select("value")
      .eq("key", "pagamento")
      .maybeSingle();
    const pixChave = String(cfgPag?.value?.pix_chave ?? "").trim() || null;
    const pixRecebedor = String(cfgPag?.value?.pix_recebedor ?? "").trim() || null;

    // Pagamento da corrida (criado pelo mob_concluir_corrida na finalização).
    // Se a coluna copia_e_cola ainda não existir, o select falha e data
    // vem null — nesse caso não há o que fazer ainda.
    const { data: pagamento } = await supabase
      .from("mob_pagamentos")
      .select("id, valor, copia_e_cola")
      .eq("corrida_id", corridaId)
      .maybeSingle();
    if (!pagamento) return null;

    // Pix sem chave cadastrada: não gera; registra o motivo (tolerante —
    // se a coluna cobranca_obs ainda não existir, só segue).
    if (!pixChave) {
      const { error } = await supabase
        .from("mob_pagamentos")
        .update({ cobranca_obs: "sem chave Pix cadastrada" })
        .eq("id", pagamento.id);
      if (error) {
        console.warn(
          "[mob-driver-action] cobranca_obs não gravada (coluna pode não existir ainda):",
          error.message,
        );
      }
      return "sem_chave";
    }

    // Idempotente: se já houver copia-e-cola, não gera de novo.
    if (pagamento.copia_e_cola) return "gerada";

    const valor = Number(pagamento.valor ?? precoCorrida);
    if (!Number.isFinite(valor) || valor <= 0) return null;
    const copiaECola = montarPixCopiaECola({
      chave: pixChave,
      recebedor: pixRecebedor ?? "SENNX MOBILIDADE",
      valor,
    });

    const { error: erroSave } = await supabase
      .from("mob_pagamentos")
      .update({ copia_e_cola: copiaECola })
      .eq("id", pagamento.id)
      .is("copia_e_cola", null);
    if (erroSave) {
      console.warn(
        "[mob-driver-action] copia_e_cola não gravado (coluna pode não existir ainda):",
        erroSave.message,
      );
      return null;
    }

    // Avisa o passageiro no WhatsApp (fila; mob-sender envia).
    if (telefonePassageiro) {
      const appUrl = (Deno.env.get("MOB_APP_URL") ?? "").replace(/\/$/, "");
      const link = appUrl ? `${appUrl}/acompanhar?id=${corridaId}` : null;
      const texto =
        `Corrida finalizada! Valor R$ ${formatBRL(valor)}. Pague com Pix copiando o código abaixo` +
        (link ? ` ou pelo link com o QR: ${link}` : "") +
        `\n\n${copiaECola}`;
      await enqueueMessage(supabase, telefonePassageiro, texto, {
        tipo: "texto",
        corrida_id: corridaId,
      });
    }
    return "gerada";
  } catch (err) {
    console.error("[mob-driver-action] Erro ao gerar cobrança Pix:", err);
    return null;
  }
}

/**
 * Ações de andamento da corrida (a_caminho, cheguei, iniciada, finalizada).
 * Mesmo padrão de validação das ações existentes: token válido, corrida e
 * motorista conferidos (o motorista da corrida tem que ser o do despacho).
 * A transição em si é validada pelo RPC mob_atualizar_status_corrida
 * (migration 0004): ação fora de ordem volta {ok:false, erro} e o
 * motorista é avisado sem travar a página.
 */
async function atualizarStatusCorrida(supabase: any, token: string, acao: string) {
  const oferta = await buscarOferta(supabase, token);
  if (!oferta || !oferta.corrida || !oferta.motorista) {
    return jsonResponse({ ok: false, erro: "token_invalido" }, 404);
  }
  // Valida que quem age é o motorista da oferta (não outro).
  if (oferta.corrida.motorista_id !== oferta.motorista.id) {
    return jsonResponse({ ok: false, erro: "motorista_diferente" }, 403);
  }
  const { data, error } = await supabase.rpc("mob_atualizar_status_corrida", {
    p_corrida_id: oferta.corrida.id,
    p_motorista_id: oferta.motorista.id,
    p_acao: acao,
  });
  if (error) {
    console.error("[mob-driver-action] RPC error:", error);
    return jsonResponse({ error: error.message }, 500);
  }
  if (!data?.ok) {
    return jsonResponse({ ok: false, erro: data?.erro ?? "acao_falhou", detalhe: data }, 400);
  }
  // Só a finalização gera cobrança Pix (o RPC já concluiu a corrida e
  // criou o pagamento). As demais ações de andamento não geram nada.
  let cobrancaPix: "gerada" | "sem_chave" | "nao_pix" | null = null;
  if (acao === "finalizada") {
    cobrancaPix = await gerarCobrancaPix(supabase, oferta.corrida.id, oferta.passageiro?.telefone);
  }
  // Alertas ao passageiro (só após o RPC confirmar a transição).
  // 'a_caminho' não tinha alerta nenhum; 'cheguei' tinha o insert no RPC
  // (removido na migration 0008) — este é o ÚNICO alerta de cheguei, agora
  // COM o link de acompanhamento. Cada transição só acontece uma vez
  // (o RPC valida a ordem), então o alerta não duplica. Erros de envio
  // nunca quebram a resposta ao motorista.
  if (acao === "a_caminho" || acao === "cheguei") {
    try {
      const telefone = oferta.passageiro?.telefone;
      if (telefone) {
        const link = linkAcompanhamento(oferta.corrida.id);
        const sufixoLink = link ? `\nAcompanhe em tempo real: ${link}` : "";
        const motorista = oferta.motorista;
        const carro = [motorista.carro_modelo, motorista.carro_cor]
          .filter(Boolean)
          .join(" ");
        const texto = acao === "a_caminho"
          ? `🚗 Seu motorista está a caminho! ${motorista.nome}` +
            (carro || motorista.carro_placa
              ? ` — ${carro}${motorista.carro_placa ? `, placa ${motorista.carro_placa}` : ""}.`
              : ".") +
            sufixoLink
          : `📍 Seu motorista chegou ao local de embarque.${sufixoLink}`;
        await enqueueMessage(supabase, telefone, texto, {
          tipo: "texto",
          corrida_id: oferta.corrida.id,
        });
      }
    } catch (err) {
      console.error(`[mob-driver-action] Erro ao alertar passageiro (${acao}):`, err);
    }
  }
  return jsonResponse({
    ok: true,
    ...data,
    ...(cobrancaPix ? { cobranca_pix: cobrancaPix } : {}),
  });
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
      const { despacho, corrida, motorista, passageiro, camposNovos } = oferta;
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
          origem_lat: corrida.origem_lat,
          origem_lng: corrida.origem_lng,
          destino: corrida.destino_texto,
          destino_bairro: corrida.destino_bairro,
          distancia_km: corrida.distancia_km,
          tempo_min: corrida.tempo_min,
          preco: corrida.preco,
          preco_formatado: `R$ ${formatBRL(corrida.preco)}`,
          qtd_passageiros: camposNovos.qtd_passageiros ?? null,
          agendada_para: camposNovos.agendada_para ?? null,
          a_caminho_at: camposNovos.a_caminho_at ?? null,
          cheguei_at: camposNovos.cheguei_at ?? null,
          em_andamento_at: camposNovos.em_andamento_at ?? null,
          aceita_at: corrida.aceita_at,
          concluida_at: corrida.concluida_at,
        },
        passageiro: passageiro
          ? { id: passageiro.id, nome: passageiro.nome, telefone: passageiro.telefone }
          : null,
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
        // Aceite confirmado: envia ao passageiro o link de acompanhamento,
        // SOMENTE se ainda não enviado (deduplicação por
        // link_mapa_enviado_em, migration 0008 — ver enviarLinkAcompanhamento
        // em _shared/mob.ts). Erros nunca quebram a resposta ao motorista.
        if (acao === "aceitar") {
          try {
            const oferta = await buscarOferta(supabase, token);
            if (oferta?.corrida?.id) {
              await enviarLinkAcompanhamento(
                supabase,
                oferta.corrida.id,
                oferta.passageiro?.telefone,
              );
            }
          } catch (err) {
            console.error("[mob-driver-action] Erro ao enviar link ao passageiro (aceitar):", err);
          }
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
        const cobrancaPix = await gerarCobrancaPix(supabase, oferta.corrida.id, oferta.passageiro?.telefone);
        return jsonResponse({
          ok: true,
          ...data,
          ...(cobrancaPix ? { cobranca_pix: cobrancaPix } : {}),
        });
      }

      if (
        acao === "a_caminho" ||
        acao === "cheguei" ||
        acao === "iniciada" ||
        acao === "finalizada"
      ) {
        return atualizarStatusCorrida(supabase, token, acao);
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
        { ok: false, erro: "acao_invalida", detalhe: "acao deve ser aceitar, recusar, concluir, a_caminho, cheguei, iniciada, finalizada, online, offline ou localizacao" },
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
