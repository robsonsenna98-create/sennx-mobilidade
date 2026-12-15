// mob-dispatch — distribuição da corrida ao motorista (etapa 5 do fluxo Eva).
// POST { corrida_id } — chama a RPC mob_despachar_corrida (rodízio), monta a
// mensagem única aprovada (cliente, embarque+mapa, destino,
// passageiros/horário, valor/pagamento, distância/tempo, link
// Aceitar/Recusar, prazo de 1 minuto) e enfileira em mob_fila_envio
// (tipo 'oferta_motorista'); mob-sender/cron drenam a fila.
// POST { corrida_id, despacho_id } — o despacho JÁ foi criado (ex.: RPC
// mob_responder_despacho ao recusar já escolheu o próximo): só enfileira a
// mensagem para esse motorista, sem criar outro despacho. Deduplicado pela
// fila (mesma corrida+telefone+tipo após o despacho).
// POST { simular: true, dados: {...} } — só renderiza as mensagens de
// oferta/confirmação com os dados informados, sem tocar no banco nem
// enviar nada (teste interno; função com verify_jwt).
// Sem motorista disponível: enfileira aviso ao passageiro.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  enqueueMessage,
  exigirAutenticado,
  getMobConfig,
  getSupabaseClient,
  invokeFunction,
  jsonResponse,
  montarMensagemMotoristaConfirmado,
  montarMensagemOfertaMotorista,
  OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS,
} from "../_shared/mob.ts";

function formatarQuando(agendadaPara: string | null | undefined): string {
  if (!agendadaPara) return "Agora";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(agendadaPara));
}

