// mob-cron-dispatch — tarefas periódicas da Sennx Mobilidade:
//  1. Re-despacha ofertas 'enviado' há mais de 1 minuto sem resposta:
//     marca o despacho como expirado e chama mob-dispatch para a corrida
//     (a RPC escolhe o próximo motorista disponível).
//  2. Despacha corridas 'agendada' cuja agendada_para esteja nos próximos
//     30 minutos: muda o status para 'solicitada' (a RPC
//     mob_despachar_corrida só aceita esse status) e chama mob-dispatch.
//  3. Lembretes de corridas agendadas (~60 min e ~15 min antes): enfileira
//     lembrete ao passageiro (e ao motorista, se já houver um atribuído)
//     em mob_fila_envio e marca lembrete_60_enviado / lembrete_15_enviado.
//     Lembretes já marcados nunca são reenviados.
//  4. Retenta corridas 'sem_motorista' recentes (updated_at nas últimas
//     2h) via mob-dispatch.
// Invocável manualmente (POST, sem corpo necessário); o cron do Supabase
// fica para depois (ver CONTRACT.md).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  enqueueMessage,
  formatHoraLocal,
  getOperacaoStatus,
  getSupabaseClient,
  invokeFunction,
  jsonResponse,
  exigirAutenticado,
} from "../_shared/mob.ts";

