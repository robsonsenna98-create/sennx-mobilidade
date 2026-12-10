// mob-orchestrator — Eva, atendente de IA da Sennx Mobilidade (Gemini).
// A Eva é a mesma agente do Sennx Evolutia (tom consultivo e cordial).
// Aqui ela NÃO vende o sistema Sennx (oferta de R$ 1.997 não se aplica):
// ela atende corridas — coleta origem e destino, calcula preço, despacha
// ao motorista e confirma.
// Roteiro em pt-BR, curto e simpático: cumprimenta, coleta origem e destino
// (endereço digitado ou localização enviada), usa a tool calcular_corrida
// (via mob-route), apresenta distância/tempo/preço, pede confirmação; ao
// confirmar, cria passageiro + corrida e invoca mob-dispatch. Também responde
// status de corrida e cancela a pedido.
//
// Estado da conversa em mob_conversas.estado:
// { etapa: saudacao|origem|destino|confirmacao|concluida,
//   origem?: {texto,lat,lng,bairro}, destino?: {...},
//   distancia_km?, tempo_min?, preco?, corrida_id? }
//
// NUNCA envia direto: as respostas vão para mob_fila_envio (mob-sender envia).
// Invocado pelo mob-webhook com {conversa_id, telefone, texto}.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  buscarTarifaBairro,
  calcularPreco,
  corsHeaders,
  enqueueMessage,
  formatBRL,
  getMobConfig,
  getSupabaseClient,
  invokeFunction,
  jsonResponse,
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
      "Calcular distância, tempo e preço de uma corrida a partir da origem e do destino. Use quando tiver os dois endereços (digitados ou localização enviada). Origem/destino podem ser endereço em texto ou 'LOCALIZACAO:lat,lng' quando o passageiro enviou a localização pelo WhatsApp.",
    parameters: {
      type: "object",
      properties: {
        origem: {
          type: "string",
          description: "Endereço de origem (ex: 'Rua X, 123, Centro, Marataízes') ou 'LOCALIZACAO:lat,lng'",
        },
        destino: {
          type: "string",
          description: "Endereço de destino (ex: 'Praia Central, Marataízes') ou 'LOCALIZACAO:lat,lng'",
        },
      },
      required: ["origem", "destino"],
    },
  },
};

const confirmarCorridaTool = {
  type: "function",
  function: {
    name: "confirmar_corrida",
    description:
      "Confirmar a corrida que já teve preço apresentado ao passageiro. Use SÓ quando o passageiro confirmar explicitamente (sim, confirmo, pode chamar, ok, beleza) DEPOIS de ter recebido origem, destino e preço. Nunca chame sem o preço ter sido calculado e mostrado.",
    parameters: { type: "object", properties: {} },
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
      "Consultar o status da corrida ativa do passageiro (ex: se o motorista já aceitou, se está a caminho). Use quando ele perguntar onde está o motorista, se já foi aceita ou quanto tempo falta.",
    parameters: { type: "object", properties: {} },
  },
};

function buildSystemPrompt(tarifa: any, estado: any, nome: string | null): string {
  return `Você é a Eva, atendente da Sennx Mobilidade, central de corridas de Marataízes/ES, no WhatsApp. Você é a mesma Eva do Sennx Evolutia: tom consultivo e cordial, atenciosa e direta. Aqui você NÃO vende o sistema Sennx nem fala da oferta de R$ 1.997 — seu trabalho aqui é só atender corridas: coletar origem e destino, calcular o preço, despachar ao motorista e confirmar. Responda em pt-BR, de forma curta e simpática, com no máximo 3 frases curtas por mensagem. Use emojis com moderação (no máximo 1 por mensagem). Nunca invente endereço, preço, distância, tempo ou nome de motorista: só use os valores que vierem das ferramentas.

Roteiro:
1. Cumprimente e pergunte a origem (endereço ou localização pelo WhatsApp).
2. Pergunte o destino.
3. Com origem e destino, chame a tool calcular_corrida e apresente: distância, tempo estimado e preço. Depois pergunte se confirma.
4. Se confirmar, chame a tool confirmar_corrida (o sistema cria a corrida e chama o motorista).
5. Se pedir status da corrida, chame consultar_status. Se pedir para cancelar, chame cancelar_corrida.

Regras:
- Se o passageiro enviar "LOCALIZACAO:lat,lng", é a localização dele pelo WhatsApp: use como origem (se ainda não tiver origem) ou destino (se já tiver origem).
- Se ele disser só um endereço e faltar o outro, pergunte apenas o que falta — não repita o que já sabe.
- Preço da corrida: base R$ ${formatBRL(tarifa.base)}, R$ ${formatBRL(tarifa.por_km)}/km e R$ ${formatBRL(tarifa.por_minuto)}/min, mínimo R$ ${formatBRL(tarifa.minimo)}. O valor final sempre vem da tool calcular_corrida. Se houver preço fixo cadastrado pela central para o par de bairros (a tool informa tarifa_fixa: true), vale o preço fixo — avise o passageiro que é o valor fechado daquele trajeto.
- Se a tool calcular_corrida falhar (endereço não encontrado), peça um endereço mais completo (rua, número e bairro) e não invente nada.
- Se o passageiro começar uma nova corrida depois de uma concluída, comece o roteiro do zero.

Estado atual da conversa (JSON): ${JSON.stringify(estado ?? {})}
Nome do passageiro: ${nome ?? "não informado"}.`;
}

