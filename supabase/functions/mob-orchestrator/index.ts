// mob-orchestrator — Eva, atendente de IA da Sennx Mobilidade (Gemini).
// Contexto corrigido 2026-12-14: escopo só corridas, sem saudação repetida,
// histórico recente (20 últimas) e preço só via ferramenta.
// FLUXO OBRIGATÓRIO (definido pelo dono, 2026-12-14) — estado.fluxo_etapa:
// 1 cliente chama no WhatsApp, Eva cumprimenta e inicia o atendimento;
// 2 coleta origem, destino, passageiros e horário;
// 3 sistema calcula a tarifa (calcular_corrida);
// 4 cliente aceita? confirmação da corrida E forma de pagamento
//   (TRAVA NO CÓDIGO: confirmar/agendar recusam sem aceite explícito do
//   passageiro e sem Pix/dinheiro informado — nada despacha antes);
// 5 distribuição para motorista disponível (mob-dispatch / cron);
// 6 retorno ao cliente com a confirmação do motorista e da viagem
//   (mob-driver-action, no aceite do motorista).
// ela atende corridas — coleta origem e destino, quantidade de passageiros
// e se é para agora ou agendada, calcula preço, verifica disponibilidade
// real e despacha ao motorista. Também responde status de corrida e cancela
// a pedido.
//
// Estado da conversa em mob_conversas.estado:
// { etapa: saudacao|coleta|aceite_pagamento|distribuicao|retorno_cliente
//     (legado: confirmacao|concluida), fluxo_etapa: 1..6,
//   origem?: {texto,lat,lng,bairro}, destino?: {...},
//   distancia_km?, tempo_min?, preco?, preco_noturno_aplicado?,
//   tarifa_fixa?, qtd_passageiros?, agendada_para?, corrida_id?,
//   forma_pagamento?: 'pix' | 'dinheiro' (OBRIGATÓRIA na etapa 4),
//   aceite_explicito?: boolean, aceite_em?, pagamento_em? }
//
// Regras duras (não dependem do prompt — estão no código):
// - confirmar_corrida / agendar_corrida NUNCA criam corrida sem
//   disponibilidade real: antes de inserir, chamam a RPC
//   mob_verificar_disponibilidade. Sem motorista livre, não criam nada e
//   devolvem erro "sem_motorista" para a Eva oferecer agendamento.
// - Corrida agendada (status 'agendada') NÃO dispara mob-dispatch na hora:
//   o mob-cron-dispatch despacha perto do horário.
// - Taxa noturna (taxa_noturna_pct, 22:00–05:59 no fuso da central) é
//   aplicada sobre o preço calculado por km/min — NÃO sobre o preço fixo
//   por bairro (valor fechado do trajeto). A taxa de espera (taxa_espera)
//   fica só configurada e NÃO entra no orçamento.
//
// Linguagem: quem opera a central é a EMPRESA CLIENTE (operador da
// central). Nunca cite o nome do dono da Sennx nem "o Robson": use
// "a central" / "um atendente da central" / "o operador".
//
// NUNCA envia direto: as respostas vão para mob_fila_envio (mob-sender envia).
// Invocado pelo mob-webhook com {conversa_id, telefone, texto}.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  aplicarTaxaNoturna,
  buscarTarifaBairro,
  calcularPreco,
  corsHeaders,
  enqueueButtons,
  enqueueMessage,
  enviarLinkAcompanhamento,
  formatBRL,
  getMobConfig,
  getOperacaoStatus,
  getSupabaseClient,
  invokeFunction,
  isHorarioNoturno,
  jsonResponse,
  exigirAutenticado,
} from "../_shared/mob.ts";

declare const EdgeRuntime: {
  waitUntil(promise: Promise<any>): void;
};

// Mesmo padrão da Maria: Gemini pelo endpoint compatível com OpenAI.
const GEMINI_AI_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const GEMINI_MODEL = "gemini-3.5-flash-lite";

const calcularCorridaTool = {
  type: "function",
  function: {
    name: "calcular_corrida",
    description:
      "Calcular distância, tempo e preço de uma corrida a partir da origem e do destino. Use quando tiver os dois endereços (digitados ou localização enviada). Origem/destino podem ser endereço em texto ou 'LOCALIZACAO:lat,lng' quando o passageiro enviou a localização pelo WhatsApp. Passe agendada_para quando a corrida for agendada, para o preço já incluir a taxa noturna do horário.",
    parameters: {
      type: "object",
      properties: {
        origem: {
          type: "string",
          description: "Endereço de origem na cidade atendida (ex: 'Rua X, 123, Centro') ou 'LOCALIZACAO:lat,lng'",
        },
        destino: {
          type: "string",
          description: "Endereço de destino na cidade atendida (ex: 'Praia Central, Centro') ou 'LOCALIZACAO:lat,lng'",
        },
        qtd_passageiros: {
          type: "integer",
          description: "Quantidade de passageiros, se já informada (padrão 1)",
        },
        agendada_para: {
          type: "string",
          description: "Data/hora da corrida agendada em ISO 8601 (ex: '2026-12-11T14:30:00-03:00'). Omita para corrida imediata.",
        },
      },
      required: ["origem", "destino"],
    },
  },
};


const salvarNomeClienteTool = {
  type: "function",
  function: {
    name: "salvar_nome_cliente",
    description: "Salvar na ficha do cliente o nome que ele informou (cadastro automático). Use assim que o cliente disser o nome, se a ficha ainda não tiver nome.",
    parameters: { type: "object", properties: { nome: { type: "string", description: "Nome informado pelo cliente" } }, required: ["nome"] },
  },
};

const verificarDisponibilidadeTool = {
  type: "function",
  function: {
    name: "verificar_disponibilidade",
    description:
      "Verificar se há motorista livre. Use antes de confirmar uma corrida quando o passageiro perguntar se há carro disponível, ou para checar um horário de agendamento. Sem argumento = disponibilidade agora; com agendada_para = disponibilidade naquele horário.",
    parameters: {
      type: "object",
      properties: {
        agendada_para: {
          type: "string",
          description: "Data/hora a verificar em ISO 8601. Omita para verificar a disponibilidade imediata.",
        },
      },
      required: [],
    },
  },
};

const confirmarCorridaTool = {
  type: "function",
  function: {
    name: "confirmar_corrida",
    description:
      "Confirmar a corrida que já teve preço apresentado ao passageiro. Use SÓ quando o passageiro confirmar explicitamente (sim, confirmo, pode chamar, ok, beleza) DEPOIS de ter recebido origem, destino e preço E de ter informado a forma de pagamento (Pix ou dinheiro — pergunte antes de confirmar). O sistema verifica a disponibilidade real antes de criar: se não houver motorista livre, a corrida NÃO é criada e a tool avisa — nesse caso ofereça agendar para outro horário. Passe qtd_passageiros e agendada_para se souber (agendada_para só quando a corrida for para outra data/hora). Passe forma_pagamento com o valor informado pelo passageiro ('pix' ou 'dinheiro') — é OBRIGATÓRIO: sem pagamento informado e sem aceite explícito a tool recusa e nada é despachado.",
    parameters: {
      type: "object",
      properties: {
        qtd_passageiros: {
          type: "integer",
          description: "Quantidade de passageiros (padrão 1)",
        },
        agendada_para: {
          type: "string",
          description: "Data/hora da corrida em ISO 8601 quando for agendada. Omita para corrida imediata (para agora).",
        },
        forma_pagamento: {
          type: "string",
          enum: ["pix", "dinheiro"],
          description: "Forma de pagamento informada pelo passageiro: 'pix' ou 'dinheiro' (obrigatória para confirmar).",
        },
      },
      required: [],
    },
  },
};