const EXPIRACAO_SEGUNDOS = 60; // prazo aprovado: 1 minuto para Aceitar/Recusar
// Despacho de agendadas: agendada_para entre 5 min no passado (folga para
// o intervalo entre execuções do cron) e 30 min no futuro.
const DESPACHO_ANTECIPACAO_MINUTOS = 30;
const DESPACHO_GRACA_PASSADO_MINUTOS = 5;
// Janelas dos lembretes (minutos antes de agendada_para).
const LEMBRETE_60_MIN = { min: 55, max: 65, flag: "lembrete_60_enviado" };
const LEMBRETE_15_MIN = { min: 10, max: 20, flag: "lembrete_15_enviado" };
// Retentativa de sem_motorista: só corridas marcadas nas últimas 2h
// (evita re-despachar indefinidamente corridas antigas abandonadas).
const SEM_MOTORISTA_JANELA_HORAS = 2;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();
  const naoAutenticado = await exigirAutenticado(req, supabase);
  if (naoAutenticado) return naoAutenticado;

  try {
    // Bloqueio por inadimplência: com a operação bloqueada, o despacho de
    // agendadas é pulado — senão a corrida viraria 'agendada' -> 'solicitada'
    // antes do dispatch e ficaria órfã em 'solicitada' (a RPC
    // mob_despachar_corrida recusa com bloqueio). As outras tarefas do ciclo
    // (expirar ofertas, lembretes, retentativas) seguem: a RPC já recusa
    // o re-despacho com bloqueio e os lembretes não criam corrida nova.
    const operacaoBloqueada =
      (await getOperacaoStatus(supabase)).status === "bloqueada";

    const expirados = await expirarDespachos(supabase);
    const agendadas = await despacharAgendadas(supabase, operacaoBloqueada);
    const lembretes60 = await enviarLembretes(supabase, LEMBRETE_60_MIN, 60);
    const lembretes15 = await enviarLembretes(supabase, LEMBRETE_15_MIN, 15);
    const semMotorista = await retentarSemMotorista(supabase);
    // Drena a fila de envio a cada ciclo (lembretes/despachos enfileirados).
    const sender = await invokeFunction("mob-sender", {}).catch(() => null);

    return jsonResponse({
      ok: true,
      operacao_bloqueada: operacaoBloqueada,
      despacho_agendadas_pulado_bloqueio: operacaoBloqueada,
      expirados: expirados.length,
      agendadas_despachadas: agendadas.length,
      lembretes_60: lembretes60.length,
      lembretes_15: lembretes15.length,
      sem_motorista_retentados: semMotorista.length,
      fila_envio: sender?.data ?? null,
      resultados: {
        expirados,
        agendadas,
        lembretes_60: lembretes60,
        lembretes_15: lembretes15,
        sem_motorista: semMotorista,
      },
    });
  } catch (error) {
    console.error("[mob-cron-dispatch] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});

/** 1. Expira ofertas 'enviado' há mais de 60s e re-despacha ao próximo. */
async function expirarDespachos(supabase: any): Promise<any[]> {
  const limite = new Date(Date.now() - EXPIRACAO_SEGUNDOS * 1000).toISOString();

  const { data: expirados, error } = await supabase
    .from("mob_despachos")
    .select("id, corrida_id, motorista_id")
    .eq("status", "enviado")
    .lt("enviado_at", limite);
  if (error) {
    console.error("[mob-cron-dispatch] Erro ao buscar despachos:", error);
    throw new Error(error.message);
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
  return resultados;
}

/**
 * 2. Despacha corridas 'agendada' com agendada_para nos próximos 30 min.
 * A RPC mob_despachar_corrida (via mob-dispatch) só aceita corridas
 * 'solicitada', então primeiro transiciona 'agendada' -> 'solicitada'
 * (update condicional — se outra execução já mudou o status, pula).
 * Com a operação bloqueada (operacaoBloqueada), o ciclo é pulado: a
 * transição para 'solicitada' antes do dispatch deixaria a corrida órfã
 * nesse status, porque a RPC recusa o despacho com bloqueio.
 */
async function despacharAgendadas(
  supabase: any,
  operacaoBloqueada: boolean,
): Promise<any[]> {
  if (operacaoBloqueada) {
    console.log(
      "[mob-cron-dispatch] Operação bloqueada: despacho de agendadas pulado neste ciclo.",
    );
    return [];
  }
  const agora = Date.now();
  const inicio = new Date(agora - DESPACHO_GRACA_PASSADO_MINUTOS * 60 * 1000).toISOString();
  const fim = new Date(agora + DESPACHO_ANTECIPACAO_MINUTOS * 60 * 1000).toISOString();

  const { data: corridas, error } = await supabase
    .from("mob_corridas")
    .select("id, agendada_para")
    .eq("status", "agendada")
    .gte("agendada_para", inicio)
    .lte("agendada_para", fim);
  if (error) {
    console.error("[mob-cron-dispatch] Erro ao buscar agendadas:", error);
    throw new Error(error.message);
  }

  const resultados: any[] = [];
  for (const corrida of corridas ?? []) {
    const { data: atualizada, error: updError } = await supabase
      .from("mob_corridas")
      .update({ status: "solicitada", updated_at: new Date().toISOString() })
      .eq("id", corrida.id)
      .eq("status", "agendada")
      .select("id");
    if (updError) {
      console.error(`[mob-cron-dispatch] Erro ao liberar agendada ${corrida.id}:`, updError);
      resultados.push({ corrida_id: corrida.id, ok: false, erro: updError.message });
      continue;
    }
    if (!atualizada || atualizada.length === 0) {
      // Outra execução já despachou esta corrida.
      continue;
    }
    const r = await invokeFunction("mob-dispatch", { corrida_id: corrida.id });
    console.log(
      `[mob-cron-dispatch] Agendada ${corrida.id} (${corrida.agendada_para}) despachada: ok=${r.ok}`,
    );
    resultados.push({ corrida_id: corrida.id, agendada_para: corrida.agendada_para, ok: r.ok, resultado: r.data ?? null });
  }
  return resultados;
}

/**
 * 3. Lembretes de corridas agendadas.
 * janela: {min, max} = minutos antes de agendada_para; flag = coluna que
 * marca o lembrete como enviado. Enfileira lembrete ao passageiro e, se a
 * corrida já tiver motorista atribuído, ao motorista. O flag só é marcado
 * DEPOIS do enqueue (se o envio falhar, a próxima execução tenta de novo),
 * e o update é condicional no flag=false para não reenviar.
 */
async function enviarLembretes(
  supabase: any,
  janela: { min: number; max: number; flag: string },
  minutosRotulo: number,
): Promise<any[]> {
  const agora = Date.now();
  const inicio = new Date(agora + janela.min * 60 * 1000).toISOString();
  const fim = new Date(agora + janela.max * 60 * 1000).toISOString();

  const { data: corridas, error } = await supabase
    .from("mob_corridas")
    .select("id, origem_texto, destino_texto, agendada_para, passageiro_id, motorista_id")
    .eq("status", "agendada")
    .eq(janela.flag, false)
    .gte("agendada_para", inicio)
    .lte("agendada_para", fim);
  if (error) {
    console.error(`[mob-cron-dispatch] Erro ao buscar lembretes (${janela.flag}):`, error);
    throw new Error(error.message);
  }

  const resultados: any[] = [];
  for (const corrida of corridas ?? []) {
    const hora = formatHoraLocal(corrida.agendada_para);
    const r: any = { corrida_id: corrida.id, agendada_para: corrida.agendada_para };

    // Passageiro.
    let passageiroTelefone: string | null = null;
    if (corrida.passageiro_id) {
      const { data: pass } = await supabase
        .from("mob_passageiros")
        .select("telefone, nome")
        .eq("id", corrida.passageiro_id)
        .maybeSingle();
      passageiroTelefone = pass?.telefone ?? null;
    }
    if (passageiroTelefone) {
      const corpo =
        `Olá! Lembrete da Sennx Mobilidade 🚗\n\n` +
        `Sua corrida de ${corrida.origem_texto} para ${corrida.destino_texto} está agendada para hoje às ${hora} (em cerca de ${minutosRotulo} minutos).\n` +
        `O motorista será avisado. Qualquer mudança, fale com a central.`;
      const id = await enqueueMessage(supabase, passageiroTelefone, corpo, {
        tipo: "lembrete",
        corrida_id: corrida.id,
      });
      r.passageiro = id ? "enfileirado" : "falha_enqueue";
    } else {
      r.passageiro = "sem_telefone";
    }

    // Motorista (só se já houver um atribuído — o despacho de agendadas
    // acontece 30 min antes, então no lembrete de 60 min pode não haver).
    if (corrida.motorista_id) {
      const { data: mot } = await supabase
        .from("mob_motoristas")
        .select("telefone, nome")
        .eq("id", corrida.motorista_id)
        .maybeSingle();
      if (mot?.telefone) {
        const corpo =
          `Lembrete 🚗 Corrida agendada para às ${hora} (em cerca de ${minutosRotulo} minutos):\n` +
          `📍 ${corrida.origem_texto} → 🎯 ${corrida.destino_texto}`;
        const id = await enqueueMessage(supabase, mot.telefone, corpo, {
          tipo: "lembrete",
          corrida_id: corrida.id,
        });
        r.motorista = id ? "enfileirado" : "falha_enqueue";
      } else {
        r.motorista = "sem_telefone";
      }
    } else {
      r.motorista = "sem_motorista_atribuido";
    }

    // Marca o flag (condicional: só se ainda estiver false).
    const { error: updError } = await supabase
      .from("mob_corridas")
      .update({ [janela.flag]: true, updated_at: new Date().toISOString() })
      .eq("id", corrida.id)
      .eq(janela.flag, false);
    if (updError) {
      console.error(`[mob-cron-dispatch] Erro ao marcar ${janela.flag} da corrida ${corrida.id}:`, updError);
      r.flag = "falha_marcar";
    } else {
      r.flag = "marcado";
    }
    resultados.push(r);
  }
  return resultados;
}

/** 4. Retenta corridas 'sem_motorista' recentes via mob-dispatch. */
async function retentarSemMotorista(supabase: any): Promise<any[]> {
  const limite = new Date(
    Date.now() - SEM_MOTORISTA_JANELA_HORAS * 60 * 60 * 1000,
  ).toISOString();

  const { data: corridas, error } = await supabase
    .from("mob_corridas")
    .select("id")
    .eq("status", "sem_motorista")
    .gte("updated_at", limite);
  if (error) {
    console.error("[mob-cron-dispatch] Erro ao buscar sem_motorista:", error);
    throw new Error(error.message);
  }

  const resultados: any[] = [];
  for (const corrida of corridas ?? []) {
    const r = await invokeFunction("mob-dispatch", { corrida_id: corrida.id });
    console.log(
      `[mob-cron-dispatch] Retentativa sem_motorista ${corrida.id}: ok=${r.ok}`,
    );
    resultados.push({ corrida_id: corrida.id, ok: r.ok, resultado: r.data ?? null });
  }
  return resultados;
}
