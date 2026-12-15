// Helpers compartilhados das edge functions da Sennx Mobilidade.
// Padrões copiados da Maria (maria-fs-intimos/supabase/functions/_shared/evolution.ts):
// normalização de telefone BR, envio via Evolution com a chave no segredo
// EVOLUTION_API_KEY e client Supabase com service key.
// NENHUM segredo é lido de outro lugar senão Deno.env.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Client Supabase com service key (bypassa RLS — uso interno das funções). */
export function getSupabaseClient(): any {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error(
      "SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY precisam estar configurados como segredos da edge function.",
    );
  }
  return createClient(supabaseUrl, supabaseServiceKey);
}

/** Normaliza números brasileiros para E.164 sem "+" (ex.: "5528999998888"). */
export function normalizeBrazilianPhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length > 11) {
    digits = digits.slice(2);
  }
  if (digits.length < 10 || digits.length > 11) return null;
  if (digits.length === 10) {
    const firstDigit = parseInt(digits[2], 10);
    if (firstDigit >= 6) digits = digits.slice(0, 2) + "9" + digits.slice(2);
  }
  return "55" + digits;
}

export interface Tarifa {
  base: number;
  por_km: number;
  por_minuto: number;
  minimo: number;
  taxa_central_pct: number;
  /**
   * Taxa de espera (R$/min, configurada pela central): NÃO entra no
   * orçamento da Eva. Fica só configurada aqui; a cobrança de espera é
   * tratada pela central no fechamento da corrida, fora do fluxo do WhatsApp.
   */
  taxa_espera: number;
  /** Acréscimo noturno em % sobre o preço calculado (22:00–05:59). 0 = sem taxa. */
  taxa_noturna_pct: number;
}

export interface WhatsappConfig {
  numero_central: string | null;
  instancia: string;
  /** true quando a instância está com estado open na Evolution (atualizado por mob-whatsapp). */
  conectado?: boolean;
  observacao?: string;
}

/** Cidade atendida (Configurações → Cobertura, cadastro por CEP). */
export interface Cobertura {
  /** Rótulo "Cidade/UF" (campo original, compatibilidade). */
  cidade: string;
  cidade_nome: string;
  uf: string;
  cep?: string;
  ibge?: string | null;
  bairros: string[];
  bairros_fonte?: string;
}

export interface MobConfig {
  tarifa: Tarifa;
  cobertura: Cobertura;
  whatsapp: WhatsappConfig;
  /** Quando true, a Eva não responde automaticamente (a central assume). */
  eva_pausada: boolean;
}

const DEFAULT_TARIFA: Tarifa = {
  base: 6.0,
  por_km: 2.5,
  por_minuto: 0.5,
  minimo: 8.0,
  taxa_central_pct: 0,
  taxa_espera: 0,
  taxa_noturna_pct: 0,
};

/**
 * Normaliza a cobertura salva: cadastro antigo só tinha cidade "Nome/UF";
 * cadastro por CEP traz cidade_nome/uf/cep/ibge separados. Sem registro,
 * vale Marataízes/ES (operação atual) — trocar de cidade é só salvar outra
 * em Configurações → Cobertura, sem travar quem já opera.
 */
export function normalizarCobertura(value: any): Cobertura {
  const v = value && typeof value === "object" ? value : {};
  const partes = String(v.cidade ?? "").split("/");
  const cidadeNome = String(v.cidade_nome ?? partes[0] ?? "").trim() || "Marataízes";
  const uf = String(v.uf ?? partes[1] ?? "").trim().toUpperCase() || "ES";
  const bairros = Array.isArray(v.bairros)
    ? v.bairros.map((b: any) => String(b).trim()).filter(Boolean)
    : [];
  return {
    cidade: `${cidadeNome}/${uf}`,
    cidade_nome: cidadeNome,
    uf,
    cep: v.cep ? String(v.cep) : undefined,
    ibge: v.ibge ? String(v.ibge) : null,
    bairros,
    bairros_fonte: v.bairros_fonte ? String(v.bairros_fonte) : undefined,
  };
}