const agendarCorridaTool = {
  type: "function",
  function: {
    name: "agendar_corrida",
    description:
      "Agendar uma corrida para outra data/hora (não é para agora). Use quando o passageiro confirmar uma corrida agendada, DEPOIS de ter recebido origem, destino e preço E de ter informado a forma de pagamento (Pix ou dinheiro — pergunte antes de confirmar). O sistema verifica a disponibilidade naquele horário antes de criar: se não houver motorista livre, a corrida NÃO é criada — ofereça outro horário. A corrida agendada NÃO chama o motorista na hora; o despacho acontece perto do horário. Passe forma_pagamento com o valor informado pelo passageiro ('pix' ou 'dinheiro') — é OBRIGATÓRIO: sem pagamento informado e sem aceite explícito a tool recusa e nada é despachado.",
    parameters: {
      type: "object",
      properties: {
        agendada_para: {
          type: "string",
          description: "Data/hora da corrida agendada em ISO 8601 (ex: '2026-12-11T14:30:00-03:00'). Obrigatório.",
        },
        qtd_passageiros: {
          type: "integer",
          description: "Quantidade de passageiros (padrão 1)",
        },
        forma_pagamento: {
          type: "string",
          enum: ["pix", "dinheiro"],
          description: "Forma de pagamento informada pelo passageiro: 'pix' ou 'dinheiro' (obrigatória para confirmar).",
        },
      },
      required: ["agendada_para"],
    },
  },
};

const cancelarCorridaTool = {
  type: "function",
  function: {
    name: "cancelar_corrida",
    description:
      "Cancelar a corrida ativa do passageiro. Use quando ele pedir para cancelar, desistir ou desmarcar.",
    parameters: {
      type: "object",
      properties: {
        motivo: { type: "string", description: "Motivo do cancelamento, se informado" },
      },
    },
  },
};

const consultarStatusTool = {
  type: "function",
  function: {
    name: "consultar_status",
    description:
      "Consultar o status da corrida ativa do passageiro (ex: se o motorista já aceitou, se está a caminho, se já chegou). Use quando ele perguntar onde está o motorista, se já foi aceita ou quanto tempo falta.",
    parameters: { type: "object", properties: {} },
  },
};

// Status de corrida considerados "ativos" para status e cancelamento.
const STATUS_ATIVOS = [
  "solicitada",
  "agendada",
  "aguardando_confirmacao",
  "despachada",
  "aceita",
  "a_caminho",
  "em_andamento",
];

function buildSystemPrompt(tarifa: any, estado: any, nome: string | null, jaSaudouHistorico = false, ficha: any = null, cobertura: any = null): string {
  // Cidade/bairros vêm de Configurações → Cobertura (cadastro por CEP):
  // a mesma Eva atende Marataízes/ES hoje ou outra cidade amanhã.
  const cidadeAtendida = cobertura?.cidade ?? "Marataízes/ES";
  const bairrosAtendidos: string[] = Array.isArray(cobertura?.bairros)
    ? cobertura.bairros.filter(Boolean)
    : [];
  const linhaBairros = bairrosAtendidos.length
    ? `\n- Bairros atendidos em ${cidadeAtendida} (reconheça estes nomes; preço por bairro só via ferramenta): ${bairrosAtendidos.slice(0, 160).join(", ")}${bairrosAtendidos.length > 160 ? ` e outros ${bairrosAtendidos.length - 160}` : ""}. Se o passageiro citar bairro fora da lista, não recuse de cara: peça o endereço completo e deixe a ferramenta calcular.`
    : "";
  const taxaNoturnaLinha = Number(tarifa.taxa_noturna_pct ?? 0) > 0
    ? `- Taxa noturna: entre 22:00 e 05:59 pode haver acréscimo de ${Number(tarifa.taxa_noturna_pct)}% no preço calculado. Quem aplica e informa é a tool calcular_corrida (taxa_noturna: true); só avise se ela informar.`
    : "";
  const jaSaudou = jaSaudouHistorico || (estado?.etapa && estado.etapa !== "saudacao");
  return `Você é a Eva, atendente da central de corridas Sennx Mobilidade em ${cidadeAtendida}, atendendo pelo WhatsApp.${linhaBairros}

ESCOPO ÚNICO: corridas. Status e cancelamento da corrida também são com você.

FLUXO OBRIGATÓRIO, nesta ordem, sem pular etapa:
1. Cliente chama no WhatsApp: você cumprimenta e inicia o atendimento.
2. Coleta dos dados: origem, destino, passageiros e horário (agora ou agendada).
3. Consulta do valor: o sistema calcula a tarifa (calcular_corrida) e você apresenta o preço exato.
4. Cliente aceita? Você confirma a corrida E a forma de pagamento (Pix ou dinheiro) — a forma é só escolhida agora, o PAGAMENTO É NO FINAL da corrida (nunca peça pagamento antes; avise isso). Sem aceite explícito e sem pagamento informado, NADA é despachado. As opções Pix/Dinheiro e Sim/Não vão como botões selecionáveis automáticos do sistema; não liste opções numeradas.
5. Distribuição para motorista: só depois da etapa 4 o sistema encaminha para um motorista disponível.
6. Retorno ao cliente: quando o motorista aceita, o cliente recebe a confirmação do motorista e da viagem. Nunca prometa motorista antes disso; diga que está chamando um motorista disponível e que ele recebe a confirmação aqui.
FORA DO ESCOPO: não fale de outros negócios, lojas, produtos, planos, sistemas ou vendas de qualquer tipo. Se o passageiro pedir outra coisa, responda curto que aqui é só a central de corridas e volte a perguntar o próximo dado da corrida. Nunca cite nome de dono/operador: fale "a central" ou "um atendente da central".

CONTEXTO (regra mais importante):
- Leia o histórico e o Estado atual abaixo antes de responder. Nunca pergunte de novo o que o passageiro já informou (origem, destino, passageiros, horário, pagamento).
- ${jaSaudou ? "A conversa JÁ começou: NÃO cumprimente de novo, não se apresente de novo, continue de onde parou." : "Se for a primeira mensagem, cumprimente uma única vez, apresente-se como Eva da central e já pergunte a origem (pode enviar a localização pelo WhatsApp). Depois nunca repita a saudação."}
- Uma pergunta por vez, sempre a próxima que falta, nesta ordem: origem → destino → passageiros (se não disser, considere 1 sem insistir) → agora ou agendada (data/hora) → preço → Pix ou dinheiro → confirmação.
- Se o passageiro mandar origem e destino juntos, aproveite os dois e pule direto para o cálculo.
- Se ele corrigir algum dado, use o dado novo e recalcule se já tinha preço.
- Termine toda mensagem com a próxima pergunta ou o próximo passo. Nunca deixe a conversa no vácuo.

PREÇO E CONFIRMAÇÃO:
- Preço, distância, tempo, disponibilidade e motorista SÓ vêm das ferramentas. Nunca calcule de cabeça, nunca estime, nunca invente endereço, bairro, preço, desconto ou horário de chegada.
- Com origem e destino, chame calcular_corrida (com agendada_para se for agendada) e apresente origem, destino, distância/tempo se a tool der, e o preço exato dela. Se tarifa_fixa: true, diga que é o valor fechado do trajeto.
- Depois do preço (etapa 3), APRESENTE o preço ao cliente antes de qualquer pergunta de pagamento. Só então faça a etapa 4: pergunte Pix ou dinheiro e, com o pagamento informado, pergunte se aceita/confirma a corrida nesse valor.
- Só chame confirmar_corrida/agendar_corrida com os DOIS: aceite explícito (sim, confirmo, pode chamar) DEPOIS de ver o preço E forma de pagamento informada. O código recusa sem um dos dois; se recusar, pergunte o que falta, sem insistir além de uma vez.
- Se a tool disser sem motorista, avise curto e ofereça agendar outro horário. Nunca prometa motorista.
- Se calcular_corrida falhar, peça endereço mais completo (rua, número, bairro ou ponto de referência) sem inventar nada.
${taxaNoturnaLinha}

ESTILO WHATSAPP:
- pt-BR, cordial e direto, no máximo 2 frases curtas por mensagem, no máximo 1 emoji (e nem sempre).
- Sem texto longo, sem repetir o resumo inteiro a cada mensagem, sem repetir saudação.
- "LOCALIZACAO:lat,lng" é a localização enviada pelo passageiro: use como origem se ainda não tiver, senão como destino.
- Status: chame consultar_status. Cancelar: chame cancelar_corrida. Pediu humano: diga que um atendente da central assume.
- Corrida concluída/cancelada e novo pedido: comece um pedido novo, sem misturar dados da corrida anterior.

FICHA DO CLIENTE (salva automaticamente; campos exatos):
- Nome do cliente: ${nome ?? "não informado — na primeira mensagem pergunte o nome e salve com salvar_nome_cliente; não repita o cadastro depois"}.
- Número: telefone do WhatsApp (automático, nunca pergunte).
- Partindo de onde: ${ficha?.origemFrequente ?? "ainda não registrado"}${ficha?.origemFrequente ? " — se ele não disser a origem, pergunte se parte de lá de novo" : ""}.
- Destino: ${ficha?.destinoFrequente ?? "ainda não registrado"}.
- Forma de pagamento: ${ficha?.formaPagamento ?? "ainda não registrada"}${ficha?.formaPagamento ? " (a que ele costuma usar; confirme na etapa 4 sem presumir)" : ""}.
- Corridas anteriores: ${ficha?.totalCorridas ?? 0}${ficha?.totalCorridas > 0 ? " (cliente recorrente: cumprimente pelo nome, sem pedir cadastro de novo)" : ""}.
Estado atual da conversa (JSON): ${JSON.stringify(estado ?? {})}`;
}

