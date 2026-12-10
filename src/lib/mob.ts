export type CorridaStatus =
  | 'solicitada'
  | 'aguardando_confirmacao'
  | 'despachada'
  | 'aceita'
  | 'a_caminho'
  | 'em_andamento'
  | 'concluida'
  | 'cancelada'
  | 'sem_motorista';

export const STATUS_CORRIDA: Record<string, string> = {
  solicitada: 'Solicitada',
  aguardando_confirmacao: 'Aguardando confirmação',
  despachada: 'Despachada',
  aceita: 'Aceita',
  a_caminho: 'A caminho',
  em_andamento: 'Em andamento',
  concluida: 'Concluída',
  cancelada: 'Cancelada',
  sem_motorista: 'Sem motorista',
};

export const STATUS_BADGE: Record<string, string> = {
  solicitada: 'bg-amber-100 text-amber-800',
  aguardando_confirmacao: 'bg-amber-100 text-amber-800',
  despachada: 'bg-sky-100 text-sky-800',
  aceita: 'bg-teal-100 text-teal-800',
  a_caminho: 'bg-teal-100 text-teal-800',
  em_andamento: 'bg-teal-100 text-teal-800',
  concluida: 'bg-emerald-100 text-emerald-800',
  cancelada: 'bg-red-100 text-red-800',
  sem_motorista: 'bg-red-100 text-red-800',
};

export function statusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return STATUS_CORRIDA[status] ?? status;
}

export function statusBadge(status: string | null | undefined): string {
  if (!status) return 'bg-muted text-muted-foreground';
  return STATUS_BADGE[status] ?? 'bg-muted text-muted-foreground';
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
}

export interface Cobertura {
  cidade: string;
  bairros: string[];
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