function parseLocalizacao(valor: string): { lat: number; lng: number } | string {
  const m = /^LOCALIZACAO:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(valor.trim());
  if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
  return valor;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = getSupabaseClient();
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY");

  try {
    const body = await req.json();
    const conversaId: string | undefined = body?.conversa_id;
    const telefone: string | undefined = body?.telefone;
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

    let passageiro: any = null;
    if (conversa.passageiro_id) {
      const { data } = await supabase
        .from("mob_passageiros")
        .select("id, nome, telefone")
        .eq("id", conversa.passageiro_id)
        .maybeSingle();
      passageiro = data;
    }

    const config = await getMobConfig(supabase);
    const tarifa = config.tarifa;

    // 2. Histórico recente (a mensagem atual já foi gravada pelo webhook).
    const { data: historico } = await supabase
      .from("mob_mensagens")
      .select("direcao, corpo")
      .eq("conversa_id", conversaId)
      .order("created_at", { ascending: true })
      .limit(20);
    const messages: any[] = (historico ?? []).map((m: any) => ({
      role: m.direcao === "entrada" ? "user" : "assistant",
      content: m.corpo,
    }));

    const fallbackReply =
      "Oi! Sou da Sennx Mobilidade 🚗 Tive um probleminha agora — pode me mandar de novo de onde você quer sair e para onde vai?";

    if (!geminiApiKey) {
      console.error("[mob-orchestrator] GEMINI_API_KEY não configurada");
      await enqueueMessage(supabase, telefone, fallbackReply, {});
      await saveOutgoing(supabase, conversaId, fallbackReply);
      return jsonResponse({ ok: false, erro: "gemini_nao_configurado" }, 500);
    }

    const tools = [
      calcularCorridaTool,
      confirmarCorridaTool,
      cancelarCorridaTool,
      consultarStatusTool,
    ];

    // 3. Primeira chamada ao Gemini.
    let aiMessage = await callGemini(geminiApiKey, buildSystemPrompt(tarifa, estado, passageiro?.nome), messages, tools);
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
          { conversaId, telefone, passageiro, estado, tarifa },
        );
        // Atualiza o estado em memória (executeTool pode tê-lo alterado).
        estado = result.estado ?? estado;
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(result.data),
        });
      }
      aiMessage = await callGemini(geminiApiKey, buildSystemPrompt(tarifa, estado, passageiro?.nome), messages, tools);
      replyText = aiMessage?.content ?? replyText;
    }

    replyText = (replyText || "").trim();
    if (!replyText) {
      replyText = "Desculpe, não entendi. Pode me dizer de onde você quer sair e para onde vai? 🙂";
    }

    // 5. Persiste estado, grava a resposta e enfileira o envio.
    await supabase
      .from("mob_conversas")
      .update({ estado, updated_at: new Date().toISOString() })
      .eq("id", conversaId);
    await saveOutgoing(supabase, conversaId, replyText);
    await enqueueMessage(supabase, telefone, replyText, {
      corrida_id: estado.corrida_id ?? null,
    });

    return jsonResponse({ ok: true, etapa: estado.etapa, reply: replyText });
  } catch (error) {
    console.error("[mob-orchestrator] Error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return jsonResponse({ error: message }, 500);
  }
});