/** Lê as linhas de mob_config (tarifa, cobertura, whatsapp, eva_pausada). */
export async function getMobConfig(supabase: any): Promise<MobConfig> {
  const { data, error } = await supabase.from("mob_config").select("key, value");
  if (error) {
    console.error("[mob] Erro ao ler mob_config:", error);
  }
  const byKey: Record<string, any> = {};
  for (const row of data ?? []) byKey[row.key] = row.value;

  return {
    tarifa: { ...DEFAULT_TARIFA, ...(byKey.tarifa ?? {}) },
    cobertura: normalizarCobertura(byKey.cobertura),
    whatsapp: byKey.whatsapp ?? { numero_central: null, instancia: "sennx-mobilidade" },
    eva_pausada: byKey.eva_pausada === true,
  };
}

/**
 * Status da operação (mob_config 'operacao_status', migration 0004).
 * Valor jsonb {"status":"ativa"} ou {"status":"bloqueada"}, com campos
 * opcionais origem/motivo/fatura_id/atualizado_em desde a migration 0005
 * (sincronização automática pela Sennx Evolutia). Sem a chave no banco, a
 * operação é ativa. Leitura centralizada: mob-webhook, mob-orchestrator e
 * mob-cron-dispatch usam este helper em vez de ler a chave diretamente.
 */
export interface OperacaoStatusInfo {
  status: "ativa" | "bloqueada";
  origem?: string;
  motivo?: string;
  fatura_id?: string | null;
  atualizado_em?: string;
}

export async function getOperacaoStatus(
  supabase: any,
): Promise<OperacaoStatusInfo> {
  const { data, error } = await supabase
    .from("mob_config")
    .select("value")
    .eq("key", "operacao_status")
    .maybeSingle();
  if (error) {
    console.error("[mob] Erro ao ler operacao_status:", error);
  }
  const v = (data?.value ?? {}) as Record<string, unknown>;
  return {
    status: v.status === "bloqueada" ? "bloqueada" : "ativa",
    origem: typeof v.origem === "string" ? v.origem : undefined,
    motivo: typeof v.motivo === "string" ? v.motivo : undefined,
    fatura_id: typeof v.fatura_id === "string" ? v.fatura_id : null,
    atualizado_em:
      typeof v.atualizado_em === "string" ? v.atualizado_em : undefined,
  };
}

/** Fuso horário da central (Marataízes/ES) para taxa noturna e lembretes. */
export const FUSO_CENTRAL = "America/Sao_Paulo";

/** Hora local (0–23) de uma data no fuso da central. */
export function horaLocal(data: Date, timeZone = FUSO_CENTRAL): number {
  const fmt = new Intl.DateTimeFormat("pt-BR", {
    hour: "numeric",
    hour12: false,
    timeZone,
  });
  const h = Number(fmt.format(data));
  return h === 24 ? 0 : h;
}

/** Horário noturno da tarifa: 22:00–05:59 no fuso da central. */
export function isHorarioNoturno(data: Date): boolean {
  const h = horaLocal(data);
  return h >= 22 || h < 6;
}

/**
 * Aplica a taxa noturna (taxa_noturna_pct %) sobre o preço calculado, se o
 * horário da corrida cair entre 22:00 e 05:59. Retorna o preço ajustado
 * (arredondado para 2 casas) e se houve acréscimo. Com taxa 0 ou fora do
 * horário noturno, devolve o preço sem alteração.
 */
export function aplicarTaxaNoturna(
  tarifa: Tarifa,
  preco: number,
  quando: Date,
): { preco: number; noturna: boolean } {
  const pct = Number(tarifa.taxa_noturna_pct ?? 0);
  if (!pct || pct <= 0 || !isHorarioNoturno(quando)) {
    return { preco, noturna: false };
  }
  const ajustado = Math.round(preco * (1 + pct / 100) * 100) / 100;
  return { preco: ajustado, noturna: true };
}

/** Formata "HH:MM" de um ISO no fuso da central (para lembretes). */
export function formatHoraLocal(iso: string, timeZone = FUSO_CENTRAL): string {
  return new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).format(new Date(iso));
}

