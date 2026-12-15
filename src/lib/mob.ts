export type CorridaStatus =
  | 'solicitada'
  | 'aguardando_confirmacao'
  | 'despachada'
  | 'aceita'
  | 'a_caminho'
  | 'cheguei'
  | 'em_andamento'
  | 'concluida'
  | 'cancelada'
  | 'sem_motorista'
  | 'agendada';

/** Corridas em andamento (motorista já aceitou e ainda não concluiu). */
export const STATUS_CORRIDA_ATIVA: CorridaStatus[] = [
  'aceita',
  'a_caminho',
  'cheguei',
  'em_andamento',
];

export const STATUS_CORRIDA: Record<string, string> = {
  solicitada: 'Solicitada',
  aguardando_confirmacao: 'Aguardando confirmação',
  despachada: 'Despachada',
  aceita: 'Aceita',
  a_caminho: 'A caminho',
  cheguei: 'Chegou ao local',
  em_andamento: 'Em andamento',
  concluida: 'Concluída',
  cancelada: 'Cancelada',
  sem_motorista: 'Sem motorista',
  agendada: 'Agendada',
};

export const STATUS_BADGE: Record<string, string> = {
  solicitada: 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200',
  aguardando_confirmacao: 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200',
  despachada: 'bg-sky-100 dark:bg-sky-900/50 text-sky-800 dark:text-sky-200',
  aceita: 'bg-teal-100 dark:bg-teal-900/50 text-teal-800 dark:text-teal-200',
  a_caminho: 'bg-teal-100 dark:bg-teal-900/50 text-teal-800 dark:text-teal-200',
  cheguei: 'bg-teal-100 dark:bg-teal-900/50 text-teal-800 dark:text-teal-200',
  em_andamento: 'bg-teal-100 dark:bg-teal-900/50 text-teal-800 dark:text-teal-200',
  concluida: 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200',
  cancelada: 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200',
  sem_motorista: 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200',
  agendada: 'bg-violet-100 dark:bg-violet-900/50 text-violet-800 dark:text-violet-200',
};

export function statusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return STATUS_CORRIDA[status] ?? status;
}

export function statusBadge(status: string | null | undefined): string {
  if (!status) return 'bg-muted text-muted-foreground';
  return STATUS_BADGE[status] ?? 'bg-muted text-muted-foreground';
}

/**
 * Status da operação (mob_config 'operacao_status', valor jsonb
 * {"status":"ativa"} ou {"status":"bloqueada"}). A decisão de bloquear
 * vem da Sennx Evolutia (financeiro); a Central só reflete o valor.
 * Desde a migration 0005 o valor traz origem/motivo/fatura_id/atualizado_em
 * quando a mudança veio da sincronização automática (origem "sennx").
 */
export type OperacaoStatus = 'ativa' | 'bloqueada';

export interface OperacaoStatusInfo {
  status: OperacaoStatus;
  origem?: string;
  motivo?: string;
  fatura_id?: string | null;
  atualizado_em?: string;
}

export const OPERACAO_STATUS_LABEL: Record<OperacaoStatus, string> = {
  ativa: 'Ativa',
  bloqueada: 'Bloqueada por inadimplência',
};

/** Lê o valor jsonb da chave 'operacao_status'. Sem registro, a operação é ativa. */
export function lerStatusOperacao(value: unknown): OperacaoStatus {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if ((value as { status?: unknown }).status === 'bloqueada') return 'bloqueada';
  }
  return 'ativa';
}

/** Lê o valor jsonb completo da chave 'operacao_status' (status + origem). */
export function lerStatusOperacaoInfo(value: unknown): OperacaoStatusInfo {
  const v =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    status: v.status === 'bloqueada' ? 'bloqueada' : 'ativa',
    origem: typeof v.origem === 'string' ? v.origem : undefined,
    motivo: typeof v.motivo === 'string' ? v.motivo : undefined,
    fatura_id: typeof v.fatura_id === 'string' ? v.fatura_id : null,
    atualizado_em: typeof v.atualizado_em === 'string' ? v.atualizado_em : undefined,
  };
}

/** Texto da última atualização do status ("Sennx (fatura X, dd/mm)" ou "manual"). */
export function textoAtualizacaoOperacao(info: OperacaoStatusInfo): string {
  if (info.origem === 'sennx') {
    const data = info.atualizado_em
      ? new Date(info.atualizado_em).toLocaleDateString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
        })
      : null;
    const dentro = [info.fatura_id ? `fatura ${info.fatura_id}` : null, data]
      .filter(Boolean)
      .join(', ');
    return dentro ? `Sennx (${dentro})` : 'Sennx';
  }
  return 'manual';
}

export interface PassageiroResumo {
  nome: string | null;
  telefone: string | null;
}

export interface MotoristaResumo {
  id?: string;
  nome: string | null;
  telefone?: string | null;
  carro_modelo: string | null;
  carro_cor: string | null;
  carro_placa: string | null;
  lat?: number | null;
  lng?: number | null;
  ultima_localizacao_at?: string | null;
}