function linkMotorista(token: string): string {
  const appUrl = (Deno.env.get("MOB_APP_URL") ?? "").replace(/\/$/, "");
  return appUrl ? `${appUrl}/motorista?token=${token}` : `token=${token}`;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const naoAutenticado = await exigirAutenticado(req, getSupabaseClient());
    if (naoAutenticado) return naoAutenticado;

    // ---------- Simulação (sem banco, sem envio) ----------
    if (body?.simular === true) {
      const d = body?.dados ?? {};
      const oferta = montarMensagemOfertaMotorista({
        clienteNome: d.cliente_nome ?? "Cliente Teste",
        clienteTelefone: d.cliente_telefone ?? "5528999990000",
        origemTexto: d.origem_texto ?? "Centro, perto da praça",
        origemLat: d.origem_lat ?? null,
        origemLng: d.origem_lng ?? null,
        destinoTexto: d.destino_texto ?? "Praia Central",
        qtdPassageiros: d.qtd_passageiros ?? 2,
        quando: formatarQuando(d.agendada_para ?? null),
        preco: d.preco ?? 15,
        formaPagamento: d.forma_pagamento ?? "pix",
        distanciaKm: d.distancia_km ?? 4.2,
        tempoMin: d.tempo_min ?? 12,
        linkAceitarRecusar: linkMotorista("SIMULACAO"),
        cidade: d.cidade ?? null,
      });
      const confirmacao = montarMensagemMotoristaConfirmado({
        motoristaNome: d.motorista_nome ?? "Motorista Teste",
        carroModelo: d.carro_modelo ?? "Onix",
        carroCor: d.carro_cor ?? "branco",
        carroPlaca: d.carro_placa ?? "ABC1D23",
        origemTexto: d.origem_texto ?? "Centro, perto da praça",
        destinoTexto: d.destino_texto ?? "Praia Central",
        preco: d.preco ?? 15,
        formaPagamento: d.forma_pagamento ?? "pix",
        linkAoVivo: `${(Deno.env.get("MOB_APP_URL") ?? "https://sennx-mobilidade.vercel.app").replace(/\/$/, "")}/acompanhar?id=SIMULACAO`,
      });
      return jsonResponse({
        ok: true,
        simulacao: true,
        timeout_segundos: OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS,
        mensagem_motorista: oferta,
        mensagem_cliente_aceite: confirmacao,
      });
    }

    const supabase = getSupabaseClient();
    const corridaId: string | undefined = body?.corrida_id;
    if (!corridaId) {
      return jsonResponse({ error: "corrida_id é obrigatório" }, 400);
    }

    const { data: corrida, error: corridaError } = await supabase
      .from("mob_corridas")
      .select(
        "id, status, preco, distancia_km, tempo_min, origem_texto, origem_lat, origem_lng, destino_texto, agendada_para, qtd_passageiros, passageiro_id",
      )
      .eq("id", corridaId)
      .single();
    if (corridaError || !corrida) {
      return jsonResponse({ error: "corrida não encontrada" }, 404);
    }

    // Forma de pagamento (leitura tolerante — migration 0007).
    let formaPagamento: string | null = null;
    const { data: corridaPg, error: erroPg } = await supabase
      .from("mob_corridas")
      .select("forma_pagamento")
      .eq("id", corridaId)
      .maybeSingle();
    if (!erroPg && corridaPg) formaPagamento = corridaPg.forma_pagamento ?? null;

    const { data: passageiro } = await supabase
      .from("mob_passageiros")
      .select("telefone, nome")
      .eq("id", corrida.passageiro_id)
      .maybeSingle();

    // ---------- Despacho: existente (recusa→próximo) ou novo (RPC) ----------
    let despachoId: string;
    let token: string;
    let motorista: any;
    let despachoEnviadoAt: string | null = null;

    if (body?.despacho_id) {
      const { data: despacho } = await supabase
        .from("mob_despachos")
        .select("id, corrida_id, motorista_id, token, status, enviado_at")
        .eq("id", body.despacho_id)
        .maybeSingle();
      if (!despacho || despacho.corrida_id !== corridaId) {
        return jsonResponse({ ok: false, erro: "despacho_nao_encontrado" }, 404);
      }
      if (despacho.status !== "enviado") {
        return jsonResponse({ ok: false, erro: "despacho_ja_respondido", status: despacho.status });
      }
      const { data: mot } = await supabase
        .from("mob_motoristas")
        .select("id, nome, telefone")
        .eq("id", despacho.motorista_id)
        .maybeSingle();
      if (!mot?.telefone) {
        return jsonResponse({ ok: false, erro: "motorista_sem_telefone" });
      }
      despachoId = despacho.id;
      token = despacho.token;
      motorista = mot;
      despachoEnviadoAt = despacho.enviado_at;
    } else {
      const { data: resultado, error: rpcError } = await supabase.rpc(
        "mob_despachar_corrida",
        { p_corrida_id: corridaId },
      );
      if (rpcError) {
        console.error("[mob-dispatch] RPC error:", rpcError);
        return jsonResponse({ error: rpcError.message }, 500);
      }
      if (!resultado?.ok) {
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
      despachoId = resultado.despacho_id;
      token = resultado.token;
      motorista = resultado.motorista;
    }

    // Dedupe: não enfileirar a mesma oferta duas vezes para o motorista.
    if (despachoEnviadoAt) {
      const { data: jaEnfileirada } = await supabase
        .from("mob_fila_envio")
        .select("id")
        .eq("corrida_id", corridaId)
        .eq("telefone_destino", motorista.telefone)
        .eq("tipo", "oferta_motorista")
        .gte("created_at", despachoEnviadoAt)
        .limit(1);
      if (jaEnfileirada && jaEnfileirada.length > 0) {
        return jsonResponse({
          ok: true,
          despacho_id: despachoId,
          motorista_id: motorista.id,
          fila_id: jaEnfileirada[0].id,
          deduplicado: true,
          timeout_segundos: OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS,
        });
      }
    }

    const config = await getMobConfig(supabase);
    const corpo = montarMensagemOfertaMotorista({
      clienteNome: passageiro?.nome ?? null,
      clienteTelefone: passageiro?.telefone ?? null,
      origemTexto: corrida.origem_texto,
      origemLat: corrida.origem_lat,
      origemLng: corrida.origem_lng,
      destinoTexto: corrida.destino_texto,
      qtdPassageiros: corrida.qtd_passageiros ?? 1,
      quando: formatarQuando(corrida.agendada_para),
      preco: corrida.preco,
      formaPagamento,
      distanciaKm: corrida.distancia_km,
      tempoMin: corrida.tempo_min,
      linkAceitarRecusar: linkMotorista(token),
      cidade: config.cobertura.cidade,
    });

    const filaId = await enqueueMessage(supabase, motorista.telefone, corpo, {
      tipo: "oferta_motorista",
      corrida_id: corridaId,
    });
    if (!filaId) {
      console.error("[mob-dispatch] Falha ao enfileirar oferta ao motorista", despachoId);
      return jsonResponse(
        { ok: false, erro: "falha_fila_envio", despacho_id: despachoId, motorista_id: motorista.id },
        500,
      );
    }

    // Envia já (drena a fila) e agenda a expiração: sem resposta em
    // 1 minuto, o mob-cron-dispatch expira esta oferta e chama o
    // mob-dispatch de novo para o próximo motorista (que agenda a sua
    // própria expiração). waitUntil mantém a função viva após a resposta;
    // se o runtime não suportar, o cron periódico continua como rede.
    const expiracao = (async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, (OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS + 5) * 1000)
      );
      const r = await invokeFunction("mob-cron-dispatch", {}).catch(() => null);
      console.log(
        `[mob-dispatch] Expiração agendada do despacho ${despachoId}: cron ok=${r?.ok ?? false}`,
      );
    })();
    const edgeRuntime = (globalThis as any).EdgeRuntime;
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(expiracao);

    const sender = await invokeFunction("mob-sender", {}).catch(() => null);

    return jsonResponse({
      ok: true,
      despacho_id: despachoId,
      motorista_id: motorista.id,
      fila_id: filaId,
      timeout_segundos: OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS,
      fila_envio: sender?.data ?? null,
    });
  } catch (error) {
    console.error("[mob-dispatch] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});