/**
 * Preço da corrida (CONTRACT.md):
 * preco = max(minimo, base + por_km*distancia_km + por_minuto*tempo_min),
 * arredondado para 2 casas.
 */
export function calcularPreco(
  tarifa: Tarifa,
  distanciaKm: number,
  tempoMin: number,
): number {
  const valor = tarifa.base + tarifa.por_km * distanciaKm + tarifa.por_minuto * tempoMin;
  return Math.round(Math.max(tarifa.minimo, valor) * 100) / 100;
}

/** Normaliza bairro para comparação (tira espaços e ignora maiúsculas). */
export function normalizarBairro(bairro: string | null | undefined): string {
  return (bairro ?? "").trim().toLowerCase();
}

/**
 * Preço fixo por bairro (migration 0003, tabela mob_tarifas_bairro).
 * Se origem e destino caírem numa tarifa ativa, vale o preço fixo no lugar
 * do cálculo por km/min. A tabela é pequena (cadastro da central), então
 * busca as ativas e compara em JS — evita depender de sintaxe SQL no client.
 * Retorna null quando não há tarifa para o par (aí vale calcularPreco).
 */
export async function buscarTarifaBairro(
  supabase: any,
  origemBairro: string | null | undefined,
  destinoBairro: string | null | undefined,
): Promise<number | null> {
  const origem = normalizarBairro(origemBairro);
  const destino = normalizarBairro(destinoBairro);
  if (!origem || !destino) return null;
  const { data, error } = await supabase
    .from("mob_tarifas_bairro")
    .select("origem_bairro, destino_bairro, preco_fixo")
    .eq("ativa", true);
  if (error) {
    console.error("[mob] Erro ao buscar tarifa por bairro:", error);
    return null;
  }
  for (const row of data ?? []) {
    if (
      normalizarBairro(row.origem_bairro) === origem &&
      normalizarBairro(row.destino_bairro) === destino
    ) {
      const preco = Number(row.preco_fixo);
      return Number.isFinite(preco) && preco > 0 ? preco : null;
    }
  }
  return null;
}

export function formatBRL(valor: number | null | undefined): string {
  if (valor === null || valor === undefined || Number.isNaN(valor)) return "—";
  return valor.toFixed(2).replace(".", ",");
}

/** Prazo para o motorista aceitar/recusar a oferta antes de passar ao próximo. */
export const OFERTA_MOTORISTA_TIMEOUT_SEGUNDOS = 60;