async function callGemini(
  apiKey: string,
  systemPrompt: string,
  messages: any[],
  tools: any[],
): Promise<any> {
  const res = await fetch(GEMINI_AI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: GEMINI_MODEL,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      temperature: 0.7,
      max_tokens: 800,
      tools,
      tool_choice: "auto",
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    console.error("[mob-orchestrator] Gemini error:", res.status, text.substring(0, 500));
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
}

async function executeTool(
  supabase: any,
  name: string,
  args: any,
  ctx: ToolCtx,
): Promise<{ data: any; estado: any }> {
  const estado = { ...ctx.estado };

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
    // Preço fixo por bairro (tabela mob_tarifas_bairro, cadastro da central):
    // se origem e destino caírem numa tarifa ativa, vale o preço fixo;
    // senão, mantém o cálculo por km/min.
    const tarifaFixa = await buscarTarifaBairro(supabase, r.origem.bairro, r.destino.bairro);
    const preco = tarifaFixa ?? calcularPreco(ctx.tarifa, r.distancia_km, r.tempo_min);
    estado.origem = r.origem;
    estado.destino = r.destino;
    estado.distancia_km = r.distancia_km;
    estado.tempo_min = r.tempo_min;
    estado.preco = preco;
    estado.tarifa_fixa = tarifaFixa != null;
    estado.etapa = "confirmacao";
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
      },
    };
  }

  if (name === "confirmar_corrida") {
    if (estado.etapa !== "confirmacao" || !estado.origem || !estado.destino || !estado.preco) {
      return {
        estado,
        data: {
          ok: false,
          erro: "sem_orcamento",
          detalhe: "Ainda não há origem, destino e preço calculados para confirmar.",
        },
      };
    }
    // Garante o passageiro.
    let passageiroId = ctx.passageiro?.id ?? null;
    if (!passageiroId) {
      const { data, error } = await supabase
        .from("mob_passageiros")
        .insert({ telefone: ctx.telefone })
        .select("id")
        .single();
      if (error) {
        return { estado, data: { ok: false, erro: "erro_passageiro", detalhe: error.message } };
      }
      passageiroId = data.id;
    }

    const { data: corrida, error } = await supabase
      .from("mob_corridas")
      .insert({
        passageiro_id: passageiroId,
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
        preco: estado.preco,
        status: "solicitada",
        canal: "whatsapp",
      })
      .select("id")
      .single();
    if (error) {
      return { estado, data: { ok: false, erro: "erro_corrida", detalhe: error.message } };
    }

    estado.corrida_id = corrida.id;
    estado.etapa = "concluida";

    // Dispara o despacho em background (não bloqueia a resposta).
    EdgeRuntime.waitUntil(
      invokeFunction("mob-dispatch", { corrida_id: corrida.id }).then((r) => {
        if (!r.ok) console.error("[mob-orchestrator] mob-dispatch falhou:", r.status, r.data);
      }).catch((err) => console.error("[mob-orchestrator] Erro ao invocar mob-dispatch:", err)),
    );

    return {
      estado,
      data: {
        ok: true,
        corrida_id: corrida.id,
        preco: estado.preco,
        preco_formatado: `R$ ${formatBRL(estado.preco)}`,
        detalhe: "Corrida criada e motorista sendo chamado.",
      },
    };
  }

  if (name === "cancelar_corrida") {
    const corridaId = estado.corrida_id ?? null;
    if (!corridaId) {
      // Tenta a corrida ativa mais recente do passageiro.
      const { data: ativa } = await supabase
        .from("mob_corridas")
        .select("id")
        .eq("passageiro_id", ctx.passageiro?.id)
        .in("status", ["solicitada", "aguardando_confirmacao", "despachada", "aceita", "a_caminho", "em_andamento"])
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
      estado.corrida_id = null;
      return { estado, data: { ok: true, corrida_id: ativa.id, rpc: res.data } };
    }
    const res = await supabase.rpc("mob_cancelar_corrida", {
      p_corrida_id: corridaId,
      p_motivo: args.motivo ?? "cancelado pelo passageiro",
    });
    estado.etapa = "saudacao";
    estado.corrida_id = null;
    return { estado, data: { ok: true, corrida_id: corridaId, rpc: res.data } };
  }

  if (name === "consultar_status") {
    const corridaId = estado.corrida_id ?? null;
    let corrida: any = null;
    if (corridaId) {
      const { data } = await supabase
        .from("mob_corridas")
        .select("id, status, preco, tempo_min, distancia_km, motorista_id, origem_texto, destino_texto")
        .eq("id", corridaId)
        .maybeSingle();
      corrida = data;
    }
    if (!corrida && ctx.passageiro?.id) {
      const { data } = await supabase
        .from("mob_corridas")
        .select("id, status, preco, tempo_min, distancia_km, motorista_id, origem_texto, destino_texto")
        .eq("passageiro_id", ctx.passageiro.id)
        .in("status", ["solicitada", "aguardando_confirmacao", "despachada", "aceita", "a_caminho", "em_andamento"])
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
        motorista,
      },
    };
  }

  return { estado, data: { ok: false, erro: "tool_desconhecida", detalhe: `Tool ${name} não existe.` } };
}