export interface Corrida {
  id: string;
  passageiro_id: string | null;
  motorista_id: string | null;
  origem_texto: string;
  origem_bairro: string | null;
  origem_lat: number | null;
  origem_lng: number | null;
  destino_texto: string;
  destino_bairro: string | null;
  destino_lat: number | null;
  destino_lng: number | null;
  distancia_km: number | null;
  tempo_min: number | null;
  preco: number | null;
  status: CorridaStatus;
  canal: string | null;
  motivo_cancelamento: string | null;
  created_at: string;
  aceita_at: string | null;
  concluida_at: string | null;
  cancelada_at: string | null;
  qtd_passageiros: number | null;
  agendada_para: string | null;
  cheguei_at: string | null;
  a_caminho_at: string | null;
  em_andamento_at: string | null;
  lembrete_60_enviado: boolean | null;
  lembrete_15_enviado: boolean | null;
  mob_passageiros?: PassageiroResumo | null;
  mob_motoristas?: MotoristaResumo | null;
}

export interface Motorista {
  id: string;
  nome: string;
  telefone: string;
  cpf: string | null;
  cnh: string | null;
  carro_modelo: string | null;
  carro_cor: string | null;
  carro_placa: string | null;
  carro_ano: number | null;
  pix_chave: string | null;
  status: 'pendente' | 'aprovado' | 'bloqueado';
  online: boolean;
  bairro_base: string | null;
  lat: number | null;
  lng: number | null;
  ultima_localizacao_at: string | null;
  created_at: string;
}

/** Mostra o telefone mascarado: (XX) XXXXX-**XX — nunca o número completo. */
export function maskTelefone(telefone: string | null | undefined): string {
  if (!telefone) return '—';
  const digitos = telefone.replace(/\D/g, '');
  if (digitos.length < 4) return '(••) •••••-••' + digitos.slice(-2);
  const ddd = digitos.slice(0, 2);
  const final = digitos.slice(-2);
  return `(${ddd}) •••••-••${final}`;
}

export interface Tarifa {
  base: number;
  por_km: number;
  por_minuto: number;
  minimo: number;
  taxa_central_pct: number;
  taxa_espera: number;
  taxa_noturna_pct: number;
}

export interface Cobertura {
  /** Rótulo "Cidade/UF" (campo original, mantido por compatibilidade). */
  cidade: string;
  bairros: string[];
  /** Cadastro por CEP (Configurações → Cobertura): cidade/UF separados. */
  cidade_nome?: string;
  uf?: string;
  cep?: string;
  ibge?: string | null;
  /** De onde veio a lista de bairros (ViaCEP/IBGE/OpenStreetMap/manual). */
  bairros_fonte?: string;
}

/** WhatsApp da operação (mob_config 'whatsapp'). */
export interface WhatsappConfig {
  numero_central: string | null;
  instancia: string;
  /** true quando a instância está com estado open na Evolution (atualizado por mob-whatsapp). */
  conectado?: boolean;
  observacao?: string;
}

/** Chave Pix da empresa para recebimento (mob_config 'pagamento'). */
export interface PagamentoConfig {
  pix_chave: string | null;
  pix_recebedor: string | null;
}

/** Preço fixo por par de bairros (migration 0003, tabela mob_tarifas_bairro). */
export interface TarifaBairro {
  id: string;
  origem_bairro: string;
  destino_bairro: string;
  preco_fixo: number;
  ativa: boolean;
  created_at: string;
}

export type DespesaCategoria = 'combustivel' | 'manutencao' | 'outros';

export const DESPESA_CATEGORIAS: Record<DespesaCategoria, string> = {
  combustivel: 'Combustível',
  manutencao: 'Manutenção',
  outros: 'Outros',
};

/** Despesa de veículo (migration 0004, tabela mob_despesas_veiculo). */
export interface DespesaVeiculo {
  id: string;
  motorista_id: string;
  categoria: DespesaCategoria;
  descricao: string | null;
  valor: number;
  data: string;
  created_at: string;
  mob_motoristas?: { nome: string | null } | null;
}

/** Pagamento de corrida (migration 0001, tabela mob_pagamentos). */
export interface Pagamento {
  id: string;
  corrida_id: string;
  valor: number;
  meio: string | null;
  status: 'pendente' | 'pago';
  recebedor: string | null;
  created_at: string;
  pago_at: string | null;
}

/** Conversa de WhatsApp com passageiro (migration 0001 + 0004, tabela mob_conversas). */
export interface Conversa {
  id: string;
  passageiro_id: string | null;
  telefone: string;
  estado: Record<string, unknown>;
  status: string;
  atendimento_humano: boolean;
  created_at: string;
  updated_at: string;
}

/** Mensagem de uma conversa (migration 0001, tabela mob_mensagens). */
export interface MensagemConversa {
  id: string;
  conversa_id: string;
  direcao: 'entrada' | 'saida';
  corpo: string;
  created_at: string;
}