/** Link de mapa do ponto de embarque (coordenadas quando houver; senão o texto). */
export function linkMapaOrigem(
  origemTexto: string | null | undefined,
  origemLat: number | string | null | undefined,
  origemLng: number | string | null | undefined,
  cidade?: string | null,
): string {
  const lat = Number(origemLat);
  const lng = Number(origemLng);
  const cidadeBusca = (cidade ?? "Marataízes/ES").replace("/", " - ");
  const query = Number.isFinite(lat) && Number.isFinite(lng) && origemLat != null && origemLng != null
    ? `${lat},${lng}`
    : `${origemTexto ?? ""}, ${cidadeBusca}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export interface OfertaMotoristaInput {
  clienteNome?: string | null;
  clienteTelefone?: string | null;
  origemTexto: string;
  origemLat?: number | string | null;
  origemLng?: number | string | null;
  destinoTexto: string;
  qtdPassageiros?: number | null;
  quando: string;
  preco?: number | null;
  formaPagamento?: string | null;
  distanciaKm?: number | string | null;
  tempoMin?: number | string | null;
  linkAceitarRecusar: string;
  /** Cidade atendida "Nome/UF" (cobertura) para o link do mapa. */
  cidade?: string | null;
}

/**
 * Mensagem única de oferta ao motorista (formato aprovado pelo Robson em
 * 2026-12-14): cliente, embarque com mapa, destino, passageiros/horário,
 * valor/pagamento, distância/tempo e link Aceitar/Recusar com prazo de
 * 1 minuto para passar ao próximo motorista.
 */
export function montarMensagemOfertaMotorista(input: OfertaMotoristaInput): string {
  const pagamento = input.formaPagamento === "pix"
    ? "Pix"
    : input.formaPagamento === "dinheiro"
    ? "Dinheiro"
    : "a confirmar";
  const distancia = input.distanciaKm == null || input.distanciaKm === ""
    ? "—"
    : String(input.distanciaKm).replace(".", ",");
  const tempo = input.tempoMin == null || input.tempoMin === "" ? "—" : String(input.tempoMin);
  return [
    `🚗 *Nova corrida — Sennx Mobilidade*`,
    ``,
    `👤 Cliente: ${input.clienteNome?.trim() || "—"} • ${input.clienteTelefone?.trim() || "—"}`,
    `📍 Pegar: ${input.origemTexto}`,
    `🗺️ Mapa: ${linkMapaOrigem(input.origemTexto, input.origemLat, input.origemLng, input.cidade)}`,
    `🏁 Levar: ${input.destinoTexto}`,
    `👥 Passageiros: ${input.qtdPassageiros ?? 1} · 🕐 ${input.quando}`,
    `💰 Valor: R$ ${formatBRL(input.preco)} · ${pagamento}`,
    `⏱️ Distância/tempo estimado: ${distancia} km · ~${tempo} min`,
    ``,
    `✅ *Aceitar* ou ❌ *Recusar* pelo link:`,
    input.linkAceitarRecusar,
    ``,
    `⏳ Responda em até 1 minuto — sem resposta, a corrida passa para o próximo motorista.`,
  ].join("\n");
}

export interface MotoristaConfirmadoInput {
  motoristaNome?: string | null;
  carroModelo?: string | null;
  carroCor?: string | null;
  carroPlaca?: string | null;
  origemTexto: string;
  destinoTexto: string;
  preco?: number | null;
  formaPagamento?: string | null;
  linkAoVivo?: string | null;
}

/** Retorno ao cliente no aceite: motorista, carro/placa e link ao vivo. */
export function montarMensagemMotoristaConfirmado(input: MotoristaConfirmadoInput): string {
  const carro = [input.carroModelo, input.carroCor].filter(Boolean).join(" ");
  const pagamento = input.formaPagamento === "pix"
    ? " · Pix"
    : input.formaPagamento === "dinheiro"
    ? " · Dinheiro"
    : "";
  const linhas = [
    `✅ *Motorista confirmado!*`,
    `👤 ${input.motoristaNome?.trim() || "Motorista"}` +
      (carro || input.carroPlaca
        ? ` — ${carro}${input.carroPlaca ? `, placa ${input.carroPlaca}` : ""}`
        : ""),
    `📍 ${input.origemTexto} → 🏁 ${input.destinoTexto}`,
    `💰 R$ ${formatBRL(input.preco)}${pagamento} — pagamento no final da corrida`,
  ];
  if (input.linkAoVivo) linhas.push(`🗺️ Acompanhe ao vivo: ${input.linkAoVivo}`);
  return linhas.join("\n");
}

/** Enfileira uma mensagem de WhatsApp em mob_fila_envio (nunca envia direto). */
export async function enqueueMessage(
  supabase: any,
  telefoneDestino: string,
  corpo: string,
  opts: { tipo?: string; corrida_id?: string | null } = {},
): Promise<string | null> {
  const { data, error } = await supabase
    .from("mob_fila_envio")
    .insert({
      telefone_destino: telefoneDestino,
      corpo,
      tipo: opts.tipo ?? "texto",
      corrida_id: opts.corrida_id ?? null,
      status: "pendente",
    })
    .select("id")
    .single();
  if (error) {
    console.error("[mob] Erro ao enfileirar mensagem:", error);
    return null;
  }
  return data?.id ?? null;
}

/** Monta o link de acompanhamento da corrida (${MOB_APP_URL}/acompanhar?id=<id>). Null sem MOB_APP_URL. */
export function linkAcompanhamento(corridaId: string): string | null {
  const appUrl = (Deno.env.get("MOB_APP_URL") ?? "").replace(/\/$/, "");
  return appUrl ? `${appUrl}/acompanhar?id=${corridaId}` : null;
}

/**
 * Envia ao passageiro o link de acompanhamento da corrida, UMA ÚNICA VEZ
 * (migration 0008, coluna mob_corridas.link_mapa_enviado_em).
 * - Sem telefone ou sem MOB_APP_URL: não envia e NÃO marca como enviado.
 * - Com link_mapa_enviado_em já preenchido: não envia de novo.
 * - Ao enfileirar, grava link_mapa_enviado_em = now() (só onde ainda é
 *   null, para não remarcar um envio concorrente).
 * TOLERÂNCIA À MIGRATION NÃO APLICADA: o deploy acontece ANTES da 0008
 * ser aplicada. Se a coluna não existir, o select falha e o link é
 * enviado SEM marcar (a deduplicação só passa a valer depois que a 0008
 * for aplicada) — o resto do fluxo segue normal. Nunca lança erro: qualquer
 * falha devolve {enviado:false} e só é registrada em log.
 * Usado pelo mob-orchestrator (confirmação/agendamento) e pelo
 * mob-driver-action (aceite do motorista).
 */
export async function enviarLinkAcompanhamento(
  supabase: any,
  corridaId: string,
  telefone: string | null | undefined,
): Promise<{ enviado: boolean; motivo?: string }> {
  try {
    if (!telefone) return { enviado: false, motivo: "sem_telefone" };
    const link = linkAcompanhamento(corridaId);
    if (!link) return { enviado: false, motivo: "sem_app_url" };

    // Leitura tolerante do marcador: sem a coluna (0008 não aplicada) o
    // select falha — nesse caso segue sem marcar (ver doc acima).
    let colunaExiste = true;
    const { data, error } = await supabase
      .from("mob_corridas")
      .select("link_mapa_enviado_em")
      .eq("id", corridaId)
      .maybeSingle();
    if (error) {
      colunaExiste = false;
      console.warn(
        "[mob] link_mapa_enviado_em não lido (coluna pode não existir ainda):",
        error.message,
      );
    } else if (data?.link_mapa_enviado_em) {
      return { enviado: false, motivo: "ja_enviado" };
    }

    const id = await enqueueMessage(
      supabase,
      telefone,
      `🗺️ Acompanhe sua corrida em tempo real: ${link}`,
      { tipo: "texto", corrida_id: corridaId },
    );
    if (!id) return { enviado: false, motivo: "falha_fila" };

    if (colunaExiste) {
      const { error: updError } = await supabase
        .from("mob_corridas")
        .update({ link_mapa_enviado_em: new Date().toISOString() })
        .eq("id", corridaId)
        .is("link_mapa_enviado_em", null);
      if (updError) {
        console.warn("[mob] link_mapa_enviado_em não gravado:", updError.message);
      }
    }
    return { enviado: true };
  } catch (err) {
    console.error("[mob] Erro ao enviar link de acompanhamento:", err);
    return { enviado: false, motivo: "erro" };
  }
}

/**
 * Envia texto via Evolution API (POST {EVOLUTION_API_URL}/message/sendText/{instancia}).
 * Segredos lidos SOMENTE de Deno.env: EVOLUTION_API_URL e EVOLUTION_API_KEY.
 * Lança erro se não configurado ou se a API responder com erro.
 */
export async function sendViaEvolution(
  telefone: string,
  texto: string,
  instancia: string,
): Promise<string | undefined> {
  const baseUrl = (Deno.env.get("EVOLUTION_API_URL") ?? "").replace(/\/$/, "");
  const apiKey = Deno.env.get("EVOLUTION_API_KEY");
  if (!baseUrl || !apiKey) {
    throw new Error(
      "Evolution não configurada: defina EVOLUTION_API_URL e EVOLUTION_API_KEY como segredos da edge function.",
    );
  }
  if (!instancia) {
    throw new Error(
      "Instância do WhatsApp não configurada em mob_config.whatsapp.instancia.",
    );
  }

  const digits = String(telefone).replace(/\D/g, "");
  const number = digits.startsWith("55") ? digits : `55${digits}`;
  const endpoint = `${baseUrl}/message/sendText/${instancia}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: apiKey },
    body: JSON.stringify({ number, text: texto }),
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `Evolution API error (${response.status}): ${responseText.substring(0, 200)}`,
    );
  }
  let data: any = {};
  try {
    data = JSON.parse(responseText);
  } catch {
    // resposta não-JSON: segue sem id
  }
  return data?.key?.id || data?.messageId || data?.id;
}