function parseLocalizacao(valor: string): { lat: number; lng: number } | string {
  const m = /^LOCALIZACAO:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(valor.trim());
  if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
  return valor;
}

/** Normaliza a quantidade de passageiros (inteiro >= 1, padrão 1). */
function normalizarQtdPassageiros(valor: any): number {
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/**
 * Normaliza a forma de pagamento informada pelo passageiro.
 * Retorna 'pix' | 'dinheiro' ou null quando não informado/inválido
 * (null = segue o padrão Pix na conclusão, como hoje).
 */
function normalizarFormaPagamento(valor: any): "pix" | "dinheiro" | null {
  const v = String(valor ?? "").trim().toLowerCase();
  if (v === "pix") return "pix";
  if (v === "dinheiro") return "dinheiro";
  return null;
}

/**
 * Etapa 4 (trava no código): detecta aceite explícito e forma de
 * pagamento na mensagem do passageiro. Sem os dois, confirmar/agendar
 * recusam — nenhum despacho acontece antes do aceite + pagamento.
 */
function normalizarTexto(v: any): string {
  return String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function detectarFormaPagamento(texto: any): "pix" | "dinheiro" | null {
  const t = normalizarTexto(texto);
  if (/\bpix\b/.test(t)) return "pix";
  if (/\bdinheiro\b|\bespecie\b/.test(t)) return "dinheiro";
  return null;
}
function detectarAceiteExplicito(texto: any): boolean {
  const t = normalizarTexto(texto).trim();
  if (!t) return false;
  // Negação/cancelamento nunca é aceite.
  if (/\b(nao|cancela|cancelar|desisto|espera|aguarda)\b/.test(t)) return false;
  return /^(sim|ok|beleza|fechado|aceito|confirmo|confirmado|pode|chama|manda|bora|quero|isso|certo|positivo)\b/.test(t)
    || /\b(pode chamar|pode confirmar|confirmo|aceito|fechado|quero sim|chama o motorista|manda ver)\b/.test(t);
}

/** Valida/normaliza agendada_para (ISO). Retorna null se ausente; erro se inválida ou no passado. */
function parseAgendadaPara(valor: any): { iso: string | null; erro?: string } {
  if (valor === null || valor === undefined || valor === "") return { iso: null };
  const d = new Date(String(valor));
  if (Number.isNaN(d.getTime())) {
    return { iso: null, erro: "Não entendi a data/hora informada. Peça a data e a hora (ex: amanhã às 14h30)." };
  }
  if (d.getTime() <= Date.now()) {
    return { iso: null, erro: "A data/hora informada já passou. Peça uma data e hora futuras." };
  }
  return { iso: d.toISOString() };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();
  const naoAutenticado = await exigirAutenticado(req, supabase);
  if (naoAutenticado) return naoAutenticado;
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
  const tInicio = Date.now();
  let conversaId: string | undefined;
  let telefone: string | undefined;

  try {
    const body = await req.json();
    conversaId = body?.conversa_id;
    telefone = body?.telefone;
    if (!conversaId || !telefone) {
      return jsonResponse({ error: "conversa_id e telefone são obrigatórios" }, 400);
    }

    // 1. Conversa + estado + passageiro.
    const { data: conversa, error: convError } = await supabase
      .from("mob_conversas")
      .select("id, estado, passageiro_id")
      .eq("id", conversaId)
      .single();
    if (convError || !conversa) {
      return jsonResponse({ error: "conversa não encontrada" }, 404);
    }
    let estado: any = conversa.estado ?? {};
    if (!estado.etapa) estado.etapa = "saudacao";

    // LATÊNCIA (2026-12-15): tudo que não depende um do outro vai em
    // paralelo — antes eram 5 consultas sequenciais antes do Gemini
    // (passageiro, ficha 50 corridas, config, operação, histórico 20).
    // Agora: 1 rodada paralela, ficha com 20 corridas e histórico com
    // 12 mensagens truncadas (o estado já carrega os dados da corrida).
    const passageiroId = conversa.passageiro_id ?? null;
    const [passRes, corridasRes, config, operacaoStatus, historicoRes] =
      await Promise.all([
        passageiroId
          ? supabase.from("mob_passageiros").select("id, nome, telefone")
            .eq("id", passageiroId).maybeSingle()
          : Promise.resolve({ data: null }),
        passageiroId
          ? supabase.from("mob_corridas")
            .select("origem_texto, destino_texto, forma_pagamento, status, created_at")
            .eq("passageiro_id", passageiroId)
            .order("created_at", { ascending: false }).limit(20)
          : Promise.resolve({ data: [] }),
        getMobConfig(supabase),
        getOperacaoStatus(supabase),
        supabase.from("mob_mensagens").select("direcao, corpo")
          .eq("conversa_id", conversaId)
          .order("created_at", { ascending: false }).limit(12),
      ]);
    const passageiro: any = passRes?.data ?? null;
    const tarifa = config.tarifa;
    // Bloqueio por inadimplência: defesa em confirmar/agendar (ver abaixo).
    const operacaoBloqueada = operacaoStatus.status === "bloqueada";
    const historico = historicoRes?.data;
    const tBanco = Date.now();

    // Ficha do cliente: histórico + origem frequente (cadastro automático).
    let ficha: any = { totalCorridas: 0, origemFrequente: null };
    if (passageiro?.id) {
      const lista = corridasRes?.data ?? [];
      const maisFrequente = (campo: string) => {
        const contagem = new Map<string, number>();
        for (const c of lista) {
          const v = c[campo];
          if (v && !String(v).startsWith("LOCALIZACAO")) contagem.set(v, (contagem.get(v) ?? 0) + 1);
        }
        return [...contagem.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      };
      ficha = {
        totalCorridas: lista.length,
        origemFrequente: maisFrequente("origem_texto"),
        destinoFrequente: maisFrequente("destino_texto"),
        formaPagamento: maisFrequente("forma_pagamento"),
        ultimaCorrida: lista[0]?.created_at ?? null,
      };
    }

    // 2. Histórico recente (já lido em paralelo acima; mensagem atual
    // gravada pelo webhook). Trunca mensagens longas: contexto menor =
    // Gemini responde mais rápido, sem perder o fio (estado guarda dados).
    const messages: any[] = [...(historico ?? [])].reverse().map((m: any) => ({
      role: m.direcao === "entrada" ? "user" : "assistant",
      content: String(m.corpo ?? "").slice(0, 400),
    }));

    // Fluxo 1→2: conversa já saudada e sem tarifa = coleta (etapa 2).
    const ultimaMensagem = [...messages].reverse().find((m: any) => m.role === "user")?.content ?? "";
    const jaSaudou = messages.some((m: any) => m.role === "assistant");
    if (!estado.corrida_id && !estado.preco) {
      estado.fluxo_etapa = jaSaudou ? 2 : 1;
      estado.etapa = jaSaudou ? "coleta" : "saudacao";
    }
    // Etapa 4: captura determinística de pagamento/aceite da mensagem
    // atual (só vale com tarifa já calculada — etapa 3 concluída).
    if (estado.preco && !estado.corrida_id) {
      const fp = detectarFormaPagamento(ultimaMensagem);
      if (fp) { estado.forma_pagamento = fp; estado.pagamento_em = new Date().toISOString(); }
      if (/\b(nao|cancela|cancelar|desisto|espera|aguarda)\b/.test(normalizarTexto(ultimaMensagem))) {
        estado.aceite_explicito = false; estado.aceite_em = null;
      }
      if (detectarAceiteExplicito(ultimaMensagem)) {
        estado.aceite_explicito = true;
        estado.aceite_em = new Date().toISOString();
      }
      estado.fluxo_etapa = 4;
      estado.etapa = "aceite_pagamento";
    }

    const fallbackReply =
      "Oi! Sou da Sennx Mobilidade 🚗 Tive um probleminha agora — pode me mandar de novo de onde você quer sair e para onde vai?";

    if (!geminiApiKey) {
      console.error("[mob-orchestrator] GEMINI_API_KEY não configurada");
      await enqueueMessage(supabase, telefone, fallbackReply, {});
      await saveOutgoing(supabase, conversaId, fallbackReply);
      return jsonResponse({ ok: false, erro: "gemini_nao_configurado" }, 500);
    }

    const tools = [
      salvarNomeClienteTool,
      calcularCorridaTool,
      verificarDisponibilidadeTool,
      confirmarCorridaTool,
      agendarCorridaTool,
      cancelarCorridaTool,
      consultarStatusTool,
    ];

    // 3. Primeira chamada ao Gemini.
    let aiMessage = await callGemini(geminiApiKey, buildSystemPrompt(tarifa, estado, passageiro?.nome, messages.some((m: any) => m.role === "assistant"), ficha, config.cobertura), messages, tools);
    let replyText = aiMessage?.content ?? "";

    // 4. Executa tool calls (no máximo 2 rodadas).
    for (let round = 0; round < 2; round++) {
      const toolCalls = aiMessage?.tool_calls ?? [];
      if (toolCalls.length === 0) break;

      messages.push(aiMessage);
      for (const toolCall of toolCalls) {
        const name = toolCall.function?.name;
        let args: any = {};
        try {
          args = JSON.parse(toolCall.function?.arguments ?? "{}");
        } catch {
          args = {};
        }
        console.log(`[mob-orchestrator] Tool call: ${name}`, args);
        const result = await executeTool(
          supabase,
          name,
          args,
          { conversaId, telefone, passageiro, estado, tarifa, operacaoBloqueada, ultimaMensagem },
        );
        // Atualiza o estado em memória (executeTool pode tê-lo alterado).
        estado = result.estado ?? estado;
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(result.data),
        });
      }
      aiMessage = await callGemini(geminiApiKey, buildSystemPrompt(tarifa, estado, passageiro?.nome, messages.some((m: any) => m.role === "assistant"), ficha, config.cobertura), messages, tools);
      replyText = aiMessage?.content ?? replyText;
    }

    replyText = (replyText || "").trim();
    if (!replyText) {
      replyText = "Desculpe, não entendi. Pode me dizer de onde você quer sair e para onde vai? 🙂";
    }

    // 5. Persiste estado, grava a resposta e enfileira o envio — em
    // paralelo (antes 3 escritas sequenciais atrasavam o mob-sender).
    // Botões selecionáveis etapa 4 (fallback texto no mob-sender).
    const botoes = estado.preco && !estado.corrida_id
      ? (!estado.forma_pagamento
          ? [{id:"pag_pix",texto:"💳 Pix"},{id:"pag_dinheiro",texto:"💵 Dinheiro"}]
          : (!estado.aceite_explicito
              ? [{id:"confirmar_sim",texto:"✅ Sim, confirmar"},{id:"confirmar_nao",texto:"❌ Não"}]
              : null))
      : null;
    await Promise.all([
      supabase.from("mob_conversas")
        .update({ estado, updated_at: new Date().toISOString() })
        .eq("id", conversaId),
      saveOutgoing(supabase, conversaId, replyText),
      botoes
        ? enqueueButtons(supabase, telefone, replyText, botoes, {corrida_id: estado.corrida_id ?? null})
        : enqueueMessage(supabase, telefone, replyText, { corrida_id: estado.corrida_id ?? null }),
    ]);
    const latenciaMs = Date.now() - tInicio;
    console.log(`[mob-orchestrator] latencia total=${latenciaMs}ms banco=${tBanco - tInicio}ms gemini_e_tools=${Date.now() - tBanco}ms`);

    return jsonResponse({ ok: true, etapa: estado.etapa, reply: replyText, latencia_ms: latenciaMs });
  } catch (error) {
    console.error("[mob-orchestrator] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    // NUNCA deixar o cliente no vácuo: se a IA falhar (ex.: limite do
    // Gemini), enfileira resposta curta pedindo para repetir. Sem isto,
    // qualquer erro do Gemini = Eva muda (diagnóstico 2026-12-15).
    if (conversaId && telefone) {
      const fallbackReply =
        "Oi! Sou a Eva da Sennx Mobilidade 🚗 Tive um probleminha agora — pode me mandar de novo de onde você quer sair e para onde vai?";
      try {
        await enqueueMessage(supabase, telefone, fallbackReply, {});
        await saveOutgoing(supabase, conversaId, fallbackReply);
      } catch (e) {
        console.error("[mob-orchestrator] Fallback também falhou:", e);
      }
    }
    return jsonResponse({ error: message }, 500);
  }
});

async function callGemini(
  apiKey: string,
  systemPrompt: string,
  messages: any[],
  tools: any[],
  tentativa = 0,
): Promise<any> {
  const tGemini = Date.now();
  const res = await fetch(GEMINI_AI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    // Timeout duro: sem isto uma chamada travada deixava a Eva muda por
    // dezenas de segundos; com abort, cai no fallback curto rápido.
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      model: GEMINI_MODEL,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      temperature: 0.3,
      // Resposta WhatsApp tem no máximo 2 frases: 220 tokens bastam e
      // cortam geração longa desnecessária.
      max_tokens: 220,
      tools,
      tool_choice: "auto",
    }),
  });
  console.log(`[mob-orchestrator] Gemini ${res.status} em ${Date.now() - tGemini}ms (tentativa ${tentativa})`);
  if (!res.ok) {
    const text = await res.text();
    console.error("[mob-orchestrator] Gemini error:", res.status, text.substring(0, 500));
    // Uma retentativa rápida em limite/instabilidade (429/5xx) — antes
    // dormia 3s, o que sozinho explicava boa parte da demora percebida.
    if ((res.status === 429 || res.status >= 500) && tentativa < 1) {
      await new Promise((r) => setTimeout(r, 700));
      return callGemini(apiKey, systemPrompt, messages, tools, tentativa + 1);
    }
    throw new Error(`Gemini error: ${res.status}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message ?? null;
}

async function saveOutgoing(supabase: any, conversaId: string, corpo: string) {
  await supabase.from("mob_mensagens").insert({
    conversa_id: conversaId,
    direcao: "saida",
    corpo,
  });
}

interface ToolCtx {
  conversaId: string;
  telefone: string;
  passageiro: any;
  estado: any;
  tarifa: any;
  /** Operação bloqueada por inadimplência (mob_config 'operacao_status'). */
  operacaoBloqueada: boolean;
  /** Última mensagem do passageiro (trava de aceite da etapa 4). */
  ultimaMensagem?: string;
}

// Status de corrida em andamento para a exceção do bloqueio por
// inadimplência (mesmo conjunto usado pelo mob-webhook): quem já tem
// corrida em andamento continua sendo atendido com a operação bloqueada;
// só a criação de NOVA corrida é recusada.
const STATUS_EM_ANDAMENTO = ["aceita", "a_caminho", "cheguei", "em_andamento"];

/** Tem corrida em andamento? Checa a corrida do estado e as do passageiro. */
async function temCorridaEmAndamento(
  supabase: any,
  ctx: ToolCtx,
  estado: any,
): Promise<boolean> {
  if (estado.corrida_id) {
    const { data } = await supabase
      .from("mob_corridas")
      .select("status")
      .eq("id", estado.corrida_id)
      .maybeSingle();
    if (data && STATUS_EM_ANDAMENTO.includes(data.status)) return true;
  }
  if (ctx.passageiro?.id) {
    const { data } = await supabase
      .from("mob_corridas")
      .select("id")
      .eq("passageiro_id", ctx.passageiro.id)
      .in("status", STATUS_EM_ANDAMENTO)
      .limit(1)
      .maybeSingle();
    if (data) return true;
  }
  return false;
}

/** Recusa de criação de corrida com a operação bloqueada (defesa no orchestrator). */
function recusarOperacaoBloqueada(estado: any) {
  return {
    estado,
    data: {
      ok: false,
      erro: "operacao_bloqueada",
      detalhe:
        "A central está temporariamente indisponível para novas corridas. Por favor, fale com o suporte da Sennx Evolutia.",
    },
  };
}

/**
 * Chama a RPC mob_verificar_disponibilidade (contrato da migration 0004):
 * sem argumento = disponibilidade imediata; com agendada_para = naquele horário.
 * Retorna {ok, disponiveis, motoristas} ou {ok:false, erro}.
 */
async function verificarDisponibilidade(
  supabase: any,
  agendadaPara: string | null,
): Promise<{ ok: boolean; disponiveis?: number; motoristas?: any[]; erro?: string }> {
  const { data, error } = await supabase.rpc("mob_verificar_disponibilidade", {
    p_agendada_para: agendadaPara,
  });
  if (error) {
    console.error("[mob-orchestrator] RPC mob_verificar_disponibilidade falhou:", error);
    return { ok: false, erro: error.message };
  }
  return {
    ok: true,
    disponiveis: Number(data?.disponiveis ?? 0),
    motoristas: data?.motoristas ?? [],
  };
}

/** Garante o passageiro (usa o da conversa ou cria pelo telefone). */
async function garantirPassageiro(
  supabase: any,
  ctx: ToolCtx,
): Promise<{ id: string | null; erro?: string }> {
  if (ctx.passageiro?.id) return { id: ctx.passageiro.id };
  const { data, error } = await supabase
    .from("mob_passageiros")
    .insert({ telefone: ctx.telefone })
    .select("id")
    .single();
  if (error) return { id: null, erro: error.message };
  return { id: data.id };
}

/**
 * Cria a corrida APÓS a checagem de disponibilidade (REGRA DURA).
 * - Imediata (agendadaPara null): status 'solicitada' + dispara mob-dispatch.
 * - Agendada: status 'agendada' + agendada_para; NÃO dispara mob-dispatch
 *   (o mob-cron-dispatch despacha perto do horário).
 * Aplica a taxa noturna defensivamente caso o preço guardado ainda não a
 * inclua e o horário da corrida seja noturno (o caminho normal já aplica
 * em calcular_corrida, quando agendada_para é passada lá).
 * Forma de pagamento (migration 0007): a corrida é inserida SEM
 * forma_pagamento e depois um UPDATE separado tenta gravá-la — o deploy
 * acontece ANTES da migration ser aplicada, então o UPDATE é tolerante:
 * se a coluna não existir, o erro é ignorado e a corrida segue criada.
 * Sem forma informada, fica null e o pagamento segue como Pix por padrão.
 */
async function criarCorrida(
  supabase: any,
  ctx: ToolCtx,
  estado: any,
  opts: { agendadaPara: string | null; qtdPassageiros: number; formaPagamento?: "pix" | "dinheiro" | null },
): Promise<{ data: any; estado: any }> {
  // 1. REGRA DURA: sem disponibilidade real, não cria nada.
  const disp = await verificarDisponibilidade(supabase, opts.agendadaPara);
  if (!disp.ok) {
    return {
      estado,
      data: {
        ok: false,
        erro: "erro_disponibilidade",
        detalhe: "Não consegui verificar a disponibilidade agora. Peça para tentar de novo em instantes.",
      },
    };
  }
  if ((disp.disponiveis ?? 0) === 0) {
    return {
      estado,
      data: {
        ok: false,
        erro: "sem_motorista",
        disponiveis: 0,
        detalhe: opts.agendadaPara
          ? "Não há motorista livre para esse horário. Ofereça agendar para outro horário (pergunte data/hora)."
          : "Não há motorista livre no momento. Ofereça agendar a corrida para outro horário (pergunte data/hora) ou tentar mais tarde.",
      },
    };
  }

  // 2. Passageiro.
  const pass = await garantirPassageiro(supabase, ctx);
  if (!pass.id) {
    return { estado, data: { ok: false, erro: "erro_passageiro", detalhe: pass.erro } };
  }

  // 3. Taxa noturna defensiva (só se ainda não aplicada no orçamento).
  let preco = estado.preco;
  let taxaNoturnaAplicada = estado.taxa_noturna_aplicada === true;
  const quando = opts.agendadaPara ? new Date(opts.agendadaPara) : new Date();
  if (!taxaNoturnaAplicada && isHorarioNoturno(quando)) {
    const r = aplicarTaxaNoturna(ctx.tarifa, preco, quando);
    preco = r.preco;
    taxaNoturnaAplicada = r.noturna;
  }

  const imediata = opts.agendadaPara === null;
  const { data: corrida, error } = await supabase
    .from("mob_corridas")
    .insert({
      passageiro_id: pass.id,
      origem_texto: estado.origem.texto,
      origem_lat: estado.origem.lat,
      origem_lng: estado.origem.lng,
      origem_bairro: estado.origem.bairro,
      destino_texto: estado.destino.texto,
      destino_lat: estado.destino.lat,
      destino_lng: estado.destino.lng,
      destino_bairro: estado.destino.bairro,
      distancia_km: estado.distancia_km,
      tempo_min: estado.tempo_min,
      preco,
      qtd_passageiros: opts.qtdPassageiros,
      agendada_para: opts.agendadaPara,
      status: imediata ? "solicitada" : "agendada",
      canal: "whatsapp",
    })
    .select("id")
    .single();
  if (error) {
    return { estado, data: { ok: false, erro: "erro_corrida", detalhe: error.message } };
  }

  estado.corrida_id = corrida.id;
  estado.preco = preco;
  estado.taxa_noturna_aplicada = taxaNoturnaAplicada;
  estado.qtd_passageiros = opts.qtdPassageiros;
  estado.agendada_para = opts.agendadaPara;
  estado.forma_pagamento = opts.formaPagamento ?? null;
  // Etapa 5: distribuição para motorista disponível (imediata despacha
  // já; agendada despacha perto do horário via mob-cron-dispatch).
  estado.etapa = "distribuicao";
  estado.fluxo_etapa = 5;

  // 3b. Forma de pagamento: UPDATE separado e tolerante (ver doc acima).
  // A corrida já existe; se a coluna ainda não existir (migration 0007
  // não aplicada), o erro é só registrado e a criação segue normalmente.
  if (opts.formaPagamento) {
    const { error: fpError } = await supabase
      .from("mob_corridas")
      .update({ forma_pagamento: opts.formaPagamento })
      .eq("id", corrida.id);
    if (fpError) {
      console.warn(
        "[mob-orchestrator] forma_pagamento não gravada (coluna pode não existir ainda):",
        fpError.message,
      );
    }
  }

  // 3c. Link de acompanhamento ao passageiro (migration 0008): enviado
  // UMA ÚNICA VEZ por corrida — enviarLinkAcompanhamento só enfileira se
  // link_mapa_enviado_em for null e grava o marcador ao enviar. Sem
  // MOB_APP_URL, não envia e não marca. TOLERÂNCIA: o deploy acontece
  // ANTES da 0008 ser aplicada; sem a coluna, o link é enviado sem
  // marcar e a criação da corrida segue normal (o helper nunca lança
  // erro). A resposta da Eva (passo 5) é enfileirada depois, à parte.
  await enviarLinkAcompanhamento(supabase, corrida.id, ctx.telefone);

  // 4. Só a corrida imediata despacha na hora.
  if (imediata) {
    EdgeRuntime.waitUntil(
      invokeFunction("mob-dispatch", { corrida_id: corrida.id }).then((r) => {
        if (!r.ok) console.error("[mob-orchestrator] mob-dispatch falhou:", r.status, r.data);
      }).catch((err) => console.error("[mob-orchestrator] Erro ao invocar mob-dispatch:", err)),
    );
  }

  return {
    estado,
    data: {
      ok: true,
      corrida_id: corrida.id,
      status: imediata ? "solicitada" : "agendada",
      agendada_para: opts.agendadaPara,
      qtd_passageiros: opts.qtdPassageiros,
      forma_pagamento: opts.formaPagamento ?? null,
      disponiveis: disp.disponiveis,
      preco,
      preco_formatado: `R$ ${formatBRL(preco)}`,
      taxa_noturna: taxaNoturnaAplicada,
      fluxo_etapa: 5,
      detalhe: imediata
        ? "Etapa 5: corrida confirmada e sendo distribuída a um motorista disponível. Diga ao cliente que está chamando o motorista e que a confirmação do motorista e da viagem chega aqui (etapa 6) — não prometa motorista ainda."
        : "Corrida agendada e confirmada. O motorista será chamado perto do horário e o cliente recebe a confirmação aqui (etapa 6).",
    },
  };
}

/**
 * TRAVA DA ETAPA 4: sem aceite explícito E sem forma de pagamento
 * informada, confirmar/agendar recusam e NENHUMA corrida é criada ou
 * despachada. Aceite/pagamento valem do estado (capturados da mensagem)
 * ou dos argumentos da tool conferidos com a última mensagem.
 */
function travaAceitePagamento(estado: any, args: any, ctx: ToolCtx): any | null {
  const fp = normalizarFormaPagamento(args.forma_pagamento)
    ?? normalizarFormaPagamento(estado.forma_pagamento)
    ?? detectarFormaPagamento(ctx.ultimaMensagem);
  if (fp) { estado.forma_pagamento = fp; estado.pagamento_em ??= new Date().toISOString(); }
  const aceite = estado.aceite_explicito === true || detectarAceiteExplicito(ctx.ultimaMensagem);
  if (aceite) { estado.aceite_explicito = true; estado.aceite_em ??= new Date().toISOString(); }
  if (!fp) {
    return { estado, data: { ok: false, erro: "pagamento_nao_informado", fluxo_etapa: 4,
      detalhe: "Etapa 4 incompleta: ainda falta a forma de pagamento. Pergunte Pix ou dinheiro e NÃO confirme nem despache antes da resposta." } };
  }
  if (!aceite) {
    return { estado, data: { ok: false, erro: "aceite_pendente", fluxo_etapa: 4,
      detalhe: "Etapa 4 incompleta: o cliente ainda não aceitou explicitamente. Pergunte se ele aceita/confirma a corrida nesse valor e NÃO despache antes do sim." } };
  }
  return null;
}

async function executeTool(
  supabase: any,
  name: string,
  args: any,
  ctx: ToolCtx,
): Promise<{ data: any; estado: any }> {
  const estado = { ...ctx.estado };

  if (name === "salvar_nome_cliente") {
    const nomeCliente = String(args.nome ?? "").trim().slice(0, 80);
    if (!nomeCliente) return { estado, data: { ok: false, erro: "nome_vazio" } };
    const pass = await garantirPassageiro(supabase, ctx);
    if (!pass.id) return { estado, data: { ok: false, erro: "erro_passageiro", detalhe: pass.erro } };
    const { error } = await supabase.from("mob_passageiros").update({ nome: nomeCliente, updated_at: new Date().toISOString() }).eq("id", pass.id);
    if (error) return { estado, data: { ok: false, erro: "erro_salvar_nome", detalhe: error.message } };
    if (ctx.passageiro) ctx.passageiro.nome = nomeCliente;
    return { estado, data: { ok: true, nome: nomeCliente, detalhe: "Nome salvo na ficha do cliente. Continue o atendimento chamando pelo nome, sem pedir cadastro de novo." } };
  }

  if (name === "calcular_corrida") {
    const origem = parseLocalizacao(String(args.origem ?? ""));
    const destino = parseLocalizacao(String(args.destino ?? ""));
    const route = await invokeFunction("mob-route", { origem, destino });
    if (!route.ok || !route.data?.ok) {
      return {
        estado,
        data: {
          ok: false,
          erro: route.data?.erro ?? "rota_nao_calculada",
          detalhe:
            route.data?.detalhe ??
            "Não consegui localizar um dos endereços. Peça um endereço mais completo.",
        },
      };
    }
    const r = route.data;
    // Guarda passageiros e agendamento no estado (vindos da conversa).
    const trava = travaAceitePagamento(estado, args, ctx);
    if (trava) return trava;
    if (args.qtd_passageiros !== undefined) {
      estado.qtd_passageiros = normalizarQtdPassageiros(args.qtd_passageiros);
    }
    let agendadaPara: string | null = estado.agendada_para ?? null;
    if (args.agendada_para !== undefined && args.agendada_para !== null && args.agendada_para !== "") {
      const parsed = parseAgendadaPara(args.agendada_para);
      if (parsed.erro) {
        return { estado, data: { ok: false, erro: "data_invalida", detalhe: parsed.erro } };
      }
      agendadaPara = parsed.iso;
      estado.agendada_para = agendadaPara;
    }
    // Preço fixo por bairro (tabela mob_tarifas_bairro, cadastro da central):
    // se origem e destino caírem numa tarifa ativa, vale o preço fixo;
    // senão, mantém o cálculo por km/min.
    const tarifaFixa = await buscarTarifaBairro(supabase, r.origem.bairro, r.destino.bairro);
    let preco = tarifaFixa ?? calcularPreco(ctx.tarifa, r.distancia_km, r.tempo_min);
    // Taxa noturna (22:00–05:59): só sobre o preço calculado por km/min,
    // nunca sobre o preço fixo por bairro (valor fechado do trajeto).
    // A taxa de espera (taxa_espera) NÃO entra no orçamento (só configurada).
    let taxaNoturnaAplicada = false;
    if (tarifaFixa == null) {
      const quando = agendadaPara ? new Date(agendadaPara) : new Date();
      const rNoturna = aplicarTaxaNoturna(ctx.tarifa, preco, quando);
      preco = rNoturna.preco;
      taxaNoturnaAplicada = rNoturna.noturna;
    }
    estado.origem = r.origem;
    estado.destino = r.destino;
    estado.distancia_km = r.distancia_km;
    estado.tempo_min = r.tempo_min;
    estado.preco = preco;
    estado.taxa_noturna_aplicada = taxaNoturnaAplicada;
    estado.tarifa_fixa = tarifaFixa != null;
    // Etapa 3 concluída (tarifa calculada) → etapa 4: aceite + pagamento.
    // Tarifa nova invalida aceite anterior.
    estado.aceite_explicito = false;
    estado.aceite_em = null;
    estado.etapa = "aceite_pagamento";
    estado.fluxo_etapa = 4;
    return {
      estado,
      data: {
        ok: true,
        origem: r.origem,
        destino: r.destino,
        distancia_km: r.distancia_km,
        tempo_min: r.tempo_min,
        preco,
        preco_formatado: `R$ ${formatBRL(preco)}`,
        tarifa_fixa: tarifaFixa != null,
        taxa_noturna: taxaNoturnaAplicada,
        taxa_noturna_pct: Number(ctx.tarifa.taxa_noturna_pct ?? 0),
        qtd_passageiros: estado.qtd_passageiros ?? 1,
        agendada_para: agendadaPara,
        fluxo_etapa: 4,
        detalhe: "Etapa 3 concluída: apresente a tarifa e faça a etapa 4 — pergunte Pix ou dinheiro e se o cliente aceita/confirma a corrida nesse valor. Sem aceite + pagamento, nada é despachado.",
      },
    };
  }

  if (name === "verificar_disponibilidade") {
    let agendadaPara: string | null = null;
    if (args.agendada_para) {
      const parsed = parseAgendadaPara(args.agendada_para);
      if (parsed.erro) {
        return { estado, data: { ok: false, erro: "data_invalida", detalhe: parsed.erro } };
      }
      agendadaPara = parsed.iso;
    }
    const disp = await verificarDisponibilidade(supabase, agendadaPara);
    if (!disp.ok) {
      return { estado, data: { ok: false, erro: "erro_disponibilidade", detalhe: disp.erro } };
    }
    return {
      estado,
      data: {
        ok: true,
        disponiveis: disp.disponiveis,
        motoristas: disp.motoristas,
        agendada_para: agendadaPara,
      },
    };
  }

  if (name === "confirmar_corrida") {
    // Defesa extra (bloqueio por inadimplência): com a operação bloqueada
    // e sem corrida em andamento, não cria a corrida.
    if (ctx.operacaoBloqueada && !(await temCorridaEmAndamento(supabase, ctx, estado))) {
      return recusarOperacaoBloqueada(estado);
    }
    if (!["confirmacao", "aceite_pagamento"].includes(estado.etapa) || !estado.origem || !estado.destino || !estado.preco) {
      return {
        estado,
        data: {
          ok: false,
          erro: "sem_orcamento",
          detalhe: "Ainda não há origem, destino e preço calculados para confirmar.",
        },
      };
    }
    if (args.qtd_passageiros !== undefined) {
      estado.qtd_passageiros = normalizarQtdPassageiros(args.qtd_passageiros);
    }
    let agendadaPara: string | null = estado.agendada_para ?? null;
    if (args.agendada_para !== undefined && args.agendada_para !== null && args.agendada_para !== "") {
      const parsed = parseAgendadaPara(args.agendada_para);
      if (parsed.erro) {
        return { estado, data: { ok: false, erro: "data_invalida", detalhe: parsed.erro } };
      }
      agendadaPara = parsed.iso;
      estado.agendada_para = agendadaPara;
    }
    const formaPagamento = normalizarFormaPagamento(args.forma_pagamento) ?? normalizarFormaPagamento(estado.forma_pagamento);
    if (formaPagamento) estado.forma_pagamento = formaPagamento;
    return await criarCorrida(supabase, ctx, estado, {
      agendadaPara,
      qtdPassageiros: estado.qtd_passageiros ?? 1,
      formaPagamento,
    });
  }

  if (name === "agendar_corrida") {
    // Defesa extra (bloqueio por inadimplência): com a operação bloqueada
    // e sem corrida em andamento, não cria a corrida.
    if (ctx.operacaoBloqueada && !(await temCorridaEmAndamento(supabase, ctx, estado))) {
      return recusarOperacaoBloqueada(estado);
    }
    if (!["confirmacao", "aceite_pagamento"].includes(estado.etapa) || !estado.origem || !estado.destino || !estado.preco) {
      return {
        estado,
        data: {
          ok: false,
          erro: "sem_orcamento",
          detalhe: "Ainda não há origem, destino e preço calculados para agendar.",
        },
      };
    }
    const trava = travaAceitePagamento(estado, args, ctx);
    if (trava) return trava;
    const parsed = parseAgendadaPara(args.agendada_para ?? estado.agendada_para);
    if (parsed.erro || !parsed.iso) {
      return {
        estado,
        data: {
          ok: false,
          erro: "data_invalida",
          detalhe: parsed.erro ?? "Informe a data e a hora da corrida agendada.",
        },
      };
    }
    estado.agendada_para = parsed.iso;
    if (args.qtd_passageiros !== undefined) {
      estado.qtd_passageiros = normalizarQtdPassageiros(args.qtd_passageiros);
    }
    const formaPagamento = normalizarFormaPagamento(args.forma_pagamento) ?? normalizarFormaPagamento(estado.forma_pagamento);
    if (formaPagamento) estado.forma_pagamento = formaPagamento;
    return await criarCorrida(supabase, ctx, estado, {
      agendadaPara: parsed.iso,
      qtdPassageiros: estado.qtd_passageiros ?? 1,
      formaPagamento,
    });
  }

  if (name === "cancelar_corrida") {
    const corridaId = estado.corrida_id ?? null;
    if (!corridaId) {
      // Tenta a corrida ativa mais recente do passageiro.
      const { data: ativa } = await supabase
        .from("mob_corridas")
        .select("id")
        .eq("passageiro_id", ctx.passageiro?.id)
        .in("status", STATUS_ATIVOS)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!ativa) {
        return { estado, data: { ok: false, erro: "sem_corrida_ativa", detalhe: "Não há corrida ativa para cancelar." } };
      }
      const res = await supabase.rpc("mob_cancelar_corrida", {
        p_corrida_id: ativa.id,
        p_motivo: args.motivo ?? "cancelado pelo passageiro",
      });
      estado.etapa = "saudacao";
      estado.fluxo_etapa = 1;
      estado.aceite_explicito = false;
      estado.forma_pagamento = null;
      estado.preco = null;
      estado.corrida_id = null;
      return { estado, data: { ok: true, corrida_id: ativa.id, rpc: res.data } };
    }
    const res = await supabase.rpc("mob_cancelar_corrida", {
      p_corrida_id: corridaId,
      p_motivo: args.motivo ?? "cancelado pelo passageiro",
    });
    estado.etapa = "saudacao";
    estado.fluxo_etapa = 1;
    estado.aceite_explicito = false;
    estado.forma_pagamento = null;
    estado.preco = null;
    estado.corrida_id = null;
    return { estado, data: { ok: true, corrida_id: corridaId, rpc: res.data } };
  }

  if (name === "consultar_status") {
    const corridaId = estado.corrida_id ?? null;
    let corrida: any = null;
    if (corridaId) {
      const { data } = await supabase
        .from("mob_corridas")
        .select("id, status, preco, tempo_min, distancia_km, motorista_id, origem_texto, destino_texto, cheguei_at, agendada_para, qtd_passageiros")
        .eq("id", corridaId)
        .maybeSingle();
      corrida = data;
    }
    if (!corrida && ctx.passageiro?.id) {
      const { data } = await supabase
        .from("mob_corridas")
        .select("id, status, preco, tempo_min, distancia_km, motorista_id, origem_texto, destino_texto, cheguei_at, agendada_para, qtd_passageiros")
        .eq("passageiro_id", ctx.passageiro.id)
        .in("status", STATUS_ATIVOS)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      corrida = data;
    }
    if (!corrida) {
      return { estado, data: { ok: false, erro: "sem_corrida_ativa", detalhe: "Não há corrida ativa no momento." } };
    }
    let motorista: any = null;
    if (corrida.motorista_id) {
      const { data } = await supabase
        .from("mob_motoristas")
        .select("nome, carro_modelo, carro_cor, carro_placa")
        .eq("id", corrida.motorista_id)
        .maybeSingle();
      motorista = data;
    }
    // Chegada: o motorista marca cheguei_at no app (o status continua
    // 'aceita') ou a corrida está com status 'cheguei' — nos dois casos a
    // Eva informa que o motorista já chegou ao local de embarque. A
    // notificação ao passageiro é feita pelo mob-driver-action (com o link
    // de acompanhamento) — aqui é só a leitura.
    const motoristaChegou = corrida.cheguei_at != null || corrida.status === "cheguei";
    return {
      estado,
      data: {
        ok: true,
        corrida_id: corrida.id,
        status: corrida.status,
        preco: corrida.preco,
        preco_formatado: `R$ ${formatBRL(corrida.preco)}`,
        tempo_min: corrida.tempo_min,
        distancia_km: corrida.distancia_km,
        origem: corrida.origem_texto,
        destino: corrida.destino_texto,
        agendada_para: corrida.agendada_para ?? null,
        qtd_passageiros: corrida.qtd_passageiros ?? 1,
        motorista,
        motorista_chegou: motoristaChegou,
        cheguei_at: corrida.cheguei_at ?? null,
        detalhe: motoristaChegou
          ? "O motorista já chegou ao local de embarque."
          : undefined,
      },
    };
  }

  return { estado, data: { ok: false, erro: "tool_desconhecida", detalhe: `Tool ${name} não existe.` } };
}