export interface BotaoWhatsapp { id: string; texto: string }

/** Enfileira mensagem com botões selecionáveis (tipo 'botoes', corpo JSON). */
export async function enqueueButtons(supabase:any, telefone:string, texto:string, botoes:BotaoWhatsapp[], opts:{corrida_id?:string|null}={}):Promise<string|null>{
  return enqueueMessage(supabase, telefone, JSON.stringify({texto,botoes}), {tipo:"botoes", corrida_id:opts.corrida_id??null});
}

/** Botões via Evolution sendButtons; lança erro se servidor não suportar (sender faz fallback texto). */
export async function sendButtonsViaEvolution(telefone:string, texto:string, botoes:BotaoWhatsapp[], instancia:string):Promise<string|undefined>{
  const baseUrl=(Deno.env.get("EVOLUTION_API_URL")??"").replace(/\/$/,"");
  const apiKey=Deno.env.get("EVOLUTION_API_KEY");
  if(!baseUrl||!apiKey||!instancia) throw new Error("Evolution não configurada");
  const digits=String(telefone).replace(/\D/g,"");
  const number=digits.startsWith("55")?digits:`55${digits}`;
  const res=await fetch(`${baseUrl}/message/sendButtons/${instancia}`,{method:"POST",headers:{"Content-Type":"application/json",apikey:apiKey},
    body:JSON.stringify({number,title:"Sennx Mobilidade",description:texto,footer:"Toque em uma opção ou responda digitando",buttons:botoes.slice(0,3).map(b=>({type:"reply",displayText:b.texto,id:b.id}))})});
  const t=await res.text();
  if(!res.ok) throw new Error(`Evolution sendButtons (${res.status}): ${t.substring(0,200)}`);
  try{const d=JSON.parse(t);return d?.key?.id||d?.messageId||d?.id;}catch{return undefined;}
}

/** Distância haversine em metros. */
export function distanciaMetros(lat1:number,lng1:number,lat2:number,lng2:number):number{
  const R=6371000,dLat=(lat2-lat1)*Math.PI/180,dLng=(lng2-lng1)*Math.PI/180;
  const a=Math.sin(dLat/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.sqrt(a));
}

/** URL base das edge functions do próprio projeto (chamadas internas). */
export function functionsBaseUrl(): string {
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  return `${supabaseUrl}/functions/v1`;
}

/** Invoca outra edge function do projeto com a service key (uso interno). */
export async function invokeFunction(
  name: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: any }> {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const res = await fetch(`${functionsBaseUrl()}/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceKey}`,
    },
    body: JSON.stringify(body),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Trava de autenticação das funções internas/administrativas.
 * verify_jwt=true NÃO basta: a chave anon (pública, vai no bundle) é um
 * JWT válido e passava. Sem esta trava, qualquer pessoa com a chave anon
 * podia desconectar o WhatsApp (mob-whatsapp era verify_jwt=false sem
 * checagem nenhuma), disparar despacho/sender/cron ou injetar conversa
 * falsa no orchestrator. Aceita: service key (chamadas internas via
 * invokeFunction) ou JWT de usuário logado da Central. Anon/sem token: 401.
 * Retorna a Response de erro, ou null quando autorizado.
 */
export async function exigirAutenticado(
  req: Request,
  supabase: any,
): Promise<Response | null> {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    return jsonResponse({ ok: false, success: false, error: "Não autenticado.", erro: "nao_autenticado" }, 401);
  }
  if (token === (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "")) return null;
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (!error && data?.user) return null;
  } catch {
    // cai no 401 abaixo
  }
  return jsonResponse({ ok: false, success: false, error: "Não autenticado.", erro: "nao_autenticado" }, 401);
}
