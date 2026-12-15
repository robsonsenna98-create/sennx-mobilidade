import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeftRight,
  Ban,
  CalendarClock,
  Car,
  CarTaxiFront,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Hand,
  LayoutDashboard,
  Loader2,
  LogOut,
  MapPin,
  MessageSquare,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { supabase } from '../integrations/supabase/client';
import MapaCorrida from '../components/MapaCorrida';
import ThemeToggle from '../components/ThemeToggle';
import { usePosicaoMotorista } from '../hooks/usePosicaoMotorista';
import { cn, formatBRL, formatDateTime } from '../lib/utils';
import { buscarCidadePorCep, dedupeBairros } from '../lib/cidade';
import {
  DESPESA_CATEGORIAS,
  OPERACAO_STATUS_LABEL,
  STATUS_CORRIDA_ATIVA,
  lerStatusOperacaoInfo,
  maskTelefone,
  statusBadge,
  statusLabel,
  textoAtualizacaoOperacao,
  type Cobertura,
  type Conversa,
  type Corrida,
  type DespesaCategoria,
  type DespesaVeiculo,
  type MensagemConversa,
  type Motorista,
  type OperacaoStatusInfo,
  type PagamentoConfig,
  type Tarifa,
  type TarifaBairro,
  type WhatsappConfig,
} from '../lib/mob';

const STATUS_AO_VIVO = ['solicitada', 'despachada', 'aceita', 'a_caminho', 'cheguei', 'em_andamento'];

/** Edge function mob-whatsapp: chamada com o JWT do usuário logado (a função exige autenticação). */
const WHATSAPP_FUNCTION_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mob-whatsapp`;
const WHATSAPP_ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

const STATUS_HISTORICO = [
  'solicitada',
  'aguardando_confirmacao',
  'despachada',
  'aceita',
  'a_caminho',
  'cheguei',
  'em_andamento',
  'concluida',
  'cancelada',
  'sem_motorista',
  'agendada',
];

/** "há 15 min" / "há 2h 10min" / "há 3 dias" a partir de um ISO. */
function tempoAtras(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'agora';
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'agora mesmo';
  if (min < 60) return `há ${min} min`;
  const horas = Math.floor(min / 60);
  if (horas < 24) {
    const resto = min % 60;
    return resto ? `há ${horas}h ${resto}min` : `há ${horas}h`;
  }
  const dias = Math.floor(horas / 24);
  return `há ${dias} dia${dias > 1 ? 's' : ''}`;
}

/** Data local (AAAA-MM-DD) no fuso da central — slice de ISO é UTC e vira o dia às 21h. */
function dataLocal(isoOuData: string | Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(typeof isoOuData === 'string' ? new Date(isoOuData) : isoOuData);
}

type Aba =
  | 'dashboard'
  | 'ao-vivo'
  | 'motoristas'
  | 'clientes'
  | 'cadastro-motoristas'
  | 'historico'
  | 'aprovacao'
  | 'agendamentos'
  | 'financeiro'
  | 'controles'
  | 'config'
  | 'resumo';

const ABAS: { id: Aba; rotulo: string; icone: React.ReactNode }[] = [
  { id: 'dashboard', rotulo: 'Dashboard', icone: <LayoutDashboard className="h-4 w-4" /> },
  { id: 'ao-vivo', rotulo: 'Corridas ao vivo', icone: <CarTaxiFront className="h-4 w-4" /> },
  { id: 'motoristas', rotulo: 'Motoristas', icone: <Car className="h-4 w-4" /> },
  { id: 'clientes', rotulo: 'Clientes', icone: <Users className="h-4 w-4" /> },
  { id: 'cadastro-motoristas', rotulo: 'Cadastro de motoristas', icone: <UserPlus className="h-4 w-4" /> },
  { id: 'historico', rotulo: 'Histórico', icone: <Clock className="h-4 w-4" /> },
  { id: 'aprovacao', rotulo: 'Aprovação de motoristas', icone: <UserCheck className="h-4 w-4" /> },
  { id: 'agendamentos', rotulo: 'Agendamentos', icone: <CalendarClock className="h-4 w-4" /> },
  { id: 'financeiro', rotulo: 'Financeiro', icone: <Wallet className="h-4 w-4" /> },
  { id: 'controles', rotulo: 'Controles', icone: <MessageSquare className="h-4 w-4" /> },
  { id: 'config', rotulo: 'Configurações', icone: <Settings2 className="h-4 w-4" /> },
  { id: 'resumo', rotulo: 'Resumo do dia', icone: <RefreshCw className="h-4 w-4" /> },
];

async function buscarCorridasAoVivo(): Promise<Corrida[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      '*, mob_passageiros(nome, telefone), mob_motoristas(id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at)',
    )
    .in('status', STATUS_AO_VIVO)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarMotoristasAprovados(): Promise<Motorista[]> {
  const { data, error } = await supabase
    .from('mob_motoristas')
    .select('*')
    .eq('status', 'aprovado')
    .order('nome');
  if (error) throw error;
  return (data ?? []) as Motorista[];
}

async function buscarPendentes(): Promise<Motorista[]> {
  const { data, error } = await supabase
    .from('mob_motoristas')
    .select('*')
    .in('status', ['pendente', 'bloqueado'])
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Motorista[];
}

async function buscarHistorico(): Promise<Corrida[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      '*, mob_passageiros(nome, telefone), mob_motoristas(id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at)',
    )
    .order('created_at', { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}


interface ClienteFicha { id: string; nome: string | null; telefone: string; created_at: string; corridas: Corrida[]; }
async function buscarClientes(): Promise<ClienteFicha[]> {
  const { data, error } = await supabase.from('mob_passageiros').select('id, nome, telefone, created_at').order('created_at', { ascending: false }).limit(300);
  if (error) throw error;
  const clientes = (data ?? []) as any[];
  if (!clientes.length) return [];
  const { data: corridas, error: e2 } = await supabase.from('mob_corridas')
    .select('*, mob_motoristas(nome, carro_modelo, carro_cor, carro_placa)')
    .in('passageiro_id', clientes.map((c) => c.id)).order('created_at', { ascending: false }).limit(1000);
  if (e2) throw e2;
  return clientes.map((c) => ({ ...c, corridas: ((corridas ?? []) as any[]).filter((r) => r.passageiro_id === c.id) }));
}

async function buscarResumoDia(): Promise<Corrida[]> {
  const inicio = new Date();
  inicio.setHours(0, 0, 0, 0);
  const { data, error } = await supabase
    .from('mob_corridas')
    .select('id, status, preco, created_at')
    .gte('created_at', inicio.toISOString())
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarCorridasMes(): Promise<Corrida[]> {
  const inicio = new Date();
  inicio.setDate(1);
  inicio.setHours(0, 0, 0, 0);
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      'id, status, preco, passageiro_id, motorista_id, origem_texto, origem_bairro, destino_texto, destino_bairro, created_at, mob_passageiros(nome, telefone)',
    )
    .gte('created_at', inicio.toISOString())
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarCorridasConcluidas(): Promise<Corrida[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      '*, mob_passageiros(nome, telefone), mob_motoristas(id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at)',
    )
    .eq('status', 'concluida')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarDespesas(): Promise<DespesaVeiculo[]> {
  const { data, error } = await supabase
    .from('mob_despesas_veiculo')
    .select('*, mob_motoristas(nome)')
    .order('data', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return (data ?? []) as unknown as DespesaVeiculo[];
}

async function buscarConversas(): Promise<Conversa[]> {
  const { data, error } = await supabase
    .from('mob_conversas')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as Conversa[];
}

async function buscarMensagensRecentes(): Promise<MensagemConversa[]> {
  const { data, error } = await supabase
    .from('mob_mensagens')
    .select('id, conversa_id, direcao, corpo, created_at')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return (data ?? []) as MensagemConversa[];
}

async function buscarMensagensConversa(conversaId: string): Promise<MensagemConversa[]> {
  const { data, error } = await supabase
    .from('mob_mensagens')
    .select('id, conversa_id, direcao, corpo, created_at')
    .eq('conversa_id', conversaId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw error;
  return (data ?? []) as MensagemConversa[];
}

async function buscarAgendadas(): Promise<Corrida[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      '*, mob_passageiros(nome, telefone), mob_motoristas(id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at)',
    )
    .eq('status', 'agendada')
    .order('agendada_para', { ascending: true })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarEvaPausada(): Promise<boolean> {
  const { data, error } = await supabase
    .from('mob_config')
    .select('value')
    .eq('key', 'eva_pausada')
    .maybeSingle();
  if (error) throw error;
  return data?.value === true;
}

/** Status da operação (mob_config 'operacao_status', com origem/motivo/fatura). */
async function buscarOperacaoStatus(): Promise<OperacaoStatusInfo> {
  const { data, error } = await supabase
    .from('mob_config')
    .select('value')
    .eq('key', 'operacao_status')
    .maybeSingle();
  if (error) throw error;
  return lerStatusOperacaoInfo(data?.value);
}

async function buscarCorridasMotorista(motoristaId: string): Promise<Corrida[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select(
      '*, mob_passageiros(nome, telefone), mob_motoristas(id, nome, carro_modelo, carro_cor, carro_placa, lat, lng, ultima_localizacao_at)',
    )
    .eq('motorista_id', motoristaId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as unknown as Corrida[];
}

async function buscarTodosMotoristas(): Promise<Motorista[]> {
  const { data, error } = await supabase
    .from('mob_motoristas')
    .select('*')
    .order('nome');
  if (error) throw error;
  return (data ?? []) as Motorista[];
}

async function buscarTarifasBairro(): Promise<TarifaBairro[]> {
  const { data, error } = await supabase
    .from('mob_tarifas_bairro')
    .select('*')
    .order('origem_bairro')
    .order('destino_bairro');
  if (error) throw error;
  return (data ?? []) as TarifaBairro[];
}

async function buscarBairrosUsados(): Promise<string[]> {
  const { data, error } = await supabase
    .from('mob_corridas')
    .select('origem_bairro, destino_bairro')
    .limit(500);
  if (error) throw error;
  const bairros = new Set<string>();
  for (const r of data ?? []) {
    if (r.origem_bairro) bairros.add(r.origem_bairro);
    if (r.destino_bairro) bairros.add(r.destino_bairro);
  }
  return [...bairros].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

async function buscarConfig(): Promise<{
  tarifa: Tarifa;
  cobertura: Cobertura;
  appUrl: string;
  whatsapp: WhatsappConfig;
  pagamento: PagamentoConfig;
}> {
  const { data, error } = await supabase
    .from('mob_config')
    .select('key, value')
    .in('key', ['tarifa', 'cobertura', 'app_url', 'whatsapp', 'pagamento']);
  if (error) throw error;
  const tarifa =
    (data?.find((r) => r.key === 'tarifa')?.value as Tarifa | undefined) ??
    ({
      base: 6,
      por_km: 2.5,
      por_minuto: 0.5,
      minimo: 8,
      taxa_central_pct: 0,
      taxa_espera: 0,
      taxa_noturna_pct: 0,
    } as Tarifa);
  const coberturaBruta =
    (data?.find((r) => r.key === 'cobertura')?.value as Cobertura | undefined) ??
    ({ cidade: 'Marataízes/ES', bairros: [] } as Cobertura);
  // Cadastro antigo só tinha "Cidade/UF" junto: separa para os campos novos.
  const partesCidade = String(coberturaBruta.cidade ?? '').split('/');
  const cobertura: Cobertura = {
    ...coberturaBruta,
    bairros: coberturaBruta.bairros ?? [],
    cidade_nome:
      coberturaBruta.cidade_nome ?? (partesCidade[0]?.trim() || undefined),
    uf:
      coberturaBruta.uf ??
      (partesCidade[1]?.trim().toUpperCase() || undefined),
  };
  const appUrl =
    (data?.find((r) => r.key === 'app_url')?.value as string | undefined) ?? '';
  const whatsapp =
    (data?.find((r) => r.key === 'whatsapp')?.value as WhatsappConfig | undefined) ??
    ({ numero_central: null, instancia: 'sennx-mobilidade' } as WhatsappConfig);
  const pagamento =
    (data?.find((r) => r.key === 'pagamento')?.value as PagamentoConfig | undefined) ??
    ({ pix_chave: null, pix_recebedor: null } as PagamentoConfig);
  return { tarifa, cobertura, appUrl, whatsapp, pagamento };
}

function CartaoCorrida({
  corrida,
  onCancelar,
  cancelando,
  onRedistribuir,
  despachoBloqueado,
}: {
  corrida: Corrida;
  onCancelar?: (corrida: Corrida) => void;
  cancelando?: boolean;
  onRedistribuir?: (corrida: Corrida) => void;
  /** Operação bloqueada por inadimplência: o despacho fica suspenso. */
  despachoBloqueado?: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const [mapaAberto, setMapaAberto] = useState(false);
  const passageiro = corrida.mob_passageiros;
  const motorista = corrida.mob_motoristas;
  const temGpsMotorista = STATUS_CORRIDA_ATIVA.includes(corrida.status);
  // Posição ao vivo do motorista (Realtime + polling de 10s), só com o mapa aberto.
  const posicaoAoVivo = usePosicaoMotorista(
    corrida.motorista_id,
    mapaAberto && temGpsMotorista,
  );
  const motoristaLat = posicaoAoVivo.lat ?? motorista?.lat ?? null;
  const motoristaLng = posicaoAoVivo.lng ?? motorista?.lng ?? null;
  const mostrarBotaoMapa =
    temGpsMotorista && motoristaLat != null && motoristaLng != null;
  return (
    <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-xs font-medium',
                statusBadge(corrida.status),
              )}
            >
              {statusLabel(corrida.status)}
            </span>
            <span className="text-xs text-muted-foreground">
              {formatDateTime(corrida.created_at)}
            </span>
          </div>
          <p className="mt-2 text-sm font-medium">
            {passageiro?.nome ?? 'Passageiro'} ·{' '}
            <span className="text-muted-foreground">{passageiro?.telefone ?? '—'}</span>
          </p>
          <p className="mt-1 flex items-start gap-1.5 text-sm">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              {corrida.origem_texto}
              {corrida.origem_bairro ? ` (${corrida.origem_bairro})` : ''}
            </span>
          </p>
          <p className="mt-1 flex items-start gap-1.5 text-sm">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <span>
              {corrida.destino_texto}
              {corrida.destino_bairro ? ` (${corrida.destino_bairro})` : ''}
            </span>
          </p>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold text-primary">{formatBRL(corrida.preco)}</p>
          <p className="text-xs text-muted-foreground">
            {corrida.distancia_km != null ? `${Number(corrida.distancia_km).toFixed(1)} km` : '—'}
            {corrida.tempo_min != null ? ` · ${corrida.tempo_min} min` : ''}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Motorista:{' '}
            {motorista?.nome
              ? `${motorista.nome}${
                  motorista.carro_modelo ? ` — ${motorista.carro_modelo}` : ''
                }${motorista.carro_placa ? ` (${motorista.carro_placa})` : ''}`
              : 'ainda não atribuído'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Passageiros: {corrida.qtd_passageiros ?? 1}
            {corrida.agendada_para
              ? ` · Agendada para ${formatDateTime(corrida.agendada_para)}`
              : ''}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setAberto((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent"
        >
          Ver detalhes
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', aberto && 'rotate-180')} />
        </button>
        {mostrarBotaoMapa && (
          <button
            type="button"
            onClick={() => setMapaAberto((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent"
          >
            <MapPin className="h-3.5 w-3.5" />
            {mapaAberto ? 'Fechar mapa' : 'Ver no mapa'}
          </button>
        )}
        {onRedistribuir && !['concluida', 'cancelada'].includes(corrida.status) && (
          <button
            type="button"
            disabled={despachoBloqueado}
            title={
              despachoBloqueado
                ? 'Despacho suspenso — operação bloqueada por inadimplência.'
                : undefined
            }
            onClick={() => onRedistribuir(corrida)}
            className="inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent disabled:opacity-60"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            Redistribuir
          </button>
        )}
        {onCancelar && (
          <button
            type="button"
            disabled={cancelando}
            onClick={() => onCancelar(corrida)}
            className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-60"
          >
            {cancelando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
            Cancelar
          </button>
        )}
      </div>

      {mapaAberto && mostrarBotaoMapa && (
        <div className="mt-3">
          <MapaCorrida
            origem={
              corrida.origem_lat != null && corrida.origem_lng != null
                ? {
                    lat: corrida.origem_lat,
                    lng: corrida.origem_lng,
                    texto: corrida.origem_texto,
                  }
                : null
            }
            destino={
              corrida.destino_lat != null && corrida.destino_lng != null
                ? {
                    lat: corrida.destino_lat,
                    lng: corrida.destino_lng,
                    texto: corrida.destino_texto,
                  }
                : null
            }
            motorista={{
              lat: motoristaLat as number,
              lng: motoristaLng as number,
              nome: motorista?.nome,
              carro: [motorista?.carro_modelo, motorista?.carro_cor, motorista?.carro_placa]
                .filter(Boolean)
                .join(' · '),
            }}
            altura="280px"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Posição ao vivo
            {posicaoAoVivo.fonte === 'tempo-real' ? ' (tempo real)' : ' (atualizada a cada 10s)'}
            {posicaoAoVivo.ultima_localizacao_at
              ? ` · última atualização ${formatDateTime(posicaoAoVivo.ultima_localizacao_at)}`
              : motorista?.ultima_localizacao_at
                ? ` · última atualização ${formatDateTime(motorista.ultima_localizacao_at)}`
                : ''}
          </p>
        </div>
      )}

      {aberto && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-muted-foreground">ID</dt>
            <dd className="break-all font-mono">{corrida.id}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Canal</dt>
            <dd>{corrida.canal ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Aceita em</dt>
            <dd>{formatDateTime(corrida.aceita_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Concluída em</dt>
            <dd>{formatDateTime(corrida.concluida_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Cancelada em</dt>
            <dd>{formatDateTime(corrida.cancelada_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Passageiros</dt>
            <dd>{corrida.qtd_passageiros ?? 1}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Agendada para</dt>
            <dd>{formatDateTime(corrida.agendada_para)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">A caminho em</dt>
            <dd>{formatDateTime(corrida.a_caminho_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Em andamento em</dt>
            <dd>{formatDateTime(corrida.em_andamento_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Chegou ao embarque</dt>
            <dd>{formatDateTime(corrida.cheguei_at)}</dd>
          </div>
          <div className="col-span-2 sm:col-span-3">
            <dt className="text-muted-foreground">Motivo do cancelamento</dt>
            <dd>{corrida.motivo_cancelamento ?? '—'}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

export default function Central() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [aba, setAba] = useState<Aba>('dashboard');
  const [autenticado, setAutenticado] = useState<boolean | null>(null);
  const [emailUsuario, setEmailUsuario] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [erroGeral, setErroGeral] = useState<string | null>(null);

  // Detalhe do motorista (aba Motoristas): id do motorista selecionado.
  const [motoristaDetalheId, setMotoristaDetalheId] = useState<string | null>(null);
  // Controles: conversa aberta e corrida em redistribuição.
  const [conversaAbertaId, setConversaAbertaId] = useState<string | null>(null);
  const [redistribuirCorrida, setRedistribuirCorrida] = useState<Corrida | null>(null);
  const [redistribuirMotoristaId, setRedistribuirMotoristaId] = useState('');
  // Financeiro: formulário de nova despesa de veículo.
  const [despesaForm, setDespesaForm] = useState({
    motorista_id: '',
    categoria: 'combustivel' as DespesaCategoria,
    descricao: '',
    valor: '',
    data: new Date().toISOString().slice(0, 10),
  });

  // Guarda de login: sem sessão, volta para /login.
  useEffect(() => {
    let ativo = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!ativo) return;
        if (!data.session) {
          navigate('/login', { replace: true });
        } else {
          setEmailUsuario(data.session.user.email ?? null);
          setAutenticado(true);
        }
      })
      .catch(() => {
        if (ativo) navigate('/login', { replace: true });
      });
    const { data: listener } = supabase.auth.onAuthStateChange((_evento, sessao) => {
      if (!sessao) navigate('/login', { replace: true });
    });
    return () => {
      ativo = false;
      listener.subscription.unsubscribe();
    };
  }, [navigate]);

  const aoVivo = useQuery({
    queryKey: ['mob-corridas-ao-vivo'],
    queryFn: buscarCorridasAoVivo,
    refetchInterval: 15_000,
    enabled: autenticado === true,
  });
  const online = useQuery({
    queryKey: ['mob-motoristas-online'],
    queryFn: buscarMotoristasAprovados,
    refetchInterval: 15_000,
    enabled: autenticado === true,
  });
  const pendentes = useQuery({
    queryKey: ['mob-motoristas-pendentes'],
    queryFn: buscarPendentes,
    enabled: autenticado === true,
  });
  const historico = useQuery({
    queryKey: ['mob-corridas-historico'],
    queryFn: buscarHistorico,
    enabled: autenticado === true && aba === 'historico',
  });
  const clientes = useQuery({
    queryKey: ['mob-clientes'],
    queryFn: buscarClientes,
    enabled: autenticado === true && aba === 'clientes',
  });
  const [clienteAbertoId, setClienteAbertoId] = useState<string | null>(null);
  const resumo = useQuery({
    queryKey: ['mob-resumo-dia'],
    queryFn: buscarResumoDia,
    refetchInterval: 30_000,
    enabled: autenticado === true && aba === 'resumo',
  });
  const config = useQuery({
    queryKey: ['mob-config'],
    queryFn: buscarConfig,
    enabled:
      autenticado === true &&
      ['config', 'cadastro-motoristas', 'financeiro', 'motoristas', 'dashboard'].includes(aba),
  });
  const todosMotoristas = useQuery({
    queryKey: ['mob-motoristas-todos'],
    queryFn: buscarTodosMotoristas,
    enabled:
      autenticado === true && (aba === 'cadastro-motoristas' || aba === 'dashboard'),
  });
  const dashboardCorridas = useQuery({
    queryKey: ['mob-dashboard-corridas'],
    queryFn: buscarCorridasMes,
    refetchInterval: 30_000,
    enabled: autenticado === true && aba === 'dashboard',
  });
  const financeiroCorridas = useQuery({
    queryKey: ['mob-corridas-concluidas'],
    queryFn: buscarCorridasConcluidas,
    enabled: autenticado === true && aba === 'financeiro',
  });
  const despesas = useQuery({
    queryKey: ['mob-despesas-veiculo'],
    queryFn: buscarDespesas,
    enabled: autenticado === true && aba === 'financeiro',
  });
  const motoristasFinanceiro = useQuery({
    queryKey: ['mob-motoristas-financeiro'],
    queryFn: buscarTodosMotoristas,
    enabled: autenticado === true && aba === 'financeiro',
  });
  const conversas = useQuery({
    queryKey: ['mob-conversas'],
    queryFn: buscarConversas,
    refetchInterval: 15_000,
    enabled: autenticado === true && aba === 'controles',
  });
  const mensagensRecentes = useQuery({
    queryKey: ['mob-mensagens-recentes'],
    queryFn: buscarMensagensRecentes,
    refetchInterval: 15_000,
    enabled: autenticado === true && aba === 'controles',
  });
  const mensagensConversa = useQuery({
    queryKey: ['mob-mensagens-conversa', conversaAbertaId],
    queryFn: () => buscarMensagensConversa(conversaAbertaId as string),
    enabled: autenticado === true && aba === 'controles' && conversaAbertaId !== null,
  });
  const agendadas = useQuery({
    queryKey: ['mob-corridas-agendadas'],
    queryFn: buscarAgendadas,
    refetchInterval: 30_000,
    enabled: autenticado === true && aba === 'agendamentos',
  });
  const evaPausada = useQuery({
    queryKey: ['mob-eva-pausada'],
    queryFn: buscarEvaPausada,
    enabled: autenticado === true && aba === 'controles',
  });
  // Status da operação: vale para todas as abas (o banner fica no topo da Central).
  const operacaoStatus = useQuery({
    queryKey: ['mob-operacao-status'],
    queryFn: buscarOperacaoStatus,
    refetchInterval: 30_000,
    enabled: autenticado === true,
  });
  const operacaoBloqueada = operacaoStatus.data?.status === 'bloqueada';
  const corridasMotorista = useQuery({
    queryKey: ['mob-corridas-motorista', motoristaDetalheId],
    queryFn: () => buscarCorridasMotorista(motoristaDetalheId as string),
    enabled:
      autenticado === true && aba === 'motoristas' && motoristaDetalheId !== null,
  });
  const tarifasBairro = useQuery({
    queryKey: ['mob-tarifas-bairro'],
    queryFn: buscarTarifasBairro,
    enabled: autenticado === true && (aba === 'config' || aba === 'dashboard'),
  });
  const bairrosUsados = useQuery({
    queryKey: ['mob-bairros-usados'],
    queryFn: buscarBairrosUsados,
    enabled: autenticado === true && (aba === 'config' || aba === 'cadastro-motoristas'),
  });

  const cancelar = useMutation({
    mutationFn: async ({ id, motivo }: { id: string; motivo: string }) => {
      // Direto nas tabelas (RLS authenticated): a RPC mob_cancelar_corrida
      // devolve ok:false quando não há despacho 'enviado' (o FOUND dela é
      // do update em mob_despachos), mesmo tendo cancelado a corrida.
      const { data, error } = await supabase
        .from('mob_corridas')
        .update({
          status: 'cancelada',
          motivo_cancelamento: motivo,
          cancelada_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .not('status', 'in', '("concluida","cancelada")')
        .select('id');
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error('Corrida não encontrada ou já finalizada/cancelada.');
      }
      await supabase
        .from('mob_despachos')
        .update({ status: 'expirado', respondido_at: new Date().toISOString() })
        .eq('corrida_id', id)
        .eq('status', 'enviado');
    },
    onSuccess: () => {
      setAviso('Corrida cancelada.');
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-ao-vivo'] });
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-historico'] });
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-agendadas'] });
      queryClient.invalidateQueries({ queryKey: ['mob-dashboard-corridas'] });
      queryClient.invalidateQueries({ queryKey: ['mob-resumo-dia'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const redistribuir = useMutation({
    mutationFn: async ({ id, motoristaId }: { id: string; motoristaId: string | null }) => {
      const { data, error } = await supabase.rpc('mob_redistribuir_corrida', {
        p_corrida_id: id,
        p_motorista_id: motoristaId,
      });
      if (error) throw error;
      const resultado = (data ?? {}) as {
        ok?: boolean;
        erro?: string;
        despacho_id?: string;
        despacho_aceito?: boolean;
        motorista_id?: string;
      };
      if (resultado.ok === false) {
        throw new Error(resultado.erro ?? 'Não foi possível redistribuir a corrida.');
      }
      // A RPC só cria o despacho/enfileira mensagens: sem chamar o
      // mob-dispatch/mob-sender o motorista nunca era avisado no WhatsApp.
      if (resultado.despacho_id && resultado.despacho_aceito) {
        // Migration 0010: RPC já criou o despacho aceito e enfileirou o
        // link; só drenar a fila.
        await supabase.functions.invoke('mob-sender', { body: {} }).catch(() => null);
      } else if (resultado.despacho_id) {
        const { error: erroDispatch } = await supabase.functions.invoke('mob-dispatch', {
          body: { corrida_id: id, despacho_id: resultado.despacho_id },
        });
        if (erroDispatch) {
          throw new Error(
            'Corrida redistribuída, mas o aviso ao motorista falhou. Tente redistribuir de novo.',
          );
        }
      } else if (motoristaId) {
        // Atribuição direta: a RPC não cria despacho, então o motorista
        // ficava sem o link Aceitar/Recusar/a caminho/finalizar. Cria o
        // despacho já aceito e enfileira a mensagem com o link da tela dele.
        const { data: despacho, error: erroDespacho } = await supabase
          .from('mob_despachos')
          .insert({
            corrida_id: id,
            motorista_id: motoristaId,
            status: 'aceito',
            respondido_at: new Date().toISOString(),
          })
          .select('token')
          .single();
        const { data: motorista } = await supabase
          .from('mob_motoristas')
          .select('nome, telefone')
          .eq('id', motoristaId)
          .maybeSingle();
        if (!erroDespacho && despacho?.token && motorista?.telefone) {
          await supabase.from('mob_fila_envio').insert({
            telefone_destino: motorista.telefone,
            corpo:
              `🚗 Você foi designado para uma corrida pela central. ` +
              `Abra o link para ver os detalhes e usar os botões A caminho/Cheguei/Finalizar: ` +
              `${window.location.origin}/motorista?token=${despacho.token}`,
            tipo: 'texto',
            corrida_id: id,
            status: 'pendente',
          });
        }
        await supabase.functions.invoke('mob-sender', { body: {} }).catch(() => null);
      }
    },
    onSuccess: () => {
      setAviso('Corrida redistribuída.');
      setRedistribuirCorrida(null);
      setRedistribuirMotoristaId('');
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-ao-vivo'] });
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-historico'] });
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-agendadas'] });
      queryClient.invalidateQueries({ queryKey: ['mob-resumo-dia'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const salvarDespesa = useMutation({
    mutationFn: async (dados: {
      motorista_id: string;
      categoria: DespesaCategoria;
      descricao: string | null;
      valor: number;
      data: string;
    }) => {
      const { error } = await supabase.from('mob_despesas_veiculo').insert(dados);
      if (error) throw error;
    },
    onSuccess: () => {
      setAviso('Despesa registrada.');
      setDespesaForm((f) => ({ ...f, descricao: '', valor: '' }));
      queryClient.invalidateQueries({ queryKey: ['mob-despesas-veiculo'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const excluirDespesa = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('mob_despesas_veiculo').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      setAviso('Despesa excluída.');
      queryClient.invalidateQueries({ queryKey: ['mob-despesas-veiculo'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const alternarEva = useMutation({
    mutationFn: async (pausada: boolean) => {
      const { error } = await supabase
        .from('mob_config')
        .upsert({ key: 'eva_pausada', value: pausada });
      if (error) throw error;
    },
    onSuccess: (_d, pausada) => {
      setAviso(pausada ? 'Eva pausada. As conversas aguardam o operador.' : 'Eva retomada.');
      queryClient.invalidateQueries({ queryKey: ['mob-eva-pausada'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const assumirConversa = useMutation({
    mutationFn: async ({ id, humano }: { id: string; humano: boolean }) => {
      const { error } = await supabase
        .from('mob_conversas')
        .update({ atendimento_humano: humano })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: (_d, vars) => {
      setAviso(
        vars.humano
          ? 'Conversa assumida pelo operador. A Eva não responde mais nela.'
          : 'Conversa devolvida à Eva.',
      );
      queryClient.invalidateQueries({ queryKey: ['mob-conversas'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const mudarStatusMotorista = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'aprovado' | 'bloqueado' }) => {
      const { error } = await supabase
        .from('mob_motoristas')
        .update(status === 'bloqueado' ? { status, online: false } : { status })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: (_d, vars) => {
      setAviso(
        vars.status === 'aprovado'
          ? 'Motorista aprovado.'
          : 'Motorista bloqueado.',
      );
      queryClient.invalidateQueries({ queryKey: ['mob-motoristas-pendentes'] });
      queryClient.invalidateQueries({ queryKey: ['mob-motoristas-online'] });
      queryClient.invalidateQueries({ queryKey: ['mob-motoristas-todos'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  // Cadastro de motorista feito pela própria central: já entra aprovado,
  // pronto para receber corridas no WhatsApp cadastrado.
  const cadastrarMotorista = useMutation({
    mutationFn: async (dados: {
      nome: string;
      telefone: string;
      cpf: string | null;
      cnh: string | null;
      carro_modelo: string;
      carro_cor: string | null;
      carro_placa: string;
      bairro_base: string;
    }) => {
      const { error } = await supabase.from('mob_motoristas').insert({
        ...dados,
        status: 'aprovado',
        online: false,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      setAviso('Motorista cadastrado e aprovado. Ele já pode receber corridas no WhatsApp.');
      setMotoristaForm(MOTORISTA_INICIAL);
      queryClient.invalidateQueries({ queryKey: ['mob-motoristas-todos'] });
      queryClient.invalidateQueries({ queryKey: ['mob-motoristas-online'] });
    },
    onError: (e: { code?: string; message: string }) => {
      if (e.code === '23505') {
        setErroGeral('Este telefone já está cadastrado.');
      } else {
        setErroGeral(e.message);
      }
    },
  });

  const salvarTarifaBairro = useMutation({    mutationFn: async (dados: {
      id: string | null;
      origem_bairro: string;
      destino_bairro: string;
      preco_fixo: number;
    }) => {
      if (dados.id) {
        const { error } = await supabase
          .from('mob_tarifas_bairro')
          .update({
            origem_bairro: dados.origem_bairro,
            destino_bairro: dados.destino_bairro,
            preco_fixo: dados.preco_fixo,
          })
          .eq('id', dados.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('mob_tarifas_bairro').insert({
          origem_bairro: dados.origem_bairro,
          destino_bairro: dados.destino_bairro,
          preco_fixo: dados.preco_fixo,
          ativa: true,
        });
        if (error) throw error;
      }
    },
    onSuccess: (_d, vars) => {
      setAviso(vars.id ? 'Tarifa atualizada.' : 'Tarifa cadastrada.');
      setTarifaBairroForm(TARIFA_BAIRRO_INICIAL);
      setTarifaEditandoId(null);
      queryClient.invalidateQueries({ queryKey: ['mob-tarifas-bairro'] });
    },
    onError: (e: { code?: string; message: string }) => {
      if (e.code === '23505') {
        setErroGeral('Já existe uma tarifa para esse par de bairros. Edite a existente.');
      } else {
        setErroGeral(e.message);
      }
    },
  });

  const alternarTarifaBairro = useMutation({
    mutationFn: async ({ id, ativa }: { id: string; ativa: boolean }) => {
      const { error } = await supabase
        .from('mob_tarifas_bairro')
        .update({ ativa })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: (_d, vars) => {
      setAviso(vars.ativa ? 'Tarifa ativada.' : 'Tarifa desativada.');
      queryClient.invalidateQueries({ queryKey: ['mob-tarifas-bairro'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const excluirTarifaBairro = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('mob_tarifas_bairro').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      setAviso('Tarifa excluída.');
      queryClient.invalidateQueries({ queryKey: ['mob-tarifas-bairro'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  async function sair() {
    await supabase.auth.signOut();
    navigate('/login', { replace: true });
  }

  // --- Histórico: filtros ---
  const [busca, setBusca] = useState('');
  const [filtroStatus, setFiltroStatus] = useState('');
  const [dataInicio, setDataInicio] = useState('');
  const [dataFim, setDataFim] = useState('');

  const historicoFiltrado = useMemo(() => {
    const lista = historico.data ?? [];
    const termo = busca.trim().toLowerCase();
    return lista.filter((c) => {
      if (filtroStatus && c.status !== filtroStatus) return false;
      if (dataInicio && dataLocal(c.created_at) < dataInicio) return false;
      if (dataFim && dataLocal(c.created_at) > dataFim) return false;
      if (termo) {
        const alvo = [
          c.mob_passageiros?.nome ?? '',
          c.mob_passageiros?.telefone ?? '',
          c.origem_texto,
          c.destino_texto,
          c.origem_bairro ?? '',
          c.destino_bairro ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!alvo.includes(termo)) return false;
      }
      return true;
    });
  }, [historico.data, busca, filtroStatus, dataInicio, dataFim]);

  // --- Resumo do dia ---
  const resumoDia = useMemo(() => {
    const lista = resumo.data ?? [];
    const concluidas = lista.filter((c) => c.status === 'concluida');
    const canceladas = lista.filter((c) => c.status === 'cancelada');
    const valorTotal = concluidas.reduce((s, c) => s + Number(c.preco ?? 0), 0);
    return {
      total: lista.length,
      concluidas: concluidas.length,
      canceladas: canceladas.length,
      valorTotal,
    };
  }, [resumo.data]);

  // --- Dashboard (layout do mockup aprovado: KPIs, corridas recentes,
  // motoristas, preços por bairro e mapa ao vivo — tudo com dados vivos) ---
  const dashboard = useMemo(() => {
    const lista = dashboardCorridas.data ?? [];
    const agora = new Date();
    const hoje = dataLocal(agora);
    const ontem = dataLocal(new Date(agora.getTime() - 24 * 60 * 60 * 1000));
    const duasHorasAtras = agora.getTime() - 2 * 60 * 60 * 1000;
    const doDia = lista.filter((c) => dataLocal(c.created_at) === hoje);
    const concluidasDia = doDia.filter((c) => c.status === 'concluida');
    const concluidasOntem = lista.filter(
      (c) => c.status === 'concluida' && dataLocal(c.created_at) === ontem,
    );
    const emAndamento = doDia.filter((c) => STATUS_CORRIDA_ATIVA.includes(c.status));
    const soma = (arr: Corrida[]) => arr.reduce((s, c) => s + Number(c.preco ?? 0), 0);
    const faturamentoDia = soma(concluidasDia);
    const faturamentoOntem = soma(concluidasOntem);
    return {
      corridasDia: doDia.length,
      corridasUltimas2h: lista.filter(
        (c) => new Date(c.created_at).getTime() >= duasHorasAtras,
      ).length,
      emAndamento: emAndamento.length,
      faturamentoDia,
      variacaoReceitaPct:
        faturamentoOntem > 0
          ? Math.round(((faturamentoDia - faturamentoOntem) / faturamentoOntem) * 100)
          : null,
      recentes: lista.slice(0, 5),
    };
  }, [dashboardCorridas.data]);

  const tarifasDashboard = useMemo(
    () => (tarifasBairro.data ?? []).filter((t) => t.ativa).slice(0, 6),
    [tarifasBairro.data],
  );

  // Rota em andamento para o mapa ao vivo: primeira corrida ativa com
  // origem e destino georreferenciados.
  const rotaAoVivo = useMemo(() => {
    const corrida = (aoVivo.data ?? []).find(
      (c) =>
        STATUS_CORRIDA_ATIVA.includes(c.status) &&
        c.origem_lat != null &&
        c.origem_lng != null &&
        c.destino_lat != null &&
        c.destino_lng != null,
    );
    return corrida ?? null;
  }, [aoVivo.data]);

  const motoristasMapaDashboard = useMemo(
    () =>
      (online.data ?? [])
        .filter((m) => m.lat != null && m.lng != null)
        .map((m) => ({
          lat: m.lat as number,
          lng: m.lng as number,
          nome: m.nome,
          carro: [m.carro_modelo, m.carro_cor, m.carro_placa].filter(Boolean).join(' · '),
        })),
    [online.data],
  );

  // --- Financeiro ---
  const financeiro = useMemo(() => {
    const concluidas = financeiroCorridas.data ?? [];
    const taxaPct = Number(config.data?.tarifa.taxa_central_pct ?? 0);
    const hoje = new Date();
    const hojeStr = dataLocal(hoje);
    const semanaStr = dataLocal(new Date(hoje.getTime() - 6 * 24 * 60 * 60 * 1000));
    const mesStr = hojeStr.slice(0, 7);
    const soma = (arr: Corrida[]) => arr.reduce((s, c) => s + Number(c.preco ?? 0), 0);
    const doDia = concluidas.filter((c) => dataLocal(c.created_at) === hojeStr);
    const daSemana = concluidas.filter((c) => dataLocal(c.created_at) >= semanaStr);
    const doMes = concluidas.filter((c) => dataLocal(c.created_at).slice(0, 7) === mesStr);
    const porMotorista = new Map<string, { nome: string; total: number; corridas: number }>();
    for (const c of doMes) {
      const id = c.motorista_id ?? 'sem-motorista';
      const atual = porMotorista.get(id) ?? {
        nome: c.mob_motoristas?.nome ?? 'Sem motorista',
        total: 0,
        corridas: 0,
      };
      atual.total += Number(c.preco ?? 0);
      atual.corridas += 1;
      porMotorista.set(id, atual);
    }
    const receitaMes = soma(doMes);
    const despesasMes = (despesas.data ?? [])
      .filter((d) => d.data.slice(0, 7) === mesStr)
      .reduce((s, d) => s + Number(d.valor ?? 0), 0);
    const despesasTotal = (despesas.data ?? []).reduce(
      (s, d) => s + Number(d.valor ?? 0),
      0,
    );
    const aPagarTotalMes = receitaMes * (1 - taxaPct / 100);
    return {
      taxaPct,
      totalDia: soma(doDia),
      totalSemana: soma(daSemana),
      totalMes: receitaMes,
      porMotorista: [...porMotorista.entries()].map(([id, v]) => ({
        id,
        nome: v.nome,
        corridas: v.corridas,
        receita: v.total,
        aReceber: v.total * (1 - taxaPct / 100),
      })),
      despesasMes,
      despesasTotal,
      aPagarTotalMes,
      lucroLiquidoMes: receitaMes - despesasMes - aPagarTotalMes,
    };
  }, [financeiroCorridas.data, despesas.data, config.data]);

  function submitDespesa(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    setAviso(null);
    const valor = Number(despesaForm.valor.replace(',', '.'));
    if (!despesaForm.motorista_id) {
      setErroGeral('Escolha o motorista (dono do veículo).');
      return;
    }
    if (!Number.isFinite(valor) || valor <= 0) {
      setErroGeral('Informe um valor maior que zero.');
      return;
    }
    if (!despesaForm.data) {
      setErroGeral('Informe a data da despesa.');
      return;
    }
    salvarDespesa.mutate({
      motorista_id: despesaForm.motorista_id,
      categoria: despesaForm.categoria,
      descricao: despesaForm.descricao.trim() || null,
      valor: Math.round(valor * 100) / 100,
      data: despesaForm.data,
    });
  }

  // --- Agendamentos: alertas de conflito ---
  const conflitosAgendamento = useMemo(() => {
    const lista = agendadas.data ?? [];
    const motoristasLivres = online.data?.length ?? 0;
    const avisos: string[] = [];
    const porJanela = new Map<string, Corrida[]>();
    for (const c of lista) {
      if (!c.agendada_para) continue;
      const inicio = new Date(c.agendada_para);
      inicio.setMinutes(0, 0, 0);
      const chave = inicio.toISOString();
      const arr = porJanela.get(chave) ?? [];
      arr.push(c);
      porJanela.set(chave, arr);
    }
    for (const [chave, corridas] of porJanela) {
      const hora = formatDateTime(chave);
      if (corridas.length > motoristasLivres) {
        avisos.push(
          `${corridas.length} corrida(s) agendada(s) por volta das ${hora} para apenas ${motoristasLivres} motorista(s) aprovado(s) disponível(is) — avise a central: pode faltar motorista.`,
        );
      }
      const porMotorista = new Map<string, number>();
      for (const c of corridas) {
        if (!c.motorista_id) continue;
        porMotorista.set(c.motorista_id, (porMotorista.get(c.motorista_id) ?? 0) + 1);
      }
      for (const [motoristaId, qtd] of porMotorista) {
        if (qtd > 1) {
          const nome =
            corridas.find((c) => c.motorista_id === motoristaId)?.mob_motoristas?.nome ??
            'motorista';
          avisos.push(
            `${nome} tem ${qtd} corridas agendadas no mesmo horário (${hora}) — conflito: redistribua uma delas.`,
          );
        }
      }
    }
    return avisos;
  }, [agendadas.data, online.data]);

  // --- Controles: última mensagem de cada conversa ---
  const ultimaMensagemPorConversa = useMemo(() => {
    const mapa = new Map<string, MensagemConversa>();
    for (const m of mensagensRecentes.data ?? []) {
      if (!mapa.has(m.conversa_id)) mapa.set(m.conversa_id, m);
    }
    return mapa;
  }, [mensagensRecentes.data]);

  // --- Detalhe do motorista ---
  const motoristaDetalhe = useMemo(() => {
    const lista = corridasMotorista.data ?? [];
    const concluidas = lista.filter((c) => c.status === 'concluida');
    const receita = concluidas.reduce((s, c) => s + Number(c.preco ?? 0), 0);
    const taxaPct = Number(config.data?.tarifa.taxa_central_pct ?? 0);
    return {
      total: lista.length,
      concluidas: concluidas.length,
      receita,
      aReceber: receita * (1 - taxaPct / 100),
      taxaPct,
    };
  }, [corridasMotorista.data, config.data]);

  // --- Configurações: formulário ---
  const [tarifaForm, setTarifaForm] = useState<Tarifa | null>(null);
  const [coberturaForm, setCoberturaForm] = useState<Cobertura | null>(null);
  const [bairrosTexto, setBairrosTexto] = useState('');
  // Cadastro de cidade por CEP (Configurações → Cobertura): a busca só
  // preenche o formulário; a cidade atual só muda ao salvar.
  const [cepForm, setCepForm] = useState('');
  const [buscandoCidade, setBuscandoCidade] = useState(false);
  const [cidadeBuscaInfo, setCidadeBuscaInfo] = useState<string | null>(null);
  const [appUrlForm, setAppUrlForm] = useState('');
  const [salvandoConfig, setSalvandoConfig] = useState(false);

  // --- WhatsApp da operação (Configurações) ---
  const [whatsappForm, setWhatsappForm] = useState('');
  const [whatsappAtual, setWhatsappAtual] = useState<WhatsappConfig | null>(null);

  // --- Pagamento Pix (Configurações) ---
  const [pixChaveForm, setPixChaveForm] = useState('');
  const [pixRecebedorForm, setPixRecebedorForm] = useState('');
  const [whatsappStatus, setWhatsappStatus] = useState<{
    existe: boolean;
    conectado: boolean;
    estado: string;
    numero_conectado: string | null;
    qr_code: string | null;
    webhook_ok?: boolean;
  } | null>(null);
  const [whatsappCarregando, setWhatsappCarregando] = useState(false);
  const whatsappChamadaEmAndamento = useRef(false);
  const [whatsappErro, setWhatsappErro] = useState<string | null>(null);

  useEffect(() => {
    if (config.data && tarifaForm === null) {
      setTarifaForm(config.data.tarifa);
      setCoberturaForm(config.data.cobertura);
      setBairrosTexto((config.data.cobertura.bairros ?? []).join(', '));
      setCepForm(config.data.cobertura.cep ?? '');
      setAppUrlForm(config.data.appUrl ?? '');
      setWhatsappForm(config.data.whatsapp.numero_central ?? '');
      setWhatsappAtual(config.data.whatsapp);
      setPixChaveForm(config.data.pagamento.pix_chave ?? '');
      setPixRecebedorForm(config.data.pagamento.pix_recebedor ?? '');
    }
  }, [config.data, tarifaForm]);

  // Status do WhatsApp: carrega ao abrir Configurações e atualiza a cada
  // 20s (antes era lido uma vez só e o painel mostrava "Conectado" com a
  // sessão travada/caída).
  useEffect(() => {
    if (aba !== 'config' || !config.data) return;
    void chamarWhatsapp('status');
    const timer = window.setInterval(() => void chamarWhatsapp('status'), 20000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aba, config.data]);

  /** CEP -> cidade/UF + bairros (ViaCEP + IBGE + OpenStreetMap). Só preenche o formulário. */
  async function buscarCidade() {
    if (!coberturaForm || buscandoCidade) return;
    setErroGeral(null);
    setCidadeBuscaInfo(null);
    setBuscandoCidade(true);
    try {
      const r = await buscarCidadePorCep(cepForm);
      setCoberturaForm({
        ...coberturaForm,
        cidade: r.cidade,
        cidade_nome: r.cidadeNome,
        uf: r.uf,
        cep: r.cep,
        ibge: r.ibge,
        bairros: r.bairros,
        bairros_fonte: 'ViaCEP + IBGE + OpenStreetMap',
      });
      setBairrosTexto(r.bairros.join(', '));
      setCidadeBuscaInfo(
        `${r.cidade}: ${r.bairros.length} bairro(s) carregado(s) ` +
          `(IBGE: ${r.fonte.ibgeDistritos} distrito(s)/subdistrito(s); ` +
          `OpenStreetMap: ${r.fonte.osmBairros} registro(s)). ` +
          `Confira/edite a lista e clique em "Salvar configurações" para valer — ` +
          `a cidade atual não muda até salvar.` +
          (r.avisos.length ? ` ${r.avisos.join(' ')}` : ''),
      );
    } catch (err) {
      setErroGeral(err instanceof Error ? err.message : 'Não consegui buscar a cidade pelo CEP.');
    } finally {
      setBuscandoCidade(false);
    }
  }

  async function salvarConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!tarifaForm || !coberturaForm) return;
    setErroGeral(null);
    setAviso(null);
    setSalvandoConfig(true);
    const cidadeNomeSalvar = (coberturaForm.cidade_nome ?? '').trim();
    const ufSalvar = (coberturaForm.uf ?? '').trim().toUpperCase();
    const coberturaSalvar: Cobertura = {
      ...coberturaForm,
      cidade:
        cidadeNomeSalvar && ufSalvar
          ? `${cidadeNomeSalvar}/${ufSalvar}`
          : coberturaForm.cidade.trim(),
      cidade_nome: cidadeNomeSalvar || undefined,
      uf: ufSalvar || undefined,
      cep: cepForm.replace(/\D/g, '') || coberturaForm.cep,
      bairros: dedupeBairros(bairrosTexto.split(',')),
    };
    // Número principal da operação: só dígitos, com DDI 55 quando faltar.
    const digitosNumero = whatsappForm.replace(/\D/g, '');
    const numeroCentralSalvar =
      digitosNumero.length === 0
        ? null
        : digitosNumero.startsWith('55')
          ? digitosNumero
          : `55${digitosNumero}`;
    const { data: whatsappFresco } = await supabase
      .from('mob_config')
      .select('value')
      .eq('key', 'whatsapp')
      .maybeSingle();
    const { error } = await supabase.from('mob_config').upsert([
      { key: 'tarifa', value: tarifaForm },
      { key: 'cobertura', value: coberturaSalvar },
      { key: 'app_url', value: appUrlForm.trim() },
      {
        key: 'whatsapp',
        value: {
          ...((whatsappFresco?.value as WhatsappConfig | undefined) ??
            whatsappAtual ?? { instancia: 'sennx-mobilidade' }),
          numero_central: numeroCentralSalvar,
          instancia: 'sennx-mobilidade',
        },
      },
      {
        key: 'pagamento',
        value: {
          pix_chave: pixChaveForm.trim() || null,
          pix_recebedor: pixRecebedorForm.trim() || null,
        },
      },
    ]);
    setSalvandoConfig(false);
    if (error) {
      setErroGeral(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setCoberturaForm(coberturaSalvar);
    setBairrosTexto(coberturaSalvar.bairros.join(', '));
    setAviso('Configurações salvas.');
    queryClient.invalidateQueries({ queryKey: ['mob-config'] });
  }

  /** Chama a edge function mob-whatsapp (status / connect / disconnect). */
  async function chamarWhatsapp(acao: 'status' | 'connect' | 'disconnect') {
    if (whatsappChamadaEmAndamento.current) return;
    whatsappChamadaEmAndamento.current = true;
    setWhatsappCarregando(true);
    setWhatsappErro(null);
    try {
      const { data: sessao } = await supabase.auth.getSession();
      const tokenUsuario = sessao.session?.access_token;
      if (!tokenUsuario) {
        setWhatsappErro('Sessão expirada. Saia e entre novamente para usar o WhatsApp.');
        return;
      }
      const resp = await fetch(WHATSAPP_FUNCTION_URL, {
        method: 'POST',
        // Sem timeout, uma chamada travada deixava whatsappCarregando=true
        // para sempre e todos os botões (incl. Desconectar) desativados.
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/json',
          apikey: WHATSAPP_ANON_KEY,
          Authorization: `Bearer ${tokenUsuario}`,
        },
        body: JSON.stringify({ action: acao }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        existe?: boolean;
        conectado?: boolean;
        estado?: string;
        numero_conectado?: string | null;
        qr_code?: string | null;
        webhook_ok?: boolean;
      };
      if (!resp.ok || data.success === false) {
        setWhatsappErro(data.error ?? 'Não foi possível falar com o WhatsApp.');
        return;
      }
      setWhatsappStatus((anterior) => ({
        existe: data.existe ?? false,
        conectado: data.conectado ?? false,
        estado: data.estado ?? '',
        numero_conectado: data.numero_conectado ?? null,
        // Polling de status não apaga o QR que está na tela aguardando leitura.
        qr_code:
          data.qr_code ??
          (acao === 'status' && !data.conectado ? anterior?.qr_code ?? null : null),
        webhook_ok: data.webhook_ok,
      }));
      if (acao === 'disconnect') setAviso('WhatsApp desconectado.');
      if (acao === 'connect' && data.conectado) {
        setAviso('WhatsApp já estava conectado.');
      }
      queryClient.invalidateQueries({ queryKey: ['mob-config'] });
    } catch (err) {
      setWhatsappErro(
        err instanceof DOMException && err.name === 'TimeoutError'
          ? 'O servidor do WhatsApp demorou demais para responder. Tente Atualizar status.'
          : 'Não foi possível falar com o WhatsApp. Tente novamente.',
      );
    } finally {
      whatsappChamadaEmAndamento.current = false;
      setWhatsappCarregando(false);
    }
  }

  // --- Cadastro de motoristas (aba própria) ---
  interface MotoristaForm {
    nome: string;
    telefone: string;
    cpf: string;
    cnh: string;
    carroModelo: string;
    carroCor: string;
    carroPlaca: string;
    bairroBase: string;
  }
  const MOTORISTA_INICIAL: MotoristaForm = {
    nome: '',
    telefone: '',
    cpf: '',
    cnh: '',
    carroModelo: '',
    carroCor: '',
    carroPlaca: '',
    bairroBase: '',
  };
  const [motoristaForm, setMotoristaForm] = useState<MotoristaForm>(MOTORISTA_INICIAL);

  function submitMotorista(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    setAviso(null);
    const obrigatorios: [keyof MotoristaForm, string][] = [
      ['nome', 'Nome completo'],
      ['telefone', 'Telefone / WhatsApp'],
      ['carroModelo', 'Modelo do carro'],
      ['carroPlaca', 'Placa do carro'],
      ['bairroBase', 'Bairro base'],
    ];
    const faltando = obrigatorios.filter(([campo]) => !motoristaForm[campo].trim());
    if (faltando.length > 0) {
      setErroGeral(
        `Preencha os campos obrigatórios: ${faltando.map(([, r]) => r).join(', ')}.`,
      );
      return;
    }
    const digitosTelefone = motoristaForm.telefone.replace(/\D/g, '');
    const telefoneNormalizado =
      digitosTelefone.startsWith('55') && digitosTelefone.length > 11
        ? digitosTelefone
        : `55${digitosTelefone}`;
    if (telefoneNormalizado.length < 12 || telefoneNormalizado.length > 13) {
      setErroGeral('Informe um telefone/WhatsApp válido com DDD, ex.: (28) 99999-9999.');
      return;
    }
    cadastrarMotorista.mutate({
      nome: motoristaForm.nome.trim(),
      telefone: telefoneNormalizado,
      cpf: motoristaForm.cpf.trim() || null,
      cnh: motoristaForm.cnh.trim() || null,
      carro_modelo: motoristaForm.carroModelo.trim(),
      carro_cor: motoristaForm.carroCor.trim() || null,
      carro_placa: motoristaForm.carroPlaca.trim().toUpperCase(),
      bairro_base: motoristaForm.bairroBase.trim(),
    });
  }

  // --- Preços por bairro (Configurações) ---
  const TARIFA_BAIRRO_INICIAL = { origem: '', destino: '', preco: '' };
  const [tarifaBairroForm, setTarifaBairroForm] = useState(TARIFA_BAIRRO_INICIAL);
  const [tarifaEditandoId, setTarifaEditandoId] = useState<string | null>(null);

  // Sugestões de bairro: cobertura configurada + bairros já usados nas corridas.
  const bairrosSugeridos = useMemo(() => {
    const lista = [
      ...(config.data?.cobertura.bairros ?? []),
      ...(bairrosUsados.data ?? []),
    ];
    return [...new Set(lista.map((b) => b.trim()).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'pt-BR'),
    );
  }, [config.data, bairrosUsados.data]);

  function submitTarifaBairro(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    setAviso(null);
    const preco = Number(tarifaBairroForm.preco.replace(',', '.'));
    if (!tarifaBairroForm.origem.trim() || !tarifaBairroForm.destino.trim()) {
      setErroGeral('Informe o bairro de origem e o bairro de destino.');
      return;
    }
    if (!Number.isFinite(preco) || preco <= 0) {
      setErroGeral('Informe um preço fixo maior que zero.');
      return;
    }
    salvarTarifaBairro.mutate({
      id: tarifaEditandoId,
      origem_bairro: tarifaBairroForm.origem.trim(),
      destino_bairro: tarifaBairroForm.destino.trim(),
      preco_fixo: Math.round(preco * 100) / 100,
    });
  }

  function editarTarifa(t: TarifaBairro) {
    setTarifaEditandoId(t.id);
    setTarifaBairroForm({
      origem: t.origem_bairro,
      destino: t.destino_bairro,
      preco: String(t.preco_fixo).replace('.', ','),
    });
  }

  if (autenticado === null) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-teal-900/10 bg-card/80 shadow-[0_8px_30px_-18px_rgba(13,148,136,0.55)] backdrop-blur-xl dark:border-white/10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500 to-sky-600 text-white shadow-lg shadow-teal-600/30">
              <CarTaxiFront className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-base font-bold leading-tight sm:text-lg">
                Sennx Mobilidade — Central
              </h1>
              <p className="text-xs text-muted-foreground">Marataízes/ES</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {emailUsuario && (
              <span className="hidden max-w-44 truncate text-xs text-muted-foreground sm:inline">
                {emailUsuario}
              </span>
            )}
            <ThemeToggle />
            <button
              type="button"
              onClick={sair}
              className="inline-flex items-center gap-1.5 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-sm shadow-sm transition hover:border-teal-400 hover:bg-accent"
            >
              <LogOut className="h-4 w-4" />
              Sair
            </button>
          </div>
        </div>

        <nav className="mx-auto flex max-w-6xl gap-1.5 overflow-x-auto px-4 pb-3">
          {ABAS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => {
                setAba(a.id);
                setAviso(null);
                setErroGeral(null);
              }}
              className={cn(
                'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium transition duration-200',
                aba === a.id
                  ? 'bg-gradient-to-r from-teal-600 to-sky-600 text-white shadow-lg shadow-teal-600/30'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {a.icone}
              {a.rotulo}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl animate-[fadeUp_.45s_ease_both] px-4 py-6">
        {operacaoBloqueada && (
          <div className="mb-4 flex items-start gap-2 rounded-md border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/70 px-3 py-2 text-sm font-medium text-red-800 dark:text-red-200">
            <Ban className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Operação bloqueada por inadimplência — novas corridas suspensas. Fale com o
              suporte da Sennx Evolutia.
            </span>
          </div>
        )}
        {aviso && (
          <div className="mb-4 flex items-start gap-2 rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/70 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">
            <Check className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{aviso}</span>
            <button type="button" onClick={() => setAviso(null)} className="ml-auto">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {erroGeral && (
          <div className="mb-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{erroGeral}</span>
            <button type="button" onClick={() => setErroGeral(null)} className="ml-auto">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {aba === 'dashboard' && (
          <section>
            <div className="mb-5 overflow-hidden rounded-[2rem] bg-gradient-to-r from-teal-600 via-teal-500 to-sky-600 p-6 text-white shadow-xl shadow-teal-600/25">
            <h2 className="mb-1 text-2xl font-bold tracking-tight">Painel da Central • Visão do Cliente</h2>
            <p className="text-sm text-teal-50/90">
              {config.data?.cobertura.cidade ?? 'Central de corridas'} · visão do dia da empresa:
              corridas, receita e motoristas.
            </p>
            </div>
            {(dashboardCorridas.isLoading || online.isLoading) && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando dashboard…
              </p>
            )}
            {dashboardCorridas.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar dashboard: {(dashboardCorridas.error as Error).message}
              </p>
            )}
            {dashboardCorridas.data && (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-100 to-sky-100 text-teal-700 shadow-inner dark:from-teal-900/60 dark:to-sky-900/60 dark:text-teal-300">
                        <CarTaxiFront className="h-5 w-5" />
                      </span>
                      Corridas hoje
                    </p>
                    <p className="mt-2 text-3xl font-bold">{dashboard.corridasDia}</p>
                    <p className="mt-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {dashboard.corridasUltimas2h > 0
                        ? `+${dashboard.corridasUltimas2h} nas últimas 2h ↑`
                        : 'nenhuma corrida nas últimas 2h'}
                    </p>
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-100 to-sky-100 text-teal-700 shadow-inner dark:from-teal-900/60 dark:to-sky-900/60 dark:text-teal-300">
                        <Wallet className="h-5 w-5" />
                      </span>
                      Receita hoje
                    </p>
                    <p className="mt-2 text-3xl font-bold text-primary">
                      {formatBRL(dashboard.faturamentoDia)}
                    </p>
                    <p className="mt-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {dashboard.variacaoReceitaPct !== null
                        ? `${dashboard.variacaoReceitaPct >= 0 ? '+' : ''}${dashboard.variacaoReceitaPct}% vs. ontem`
                        : 'sem receita ontem para comparar'}
                    </p>
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-100 to-sky-100 text-teal-700 shadow-inner dark:from-teal-900/60 dark:to-sky-900/60 dark:text-teal-300">
                        <Users className="h-5 w-5" />
                      </span>
                      Motoristas
                    </p>
                    <p className="mt-2 text-3xl font-bold">{online.data?.length ?? 0}</p>
                    <p className="mt-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      aprovados disponíveis para corridas
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div className="space-y-4">
                    <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <h3 className="flex items-center gap-2 font-semibold">
                          <CarTaxiFront className="h-5 w-5 text-primary" />
                          Corridas Recentes
                        </h3>
                        <button
                          type="button"
                          onClick={() => setAba('historico')}
                          className="rounded-full bg-teal-100 dark:bg-teal-900/50 px-3 py-1 text-xs font-medium text-teal-800 dark:text-teal-200 hover:bg-teal-200 dark:bg-teal-800"
                        >
                          Ver todas →
                        </button>
                      </div>
                      {dashboard.recentes.length === 0 ? (
                        <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                          Nenhuma corrida registrada neste mês.
                        </p>
                      ) : (
                        <ul className="divide-y divide-border">
                          {dashboard.recentes.map((c) => (
                            <li key={c.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                              <span
                                className={cn(
                                  'mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                                  statusBadge(c.status),
                                )}
                              >
                                {statusLabel(c.status)}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">
                                  {c.mob_passageiros?.nome ?? 'Passageiro'}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Origem: {c.origem_texto} → Destino: {c.destino_texto}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {formatBRL(c.preco)} · {tempoAtras(c.created_at)}
                                </p>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <h3 className="flex items-center gap-2 font-semibold">
                          <Wallet className="h-5 w-5 text-primary" />
                          Preços por bairro
                        </h3>
                        <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
                          Tarifas fixas
                        </span>
                      </div>
                      {tarifasDashboard.length === 0 ? (
                        <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                          Nenhuma tarifa fixa ativa. Cadastre os preços por bairro em
                          Configurações.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[420px] text-sm">
                            <thead>
                              <tr className="text-left text-xs text-muted-foreground">
                                <th className="pb-2 pr-2 font-medium">Bairro de origem</th>
                                <th className="pb-2 pr-2 font-medium">Bairro de destino</th>
                                <th className="pb-2 text-right font-medium">Preço fixo</th>
                              </tr>
                            </thead>
                            <tbody>
                              {tarifasDashboard.map((t) => (
                                <tr key={t.id} className="border-t border-border">
                                  <td className="py-2 pr-2 font-medium">{t.origem_bairro}</td>
                                  <td className="py-2 pr-2">{t.destino_bairro}</td>
                                  <td className="py-2 text-right font-medium">
                                    {formatBRL(t.preco_fixo)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setAba('config')}
                        className="mt-3 text-xs font-medium text-primary hover:underline"
                      >
                        Ver todas as tarifas em Configurações →
                      </button>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <h3 className="flex items-center gap-2 font-semibold">
                          <Users className="h-5 w-5 text-primary" />
                          Motoristas
                        </h3>
                        <span className="rounded-full bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white">
                          {online.data?.length ?? 0} disponíveis
                        </span>
                      </div>
                      {(online.data ?? []).length === 0 ? (
                        <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                          Nenhum motorista aprovado cadastrado.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[480px] text-sm">
                            <thead>
                              <tr className="text-left text-xs text-muted-foreground">
                                <th className="pb-2 pr-2 font-medium">Motorista</th>
                                <th className="pb-2 pr-2 font-medium">WhatsApp</th>
                                <th className="pb-2 pr-2 font-medium">Veículo / Placa</th>
                                <th className="pb-2 font-medium">Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(online.data ?? []).slice(0, 5).map((m) => (
                                <tr key={m.id} className="border-t border-border">
                                  <td className="py-2 pr-2 font-medium">{m.nome}</td>
                                  <td className="py-2 pr-2 text-muted-foreground">{m.telefone}</td>
                                  <td className="py-2 pr-2">
                                    {[m.carro_modelo, m.carro_placa]
                                      .filter(Boolean)
                                      .join(' · ') || '—'}
                                  </td>
                                  <td className="py-2">
                                    <span className="rounded-full bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                                      Aprovado
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {(online.data?.length ?? 0) > 5 && (
                        <button
                          type="button"
                          onClick={() => setAba('motoristas')}
                          className="mt-3 text-xs font-medium text-primary hover:underline"
                        >
                          e mais {(online.data?.length ?? 0) - 5} disponíveis — ver na aba Motoristas
                          →
                        </button>
                      )}
                    </div>

                    <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                      <h3 className="mb-3 flex items-center gap-2 font-semibold">
                        <MapPin className="h-5 w-5 text-primary" />
                        Mapa ao vivo
                      </h3>
                      <MapaCorrida
                        origem={
                          rotaAoVivo && rotaAoVivo.origem_lat != null && rotaAoVivo.origem_lng != null
                            ? {
                                lat: rotaAoVivo.origem_lat,
                                lng: rotaAoVivo.origem_lng,
                                texto: rotaAoVivo.origem_texto,
                              }
                            : null
                        }
                        destino={
                          rotaAoVivo && rotaAoVivo.destino_lat != null && rotaAoVivo.destino_lng != null
                            ? {
                                lat: rotaAoVivo.destino_lat,
                                lng: rotaAoVivo.destino_lng,
                                texto: rotaAoVivo.destino_texto,
                              }
                            : null
                        }
                        motorista={
                          rotaAoVivo?.mob_motoristas?.lat != null &&
                          rotaAoVivo?.mob_motoristas?.lng != null
                            ? {
                                lat: rotaAoVivo.mob_motoristas.lat,
                                lng: rotaAoVivo.mob_motoristas.lng,
                                nome: rotaAoVivo.mob_motoristas.nome,
                                carro: [
                                  rotaAoVivo.mob_motoristas.carro_modelo,
                                  rotaAoVivo.mob_motoristas.carro_cor,
                                  rotaAoVivo.mob_motoristas.carro_placa,
                                ]
                                  .filter(Boolean)
                                  .join(' · '),
                              }
                            : null
                        }
                        motoristas={motoristasMapaDashboard}
                        altura="280px"
                      />
                      <p className="mt-2 text-xs text-muted-foreground">
                        Atualizado agora
                        {rotaAoVivo
                          ? ` • Rota em andamento: ${rotaAoVivo.origem_texto} → ${rotaAoVivo.destino_texto}`
                          : ' • Nenhuma rota em andamento no momento.'}
                      </p>
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        )}

        {aba === 'ao-vivo' && (
          <section>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Corridas ao vivo</h2>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5" />
                Atualiza a cada 15s
              </span>
            </div>
            {aoVivo.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando corridas…
              </p>
            )}
            {aoVivo.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar corridas: {(aoVivo.error as Error).message}
              </p>
            )}
            {aoVivo.data && aoVivo.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhuma corrida ativa no momento.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(aoVivo.data ?? []).map((c) => (
                <CartaoCorrida
                  key={c.id}
                  corrida={c}
                  cancelando={cancelar.isPending && cancelar.variables?.id === c.id}
                  despachoBloqueado={operacaoBloqueada}
                  onRedistribuir={(corrida) => {
                    setRedistribuirCorrida(corrida);
                    setRedistribuirMotoristaId('');
                  }}
                  onCancelar={(corrida) => {
                    if (
                      window.confirm(
                        `Cancelar a corrida de ${corrida.mob_passageiros?.nome ?? 'passageiro'} (${corrida.origem_texto} → ${corrida.destino_texto})?`,
                      )
                    ) {
                      cancelar.mutate({ id: corrida.id, motivo: 'Cancelada pela central' });
                    }
                  }}
                />
              ))}
            </div>
            {redistribuirCorrida && (
              <div className="mt-4 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                <h3 className="flex items-center gap-2 font-medium">
                  <ArrowLeftRight className="h-4 w-4 text-primary" />
                  Redistribuir corrida
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {redistribuirCorrida.mob_passageiros?.nome ?? 'Passageiro'} ·{' '}
                  {redistribuirCorrida.origem_texto} → {redistribuirCorrida.destino_texto} ·{' '}
                  {formatBRL(redistribuirCorrida.preco)}
                </p>
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="block text-sm font-medium">
                    Motorista livre
                    <select
                      value={redistribuirMotoristaId}
                      onChange={(e) => setRedistribuirMotoristaId(e.target.value)}
                      className="mt-1 rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    >
                      <option value="">— escolher motorista —</option>
                      {(online.data ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nome}
                          {m.carro_modelo ? ` — ${m.carro_modelo}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={
                      redistribuir.isPending || !redistribuirMotoristaId || operacaoBloqueada
                    }
                    title={
                      operacaoBloqueada
                        ? 'Despacho suspenso — operação bloqueada por inadimplência.'
                        : undefined
                    }
                    onClick={() =>
                      redistribuir.mutate({
                        id: redistribuirCorrida.id,
                        motoristaId: redistribuirMotoristaId,
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                  >
                    {redistribuir.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ArrowLeftRight className="h-4 w-4" />
                    )}
                    Redistribuir para este motorista
                  </button>
                  <button
                    type="button"
                    disabled={redistribuir.isPending || operacaoBloqueada}
                    title={
                      operacaoBloqueada
                        ? 'Despacho suspenso — operação bloqueada por inadimplência.'
                        : undefined
                    }
                    onClick={() =>
                      redistribuir.mutate({ id: redistribuirCorrida.id, motoristaId: null })
                    }
                    className="rounded-md border border-input px-4 py-2 text-sm font-medium hover:bg-accent disabled:opacity-60"
                  >
                    Redistribuir automaticamente
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRedistribuirCorrida(null);
                      setRedistribuirMotoristaId('');
                    }}
                    className="rounded-md border border-input px-3 py-2 text-sm hover:bg-accent"
                  >
                    Cancelar
                  </button>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Sem motorista escolhido, a central procura sozinha o próximo
                  motorista livre. Só aparecem motoristas aprovados.
                </p>
              </div>
            )}
          </section>
        )}

        {aba === 'motoristas' && (
          <section>
            <h2 className="mb-4 text-xl font-bold tracking-tight">
              Motoristas ({online.data?.length ?? 0})
            </h2>
            {online.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando motoristas…
              </p>
            )}
            {online.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar motoristas: {(online.error as Error).message}
              </p>
            )}
            {online.data && online.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhum motorista aprovado cadastrado.
              </p>
            )}
            {(online.data ?? []).some((m) => m.lat != null && m.lng != null) && (
              <div className="mb-4">
                <MapaCorrida
                  origem={null}
                  destino={null}
                  motorista={null}
                  motoristas={(online.data ?? [])
                    .filter((m) => m.lat != null && m.lng != null)
                    .map((m) => ({
                      lat: m.lat as number,
                      lng: m.lng as number,
                      nome: m.nome,
                      carro: [m.carro_modelo, m.carro_cor, m.carro_placa]
                        .filter(Boolean)
                        .join(' · '),
                    }))}
                  altura="320px"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Motoristas com localização ativa (atualiza a cada 15s).
                </p>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(online.data ?? []).map((m) => (
                <div key={m.id} className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <div className="flex items-center gap-2">
                    <span className="relative flex h-2.5 w-2.5">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                    </span>
                    <p className="font-medium">{m.nome}</p>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {m.carro_modelo ?? 'Carro não informado'}
                    {m.carro_cor ? ` · ${m.carro_cor}` : ''}
                    {m.carro_placa ? ` · ${m.carro_placa}` : ''}
                    {m.carro_ano ? ` · ${m.carro_ano}` : ''}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPin className="h-4 w-4" /> Base: {m.bairro_base ?? '—'}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Phone className="h-4 w-4" /> {m.telefone}
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setMotoristaDetalheId((atual) => (atual === m.id ? null : m.id))
                    }
                    className="mt-3 inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent"
                  >
                    {motoristaDetalheId === m.id ? 'Fechar detalhes' : 'Ver histórico e faturamento'}
                  </button>
                </div>
              ))}
            </div>
            {motoristaDetalheId && (
              <div className="mt-4 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                {(() => {
                  const m = (online.data ?? []).find((x) => x.id === motoristaDetalheId);
                  if (!m) return null;
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium">
                          {m.nome}
                          {m.carro_modelo ? ` — ${m.carro_modelo}` : ''}
                          {m.carro_placa ? ` (${m.carro_placa})` : ''}
                        </h3>
                        <button
                          type="button"
                          onClick={() => setMotoristaDetalheId(null)}
                          className="rounded-md border border-input px-3 py-1.5 text-xs hover:bg-accent"
                        >
                          Fechar
                        </button>
                      </div>
                      {corridasMotorista.isLoading && (
                        <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                          <Loader2 className="h-4 w-4 animate-spin" /> Carregando histórico…
                        </p>
                      )}
                      {corridasMotorista.isError && (
                        <p className="mt-3 text-sm text-destructive">
                          Erro ao carregar histórico: {(corridasMotorista.error as Error).message}
                        </p>
                      )}
                      {corridasMotorista.data && (
                        <>
                          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <div className="rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm transition hover:border-teal-300 dark:hover:border-teal-800">
                              <p className="text-xs text-muted-foreground">Corridas (total)</p>
                              <p className="mt-1 text-2xl font-bold">{motoristaDetalhe.total}</p>
                            </div>
                            <div className="rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm transition hover:border-teal-300 dark:hover:border-teal-800">
                              <p className="text-xs text-muted-foreground">Concluídas</p>
                              <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                                {motoristaDetalhe.concluidas}
                              </p>
                            </div>
                            <div className="rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm transition hover:border-teal-300 dark:hover:border-teal-800">
                              <p className="text-xs text-muted-foreground">Faturamento dele</p>
                              <p className="mt-1 text-2xl font-bold text-primary">
                                {formatBRL(motoristaDetalhe.receita)}
                              </p>
                              <p className="text-xs text-muted-foreground">Soma das concluídas.</p>
                            </div>
                            <div className="rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm transition hover:border-teal-300 dark:hover:border-teal-800">
                              <p className="text-xs text-muted-foreground">A receber (líquido)</p>
                              <p className="mt-1 text-2xl font-bold">
                                {formatBRL(motoristaDetalhe.aReceber)}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Após a taxa da central ({motoristaDetalhe.taxaPct}%).
                              </p>
                            </div>
                          </div>
                          {(corridasMotorista.data ?? []).length === 0 ? (
                            <p className="mt-3 text-sm text-muted-foreground">
                              Nenhuma corrida registrada para este motorista.
                            </p>
                          ) : (
                            <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
                              {(corridasMotorista.data ?? []).slice(0, 20).map((c) => (
                                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                                  <div className="min-w-0">
                                    <p className="text-sm">
                                      {c.origem_texto} → {c.destino_texto}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                      {formatDateTime(c.created_at)} ·{' '}
                                      {c.mob_passageiros?.nome ?? 'Passageiro'} ·{' '}
                                      {statusLabel(c.status)}
                                    </p>
                                  </div>
                                  <p className="text-sm font-medium">{formatBRL(c.preco)}</p>
                                </li>
                              ))}
                            </ul>
                          )}
                        </>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </section>
        )}

        {aba === 'cadastro-motoristas' && (
          <section>
            <h2 className="mb-1 text-xl font-bold tracking-tight">Cadastro de motoristas</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Cadastre aqui os motoristas da empresa. Quem é cadastrado pela central
              já entra aprovado e passa a receber as ofertas de corrida no WhatsApp
              cadastrado (origem, destino, valor e link para aceitar ou recusar).
            </p>

            <form
              onSubmit={submitMotorista}
              className="mb-6 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]"
            >
              <h3 className="flex items-center gap-2 font-medium">
                <UserPlus className="h-4 w-4 text-primary" />
                Novo motorista
              </h3>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="block text-sm font-medium">
                  Nome completo *
                  <input
                    type="text"
                    required
                    placeholder="Nome do motorista"
                    value={motoristaForm.nome}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, nome: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Telefone / WhatsApp *
                  <input
                    type="tel"
                    required
                    placeholder="(28) 99999-9999"
                    value={motoristaForm.telefone}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, telefone: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Carro — modelo *
                  <input
                    type="text"
                    required
                    placeholder="Ex.: Onix, HB20, Gol"
                    value={motoristaForm.carroModelo}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, carroModelo: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Cor do carro
                  <input
                    type="text"
                    placeholder="Ex.: Branco"
                    value={motoristaForm.carroCor}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, carroCor: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Placa *
                  <input
                    type="text"
                    required
                    placeholder="ABC1D23"
                    value={motoristaForm.carroPlaca}
                    onChange={(e) =>
                      setMotoristaForm({ ...motoristaForm, carroPlaca: e.target.value.toUpperCase() })
                    }
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm uppercase outline-none focus:ring-2 focus:ring-ring"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Bairro base *
                  <input
                    type="text"
                    required
                    list="bairros-cadastro"
                    placeholder="Ex.: Centro"
                    value={motoristaForm.bairroBase}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, bairroBase: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                  <datalist id="bairros-cadastro">
                    {bairrosSugeridos.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </label>
                <label className="block text-sm font-medium">
                  CPF
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="000.000.000-00"
                    value={motoristaForm.cpf}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, cpf: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  CNH
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="Número da CNH"
                    value={motoristaForm.cnh}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, cnh: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={cadastrarMotorista.isPending}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
              >
                {cadastrarMotorista.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                {cadastrarMotorista.isPending ? 'Cadastrando…' : 'Cadastrar motorista'}
              </button>
            </form>

            <h3 className="mb-3 font-medium">
              Motoristas cadastrados ({todosMotoristas.data?.length ?? 0})
            </h3>
            {todosMotoristas.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando motoristas…
              </p>
            )}
            {todosMotoristas.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar motoristas: {(todosMotoristas.error as Error).message}
              </p>
            )}
            {todosMotoristas.data && todosMotoristas.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhum motorista cadastrado ainda.
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(todosMotoristas.data ?? []).map((m) => (
                <div key={m.id} className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{m.nome}</p>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium',
                        m.status === 'aprovado'
                          ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200'
                          : m.status === 'pendente'
                            ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200'
                            : 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200',
                      )}
                    >
                      {m.status === 'aprovado'
                        ? 'Aprovado'
                        : m.status === 'pendente'
                          ? 'Pendente'
                          : 'Bloqueado'}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {m.carro_modelo ?? 'Carro não informado'}
                    {m.carro_cor ? ` · ${m.carro_cor}` : ''}
                    {m.carro_placa ? ` · ${m.carro_placa}` : ''}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPin className="h-4 w-4" /> Base: {m.bairro_base ?? '—'}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Phone className="h-4 w-4" /> {m.telefone}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {m.status === 'aprovado' ? (
                      <button
                        type="button"
                        disabled={mudarStatusMotorista.isPending}
                        onClick={() => mudarStatusMotorista.mutate({ id: m.id, status: 'bloqueado' })}
                        className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 disabled:opacity-60"
                      >
                        <Ban className="h-4 w-4" />
                        Desativar
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={mudarStatusMotorista.isPending}
                        onClick={() => mudarStatusMotorista.mutate({ id: m.id, status: 'aprovado' })}
                        className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                      >
                        <ShieldCheck className="h-4 w-4" />
                        Ativar
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {aba === 'clientes' && (
          <section>
            <h2 className="mb-1 text-xl font-bold tracking-tight">Clientes</h2>
            <p className="mb-4 text-sm text-muted-foreground">Ficha salva automaticamente: nome do cliente, número, partindo de onde, destino e forma de pagamento.</p>
            {clientes.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Carregando clientes…</p>}
            {clientes.isError && <p className="text-sm text-destructive">Erro ao carregar clientes: {(clientes.error as Error).message}</p>}
            {clientes.data && clientes.data.length === 0 && <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center text-sm text-muted-foreground">Nenhum cliente ainda — a ficha nasce sozinha na primeira conversa com a Eva.</p>}
            <div className="grid gap-3 lg:grid-cols-2">
              {(clientes.data ?? []).map((c) => {
                const origens = new Map<string, number>();
                c.corridas.forEach((r: any) => { if (r.origem_texto) origens.set(r.origem_texto, (origens.get(r.origem_texto) ?? 0) + 1); });
                const frequente = [...origens.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
                const maisFrequente = (campo: string) => { const m = new Map<string, number>(); c.corridas.forEach((r: any) => { if (r[campo]) m.set(r[campo], (m.get(r[campo]) ?? 0) + 1); }); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; };
                const destinoFrequente = maisFrequente('destino_texto');
                const formaPagamento = maisFrequente('forma_pagamento');
                const aberto = clienteAbertoId === c.id;
                return (
                  <div key={c.id} className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium">{c.nome || 'Sem nome ainda'}</p>
                      <span className="rounded-full bg-teal-500/10 px-2.5 py-1 text-xs font-medium text-teal-700 dark:text-teal-300">{c.corridas.length} corrida{c.corridas.length === 1 ? '' : 's'}</span>
                    </div>
                    <dl className="mt-2 grid gap-1 text-sm">
                      <div className="flex gap-2"><dt className="font-medium">Nome do cliente:</dt><dd className="text-muted-foreground">{c.nome || '—'}</dd></div>
                      <div className="flex gap-2"><dt className="font-medium">Número:</dt><dd className="text-muted-foreground">{maskTelefone(c.telefone)}</dd></div>
                      <div className="flex gap-2"><dt className="font-medium">Partindo de onde:</dt><dd className="text-muted-foreground">{frequente || '—'}</dd></div>
                      <div className="flex gap-2"><dt className="font-medium">Destino:</dt><dd className="text-muted-foreground">{destinoFrequente || '—'}</dd></div>
                      <div className="flex gap-2"><dt className="font-medium">Forma de pagamento:</dt><dd className="text-muted-foreground">{formaPagamento ? (formaPagamento === 'pix' ? 'Pix' : 'Dinheiro') : '—'}</dd></div>
                    </dl>
                    <p className="mt-1 text-xs text-muted-foreground">Cliente desde {formatDateTime(c.created_at)}{c.corridas[0] ? ` · última corrida ${formatDateTime(c.corridas[0].created_at)}` : ''}</p>
                    <button type="button" onClick={() => setClienteAbertoId(aberto ? null : c.id)} className="mt-3 rounded-xl bg-gradient-to-r from-teal-500 to-blue-600 px-3.5 py-2 text-sm font-medium text-white shadow">
                      {aberto ? 'Fechar histórico' : 'Ver histórico'}
                    </button>
                    {aberto && (
                      <div className="mt-3 grid gap-2">
                        {c.corridas.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma corrida ainda.</p>}
                        {c.corridas.map((r: any) => (
                          <div key={r.id} className="rounded-2xl border border-border/60 bg-background/60 p-3 text-sm">
                            <p className="font-medium">{r.origem_texto} → {r.destino_texto}</p>
                            <p className="text-muted-foreground">{formatDateTime(r.created_at)} · {statusLabel(r.status)}{r.preco != null ? ` · ${formatBRL(Number(r.preco))}` : ''}{r.mob_motoristas?.nome ? ` · ${r.mob_motoristas.nome}` : ''}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {aba === 'historico' && (
          <section>
            <h2 className="mb-4 text-xl font-bold tracking-tight">Histórico de corridas</h2>
            <div className="mb-4 grid gap-2 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative sm:col-span-2 lg:col-span-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  placeholder="Passageiro, telefone, origem, destino…"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  className="w-full rounded-xl border border-input bg-background/80 py-3 pl-10 pr-3 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </div>
              <select
                value={filtroStatus}
                onChange={(e) => setFiltroStatus(e.target.value)}
                className="rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              >
                <option value="">Todos os status</option>
                {STATUS_HISTORICO.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={dataInicio}
                onChange={(e) => setDataInicio(e.target.value)}
                aria-label="De"
                className="rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
              <input
                type="date"
                value={dataFim}
                onChange={(e) => setDataFim(e.target.value)}
                aria-label="Até"
                className="rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </div>
            {historico.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando histórico…
              </p>
            )}
            {historico.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar histórico: {(historico.error as Error).message}
              </p>
            )}
            {historico.data && historicoFiltrado.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhuma corrida encontrada com esses filtros.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {historicoFiltrado.map((c) => (
                <CartaoCorrida key={c.id} corrida={c} />
              ))}
            </div>
          </section>
        )}

        {aba === 'aprovacao' && (
          <section>
            <h2 className="mb-4 text-xl font-bold tracking-tight">Aprovação de motoristas</h2>
            {pendentes.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando cadastros…
              </p>
            )}
            {pendentes.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar cadastros: {(pendentes.error as Error).message}
              </p>
            )}
            {pendentes.data && pendentes.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhum cadastro pendente ou bloqueado.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(pendentes.data ?? []).map((m) => (
                <div key={m.id} className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{m.nome}</p>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium',
                        m.status === 'pendente'
                          ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200'
                          : 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200',
                      )}
                    >
                      {m.status === 'pendente' ? 'Pendente' : 'Bloqueado'}
                    </span>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                    <div>
                      <dt className="text-xs text-muted-foreground">Telefone / WhatsApp</dt>
                      <dd>{m.telefone}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Bairro base</dt>
                      <dd>{m.bairro_base ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">CPF</dt>
                      <dd>{m.cpf ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">CNH</dt>
                      <dd>{m.cnh ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Carro</dt>
                      <dd>
                        {m.carro_modelo ?? '—'}
                        {m.carro_cor ? ` · ${m.carro_cor}` : ''}
                        {m.carro_ano ? ` · ${m.carro_ano}` : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Placa</dt>
                      <dd>{m.carro_placa ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Chave Pix</dt>
                      <dd className="break-all">{m.pix_chave ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Cadastro em</dt>
                      <dd>{formatDateTime(m.created_at)}</dd>
                    </div>
                  </dl>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={mudarStatusMotorista.isPending}
                      onClick={() =>
                        mudarStatusMotorista.mutate({ id: m.id, status: 'aprovado' })
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                    >
                      <ShieldCheck className="h-4 w-4" />
                      Aprovar
                    </button>
                    <button
                      type="button"
                      disabled={mudarStatusMotorista.isPending}
                      onClick={() =>
                        mudarStatusMotorista.mutate({ id: m.id, status: 'bloqueado' })
                      }
                      className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10 disabled:opacity-60"
                    >
                      <Ban className="h-4 w-4" />
                      Bloquear
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {aba === 'agendamentos' && (
          <section>
            <h2 className="mb-1 text-xl font-bold tracking-tight">
              Agendamentos ({agendadas.data?.length ?? 0})
            </h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Corridas agendadas, ordenadas pela data e hora marcadas. A central
              é avisada quando há mais corridas no mesmo horário do que
              motoristas disponíveis, ou quando um motorista tem duas corridas
              no mesmo horário.
            </p>
            {conflitosAgendamento.length > 0 && (
              <div className="mb-4 space-y-2">
                {conflitosAgendamento.map((aviso, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/70 px-3 py-2 text-sm text-amber-800 dark:text-amber-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{aviso}</span>
                  </div>
                ))}
              </div>
            )}
            {agendadas.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando agendamentos…
              </p>
            )}
            {agendadas.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar agendamentos: {(agendadas.error as Error).message}
              </p>
            )}
            {agendadas.data && agendadas.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhuma corrida agendada.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(agendadas.data ?? []).map((c) => (
                <CartaoCorrida
                  key={c.id}
                  corrida={c}
                  cancelando={cancelar.isPending && cancelar.variables?.id === c.id}
                  despachoBloqueado={operacaoBloqueada}
                  onRedistribuir={(corrida) => {
                    setRedistribuirCorrida(corrida);
                    setRedistribuirMotoristaId('');
                    setAba('ao-vivo');
                  }}
                  onCancelar={(corrida) => {
                    if (
                      window.confirm(
                        `Cancelar a corrida agendada de ${corrida.mob_passageiros?.nome ?? 'passageiro'} (${corrida.origem_texto} → ${corrida.destino_texto})?`,
                      )
                    ) {
                      cancelar.mutate({ id: corrida.id, motivo: 'Cancelada pela central' });
                    }
                  }}
                />
              ))}
            </div>
          </section>
        )}

        {aba === 'financeiro' && (
          <section>
            <h2 className="mb-1 text-xl font-bold tracking-tight">Financeiro</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Receita das corridas concluídas, valores a pagar aos motoristas
              (após a taxa da central de {financeiro.taxaPct}%) e despesas dos
              veículos. Lucro líquido = receita − despesas − valores aos motoristas.
            </p>
            {financeiroCorridas.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando financeiro…
              </p>
            )}
            {financeiroCorridas.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar financeiro: {(financeiroCorridas.error as Error).message}
              </p>
            )}
            {financeiroCorridas.data && (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="text-sm text-muted-foreground">Receita — hoje</p>
                    <p className="mt-1 text-3xl font-bold text-primary">
                      {formatBRL(financeiro.totalDia)}
                    </p>
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="text-sm text-muted-foreground">Receita — últimos 7 dias</p>
                    <p className="mt-1 text-3xl font-bold text-primary">
                      {formatBRL(financeiro.totalSemana)}
                    </p>
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="text-sm text-muted-foreground">Receita — mês</p>
                    <p className="mt-1 text-3xl font-bold text-primary">
                      {formatBRL(financeiro.totalMes)}
                    </p>
                  </div>
                  <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <p className="text-sm text-muted-foreground">Lucro líquido — mês</p>
                    <p className="mt-1 text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                      {formatBRL(financeiro.lucroLiquidoMes)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Receita do mês − despesas do mês − valores aos motoristas.
                    </p>
                  </div>
                </div>

                <h3 className="mb-3 mt-6 font-medium">Receita por motorista (mês)</h3>
                {financeiro.porMotorista.length === 0 ? (
                  <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                    Nenhuma corrida concluída neste mês.
                  </p>
                ) : (
                  <ul className="divide-y divide-border/70 overflow-hidden rounded-3xl border border-border/70 bg-card/90 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur">
                    {financeiro.porMotorista.map((m) => (
                      <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                        <div>
                          <p className="text-sm font-medium">{m.nome}</p>
                          <p className="text-xs text-muted-foreground">
                            {m.corridas} corrida(s) concluída(s) · receita {formatBRL(m.receita)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm text-muted-foreground">A pagar</p>
                          <p className="text-lg font-bold">{formatBRL(m.aReceber)}</p>
                        </div>
                      </li>
                    ))}
                    <li className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-3">
                      <p className="text-sm font-medium">Total a pagar aos motoristas (mês)</p>
                      <p className="text-lg font-bold">{formatBRL(financeiro.aPagarTotalMes)}</p>
                    </li>
                  </ul>
                )}

                <h3 className="mb-3 mt-6 font-medium">Receita por corrida (concluídas)</h3>
                {(financeiroCorridas.data ?? []).length === 0 ? (
                  <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                    Nenhuma corrida concluída.
                  </p>
                ) : (
                  <ul className="divide-y divide-border/70 overflow-hidden rounded-3xl border border-border/70 bg-card/90 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur">
                    {(financeiroCorridas.data ?? []).slice(0, 30).map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            {c.mob_passageiros?.nome ?? 'Passageiro'} · {c.origem_texto} → {c.destino_texto}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatDateTime(c.created_at)} · Motorista:{' '}
                            {c.mob_motoristas?.nome ?? '—'}
                          </p>
                        </div>
                        <p className="text-sm font-bold">{formatBRL(c.preco)}</p>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="mb-3 mt-6 font-medium">
                  Despesas dos veículos — mês: {formatBRL(financeiro.despesasMes)} · total
                  registrado: {formatBRL(financeiro.despesasTotal)}
                </h3>
                <form
                  onSubmit={submitDespesa}
                  className="mb-4 grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5"
                >
                  <label className="block text-sm font-medium">
                    Motorista (veículo) *
                    <select
                      required
                      value={despesaForm.motorista_id}
                      onChange={(e) => setDespesaForm({ ...despesaForm, motorista_id: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    >
                      <option value="">— escolher —</option>
                      {(motoristasFinanceiro.data ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nome}
                          {m.carro_modelo ? ` — ${m.carro_modelo}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Categoria *
                    <select
                      value={despesaForm.categoria}
                      onChange={(e) =>
                        setDespesaForm({ ...despesaForm, categoria: e.target.value as DespesaCategoria })
                      }
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    >
                      {(Object.keys(DESPESA_CATEGORIAS) as DespesaCategoria[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {DESPESA_CATEGORIAS[cat]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Descrição
                    <input
                      type="text"
                      placeholder="Ex.: abastecimento, troca de óleo"
                      value={despesaForm.descricao}
                      onChange={(e) => setDespesaForm({ ...despesaForm, descricao: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Valor (R$) *
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="Ex.: 120,00"
                      value={despesaForm.valor}
                      onChange={(e) => setDespesaForm({ ...despesaForm, valor: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Data *
                    <input
                      type="date"
                      required
                      value={despesaForm.data}
                      onChange={(e) => setDespesaForm({ ...despesaForm, data: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <div className="flex items-end sm:col-span-2 lg:col-span-5">
                    <button
                      type="submit"
                      disabled={salvarDespesa.isPending}
                      className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                    >
                      {salvarDespesa.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                      Adicionar despesa
                    </button>
                  </div>
                </form>
                {despesas.isLoading && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando despesas…
                  </p>
                )}
                {despesas.isError && (
                  <p className="text-sm text-destructive">
                    Erro ao carregar despesas: {(despesas.error as Error).message}
                  </p>
                )}
                {(despesas.data ?? []).length === 0 && !despesas.isLoading && (
                  <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                    Nenhuma despesa registrada.
                  </p>
                )}
                {(despesas.data ?? []).length > 0 && (
                  <ul className="divide-y divide-border/70 overflow-hidden rounded-3xl border border-border/70 bg-card/90 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur">
                    {(despesas.data ?? []).map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            {DESPESA_CATEGORIAS[d.categoria]} · {d.mob_motoristas?.nome ?? '—'}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {d.descricao ?? 'Sem descrição'} · {d.data}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-bold">{formatBRL(d.valor)}</p>
                          <button
                            type="button"
                            title="Excluir despesa"
                            disabled={excluirDespesa.isPending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Excluir a despesa de ${formatBRL(d.valor)} (${DESPESA_CATEGORIAS[d.categoria]})?`,
                                )
                              ) {
                                excluirDespesa.mutate(d.id);
                              }
                            }}
                            className="rounded-md border border-destructive/40 p-1.5 text-destructive hover:bg-destructive/10 disabled:opacity-60"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        )}

        {aba === 'controles' && (
          <section>
            <h2 className="mb-1 text-xl font-bold tracking-tight">Controles da central</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Pausar a Eva, acompanhar as conversas do WhatsApp e assumir o
              atendimento quando precisar. Bloquear ou desbloquear motorista
              continua na aba Cadastro de motoristas.
            </p>

            <div className="mb-6 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
              <h3 className="flex items-center gap-2 font-medium">
                <MessageSquare className="h-4 w-4 text-primary" />
                Eva — atendente automática
              </h3>
              {evaPausada.isLoading && (
                <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Carregando estado da Eva…
                </p>
              )}
              {evaPausada.isError && (
                <p className="mt-2 text-sm text-destructive">
                  Erro ao carregar estado da Eva: {(evaPausada.error as Error).message}
                </p>
              )}
              {evaPausada.data !== undefined && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-xs font-medium',
                      evaPausada.data
                        ? 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200'
                        : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200',
                    )}
                  >
                    {evaPausada.data ? 'Pausada' : 'Ativa'}
                  </span>
                  <p className="text-sm text-muted-foreground">
                    {evaPausada.data
                      ? 'A Eva não responde novas mensagens; o operador assume as conversas.'
                      : 'A Eva responde os passageiros no WhatsApp.'}
                  </p>
                  <button
                    type="button"
                    disabled={alternarEva.isPending}
                    onClick={() => alternarEva.mutate(!evaPausada.data)}
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                  >
                    {alternarEva.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : evaPausada.data ? (
                      <Play className="h-4 w-4" />
                    ) : (
                      <Pause className="h-4 w-4" />
                    )}
                    {evaPausada.data ? 'Retomar Eva' : 'Pausar Eva'}
                  </button>
                </div>
              )}
            </div>

            <h3 className="mb-3 font-medium">
              Conversas no WhatsApp ({conversas.data?.length ?? 0})
            </h3>
            {conversas.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando conversas…
              </p>
            )}
            {conversas.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar conversas: {(conversas.error as Error).message}
              </p>
            )}
            {conversas.data && conversas.data.length === 0 && (
              <p className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-8 text-center dark:border-teal-800 text-sm text-muted-foreground">
                Nenhuma conversa registrada.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(conversas.data ?? []).map((conv) => {
                const ultima = ultimaMensagemPorConversa.get(conv.id);
                const aberta = conversaAbertaId === conv.id;
                return (
                  <div key={conv.id} className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium">{conv.telefone}</p>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-medium',
                          conv.atendimento_humano
                            ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200'
                            : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200',
                        )}
                      >
                        {conv.atendimento_humano ? 'Com o operador' : 'Com a Eva'}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {ultima
                        ? `${ultima.direcao === 'entrada' ? 'Passageiro' : 'Eva/central'}: ${ultima.corpo.slice(0, 120)}${ultima.corpo.length > 120 ? '…' : ''}`
                        : 'Sem mensagens ainda.'}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Última atualização: {formatDateTime(conv.updated_at)}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setConversaAbertaId(aberta ? null : conv.id)}
                        className="inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        {aberta ? 'Fechar conversa' : 'Abrir conversa'}
                      </button>
                      {conv.atendimento_humano ? (
                        <button
                          type="button"
                          disabled={assumirConversa.isPending}
                          onClick={() => assumirConversa.mutate({ id: conv.id, humano: false })}
                          className="inline-flex items-center gap-1 rounded-full border border-input bg-card/80 px-3.5 py-1.5 text-xs font-medium shadow-sm transition hover:border-teal-400 hover:bg-accent disabled:opacity-60"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Devolver à Eva
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={assumirConversa.isPending}
                          onClick={() => assumirConversa.mutate({ id: conv.id, humano: true })}
                          className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                        >
                          <Hand className="h-3.5 w-3.5" />
                          Assumir conversa
                        </button>
                      )}
                    </div>
                    {aberta && (
                      <div className="mt-3 border-t border-border pt-3">
                        {mensagensConversa.isLoading && (
                          <p className="flex items-center gap-2 text-sm text-muted-foreground">
                            <Loader2 className="h-4 w-4 animate-spin" /> Carregando mensagens…
                          </p>
                        )}
                        {mensagensConversa.isError && (
                          <p className="text-sm text-destructive">
                            Erro ao carregar mensagens: {(mensagensConversa.error as Error).message}
                          </p>
                        )}
                        {(mensagensConversa.data ?? []).length === 0 && !mensagensConversa.isLoading && (
                          <p className="text-sm text-muted-foreground">Nenhuma mensagem nesta conversa.</p>
                        )}
                        <ul className="max-h-80 space-y-2 overflow-y-auto">
                          {(mensagensConversa.data ?? []).map((m) => (
                            <li
                              key={m.id}
                              className={cn(
                                'rounded-lg px-3 py-2 text-sm',
                                m.direcao === 'entrada'
                                  ? 'bg-muted'
                                  : 'bg-primary/10',
                              )}
                            >
                              <p className="text-xs font-medium text-muted-foreground">
                                {m.direcao === 'entrada' ? 'Passageiro' : 'Eva/central'} ·{' '}
                                {formatDateTime(m.created_at)}
                              </p>
                              <p className="mt-0.5 whitespace-pre-wrap break-words">{m.corpo}</p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {aba === 'config' && (
          <section>
            <h2 className="mb-4 text-xl font-bold tracking-tight">Configurações</h2>
            {config.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando configurações…
              </p>
            )}
            {config.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar configurações: {(config.error as Error).message}
              </p>
            )}
            {config.data && tarifaForm && coberturaForm && (
              <>
              <form
                onSubmit={salvarConfig}
                className="grid gap-4 lg:grid-cols-2"
              >
                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <h3 className="font-medium">Tarifa</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Preço = maior entre o mínimo e (base + por km × distância + por minuto ×
                    tempo).
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    A taxa noturna vale das 22h às 06h. A taxa de espera é cobrada
                    à parte, no fechamento da corrida. A taxa da central é o
                    percentual da empresa sobre cada corrida e define quanto o
                    motorista recebe.
                  </p>
                  <div className="mt-4 space-y-3">
                    {(
                      [
                        ['base', 'Bandeirada (base)'],
                        ['por_km', 'Por km'],
                        ['por_minuto', 'Por minuto'],
                        ['minimo', 'Valor mínimo'],
                        ['taxa_espera', 'Taxa de espera (R$)'],
                        ['taxa_noturna_pct', 'Taxa noturna (%)'],
                        ['taxa_central_pct', 'Taxa da central (%)'],
                      ] as const
                    ).map(([campo, rotulo]) => (
                      <label key={campo} className="block text-sm font-medium">
                        {rotulo}
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={tarifaForm[campo]}
                          onChange={(e) =>
                            setTarifaForm({
                              ...tarifaForm,
                              [campo]: Number(e.target.value),
                            })
                          }
                          className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <h3 className="font-medium">Cobertura</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Cidade atendida e bairros cobertos. Para vender em outra
                    cidade: digite um CEP dela e o sistema puxa a cidade/UF e
                    os bairros automaticamente (ViaCEP + IBGE +
                    OpenStreetMap). Confira, edite se precisar e salve — a
                    Eva e os preços por bairro passam a usar a nova cidade.
                  </p>
                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="block flex-1 text-sm font-medium">
                        CEP da cidade
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="Ex.: 40026-280"
                          value={cepForm}
                          onChange={(e) => setCepForm(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={buscandoCidade || cepForm.replace(/\D/g, '').length !== 8}
                        onClick={() => void buscarCidade()}
                        className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                      >
                        {buscandoCidade ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Search className="h-4 w-4" />
                        )}
                        {buscandoCidade ? 'Buscando…' : 'Buscar cidade e bairros'}
                      </button>
                    </div>
                    {buscandoCidade && (
                      <p className="text-xs text-muted-foreground">
                        Consultando ViaCEP, IBGE e OpenStreetMap — cidade
                        grande pode levar até 1 minuto.
                      </p>
                    )}
                    {cidadeBuscaInfo && (
                      <p className="rounded-xl border border-teal-300/60 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-100">
                        {cidadeBuscaInfo}
                      </p>
                    )}
                    <div className="grid grid-cols-[1fr_90px] gap-2">
                      <label className="block text-sm font-medium">
                        Cidade
                        <input
                          type="text"
                          required
                          value={coberturaForm.cidade_nome ?? coberturaForm.cidade}
                          onChange={(e) =>
                            setCoberturaForm({
                              ...coberturaForm,
                              cidade_nome: e.target.value,
                              cidade: e.target.value,
                            })
                          }
                          className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                        />
                      </label>
                      <label className="block text-sm font-medium">
                        UF
                        <input
                          type="text"
                          maxLength={2}
                          placeholder="ES"
                          value={coberturaForm.uf ?? ''}
                          onChange={(e) =>
                            setCoberturaForm({
                              ...coberturaForm,
                              uf: e.target.value.toUpperCase(),
                            })
                          }
                          className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm uppercase shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                        />
                      </label>
                    </div>
                    <label className="block text-sm font-medium">
                      Bairros atendidos ({dedupeBairros(bairrosTexto.split(',')).length}) —
                      separados por vírgula, editável
                      <textarea
                        rows={8}
                        value={bairrosTexto}
                        onChange={(e) => setBairrosTexto(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      A lista automática pode faltar bairro novo ou trazer
                      nome popular: ajuste aqui. Os bairros alimentam as
                      sugestões de “Preços por bairro” abaixo e a Eva reconhece
                      os nomes na conversa.
                    </p>
                    <label className="block text-sm font-medium">
                      URL do app (para o link de acompanhamento)
                      <input
                        type="url"
                        placeholder="https://seu-app.vercel.app"
                        value={appUrlForm}
                        onChange={(e) => setAppUrlForm(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Usada para montar o link de acompanhamento enviado ao passageiro
                      (/acompanhar?id=…).
                    </p>
                  </div>
                </div>

                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <h3 className="font-medium">WhatsApp</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Número principal da operação e conexão da Eva. É neste número
                    que os passageiros falam com a Eva e recebem as corridas.
                  </p>
                  <div className="mt-4 space-y-3">
                    <label className="block text-sm font-medium">
                      Número principal da operação (WhatsApp)
                      <input
                        type="tel"
                        placeholder="(28) 99252-9679"
                        value={whatsappForm}
                        onChange={(e) => setWhatsappForm(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Salvo junto com as outras configurações no botão “Salvar
                      configurações”.
                    </p>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-medium',
                          whatsappStatus?.conectado
                            ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200'
                            : 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200',
                        )}
                      >
                        {whatsappStatus?.conectado
                          ? 'Conectado'
                          : whatsappStatus?.estado === 'instavel'
                            ? 'Conexão instável'
                            : whatsappCarregando && !whatsappStatus
                              ? 'Verificando…'
                              : 'Desconectado'}
                      </span>
                      <p className="text-sm text-muted-foreground">
                        Instância sennx-mobilidade
                        {whatsappStatus?.numero_conectado
                          ? ` · ${whatsappStatus.numero_conectado}`
                          : ''}
                      </p>
                    </div>
                    {whatsappErro && (
                      <p className="text-sm text-destructive">{whatsappErro}</p>
                    )}
                    {whatsappStatus?.conectado && whatsappStatus.webhook_ok === false && (
                      <p className="text-sm text-amber-700 dark:text-amber-300">
                        Conectado, mas o recebimento de mensagens (webhook) está
                        com problema — clique em Atualizar status para corrigir.
                      </p>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={whatsappCarregando}
                        onClick={() => void chamarWhatsapp('connect')}
                        className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                      >
                        {whatsappCarregando ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <QrCode className="h-4 w-4" />
                        )}
                        Conectar WhatsApp
                      </button>
                      <button
                        type="button"
                        disabled={whatsappCarregando}
                        onClick={() => void chamarWhatsapp('status')}
                        className="inline-flex items-center gap-2 rounded-md border border-input px-3 py-2 text-sm hover:bg-accent disabled:opacity-60"
                      >
                        <RefreshCw className="h-4 w-4" /> Atualizar status
                      </button>
                      {whatsappStatus?.existe && (
                        <button
                          type="button"
                          disabled={whatsappCarregando}
                          onClick={() => {
                            if (
                              window.confirm(
                                'Desconectar o WhatsApp da operação? A Eva para de atender até reconectar.',
                              )
                            ) {
                              void chamarWhatsapp('disconnect');
                            }
                          }}
                          className="inline-flex items-center gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive hover:bg-destructive/10 disabled:opacity-60"
                        >
                          <X className="h-4 w-4" /> Desconectar
                        </button>
                      )}
                    </div>

                    {whatsappStatus?.qr_code && (
                      <div className="rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800">
                        <img
                          src={whatsappStatus.qr_code}
                          alt="QR Code do WhatsApp"
                          className="mx-auto h-56 w-56 rounded-md border border-border bg-white"
                        />
                        <p className="mt-3 text-sm font-medium">
                          Escaneie com o WhatsApp do telefone da operação
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          No celular da operação: WhatsApp → Aparelhos conectados
                          → Conectar um aparelho. O QR expira rápido — se vencer,
                          clique em Conectar WhatsApp novamente e depois em
                          Atualizar status.
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <h3 className="font-medium">Pagamento Pix</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    É o dono da empresa quem cadastra a chave dele. O QR e o
                    copia e cola da corrida são gerados com essa chave.
                  </p>
                  <div className="mt-4 space-y-3">
                    <label className="block text-sm font-medium">
                      Chave Pix para recebimento
                      <input
                        type="text"
                        placeholder="CPF, CNPJ, e-mail, telefone ou chave aleatória"
                        value={pixChaveForm}
                        onChange={(e) => setPixChaveForm(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      Nome do recebedor
                      <input
                        type="text"
                        placeholder="Nome da empresa"
                        value={pixRecebedorForm}
                        onChange={(e) => setPixRecebedorForm(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Salvo junto com as outras configurações no botão “Salvar
                      configurações”.
                    </p>
                  </div>
                </div>

                <div className="lg:col-span-2">
                  <button
                    type="submit"
                    disabled={salvandoConfig}
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                  >
                    {salvandoConfig ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                    {salvandoConfig ? 'Salvando…' : 'Salvar configurações'}
                  </button>
                </div>
              </form>

              <div className="mt-4 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                <h3 className="font-medium">Preços por bairro</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Preço fixo por trajeto: quando a origem e o destino caírem num par
                  ativo da lista, a Eva cobra o preço fixo; senão, vale o cálculo por
                  km/min da Tarifa acima. A tabela começa vazia — cadastre os pares de
                  bairros e o preço de cada um.
                </p>

                <form onSubmit={submitTarifaBairro} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block text-sm font-medium">
                    Bairro de origem *
                    <input
                      type="text"
                      required
                      list="bairros-tarifa"
                      placeholder="Ex.: Centro"
                      value={tarifaBairroForm.origem}
                      onChange={(e) => setTarifaBairroForm({ ...tarifaBairroForm, origem: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Bairro de destino *
                    <input
                      type="text"
                      required
                      list="bairros-tarifa"
                      placeholder="Ex.: Pontal"
                      value={tarifaBairroForm.destino}
                      onChange={(e) => setTarifaBairroForm({ ...tarifaBairroForm, destino: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <datalist id="bairros-tarifa">
                    {bairrosSugeridos.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                  <label className="block text-sm font-medium">
                    Preço fixo (R$) *
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="Ex.: 15,00"
                      value={tarifaBairroForm.preco}
                      onChange={(e) => setTarifaBairroForm({ ...tarifaBairroForm, preco: e.target.value })}
                      className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                    />
                  </label>
                  <div className="flex items-end gap-2">
                    <button
                      type="submit"
                      disabled={salvarTarifaBairro.isPending}
                      className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-teal-600/25 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
                    >
                      {salvarTarifaBairro.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                      {tarifaEditandoId ? 'Salvar edição' : 'Adicionar tarifa'}
                    </button>
                    {tarifaEditandoId && (
                      <button
                        type="button"
                        onClick={() => {
                          setTarifaEditandoId(null);
                          setTarifaBairroForm(TARIFA_BAIRRO_INICIAL);
                        }}
                        className="rounded-md border border-input px-3 py-2 text-sm hover:bg-accent"
                      >
                        Cancelar
                      </button>
                    )}
                  </div>
                </form>

                {tarifasBairro.isLoading && (
                  <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando tarifas…
                  </p>
                )}
                {tarifasBairro.isError && (
                  <p className="mt-4 text-sm text-destructive">
                    Erro ao carregar tarifas: {(tarifasBairro.error as Error).message}
                  </p>
                )}
                {tarifasBairro.data && tarifasBairro.data.length === 0 && (
                  <p className="mt-4 rounded-3xl border border-dashed border-teal-300/70 bg-card/60 p-6 text-center dark:border-teal-800 text-sm text-muted-foreground">
                    Nenhuma tarifa por bairro cadastrada. Sem tarifa, vale o preço por
                    km/min da Tarifa.
                  </p>
                )}
                {(tarifasBairro.data ?? []).length > 0 && (
                  <ul className="mt-4 divide-y divide-border rounded-xl border border-border">
                    {(tarifasBairro.data ?? []).map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            {t.origem_bairro} → {t.destino_bairro}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatBRL(t.preco_fixo)} ·{' '}
                            {t.ativa ? 'ativa' : 'desativada'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            title="Editar"
                            onClick={() => editarTarifa(t)}
                            className="rounded-md border border-input p-1.5 text-sm hover:bg-accent"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title={t.ativa ? 'Desativar' : 'Ativar'}
                            disabled={alternarTarifaBairro.isPending}
                            onClick={() => alternarTarifaBairro.mutate({ id: t.id, ativa: !t.ativa })}
                            className={cn(
                              'rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:opacity-60',
                              t.ativa
                                ? 'border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-50 dark:bg-amber-950/70'
                                : 'border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-50 dark:bg-emerald-950/70',
                            )}
                          >
                            {t.ativa ? 'Desativar' : 'Ativar'}
                          </button>
                          <button
                            type="button"
                            title="Excluir"
                            disabled={excluirTarifaBairro.isPending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Excluir a tarifa ${t.origem_bairro} → ${t.destino_bairro}?`,
                                )
                              ) {
                                excluirTarifaBairro.mutate(t.id);
                              }
                            }}
                            className="rounded-md border border-destructive/40 p-1.5 text-destructive hover:bg-destructive/10 disabled:opacity-60"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
            )}

            <div className="mt-4 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
              <h3 className="font-medium">Status da operação</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                A decisão de bloquear vem da Sennx Evolutia (financeiro, 7 dias de
                carência após o vencimento) e é aplicada automaticamente. Este
                campo apenas reflete essa decisão — a empresa não pode mudar o
                próprio status; o desbloqueio acontece quando o pagamento é
                confirmado na Sennx.
              </p>
              {operacaoStatus.isLoading && (
                <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Carregando status…
                </p>
              )}
              {operacaoStatus.isError && (
                <p className="mt-3 text-sm text-destructive">
                  Erro ao carregar status: {(operacaoStatus.error as Error).message}
                </p>
              )}
              {operacaoStatus.data !== undefined && (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium',
                        operacaoStatus.data.status === 'bloqueada'
                          ? 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200'
                          : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200',
                      )}
                    >
                      {OPERACAO_STATUS_LABEL[operacaoStatus.data.status]}
                    </span>
                    <p className="text-sm text-muted-foreground">
                      {operacaoStatus.data.status === 'bloqueada'
                        ? 'Novas corridas e o despacho estão suspensos. O painel continua disponível para consulta.'
                        : 'A operação está ativa e recebendo corridas normalmente.'}
                    </p>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Última atualização:{' '}
                    {textoAtualizacaoOperacao(operacaoStatus.data)}
                    {operacaoStatus.data.motivo
                      ? ` — ${operacaoStatus.data.motivo}`
                      : ''}
                  </p>
                </>
              )}
            </div>
          </section>
        )}

        {aba === 'resumo' && (
          <section>
            <h2 className="mb-4 text-xl font-bold tracking-tight">Resumo do dia</h2>
            {resumo.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando resumo…
              </p>
            )}
            {resumo.isError && (
              <p className="text-sm text-destructive">
                Erro ao carregar resumo: {(resumo.error as Error).message}
              </p>
            )}
            {resumo.data && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <CarTaxiFront className="h-4 w-4" /> Corridas hoje
                  </p>
                  <p className="mt-1 text-3xl font-bold">{resumoDia.total}</p>
                </div>
                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Check className="h-4 w-4" /> Concluídas
                  </p>
                  <p className="mt-1 text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                    {resumoDia.concluidas}
                  </p>
                </div>
                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <X className="h-4 w-4" /> Canceladas
                  </p>
                  <p className="mt-1 text-3xl font-bold text-destructive">
                    {resumoDia.canceladas}
                  </p>
                </div>
                <div className="rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Users className="h-4 w-4" /> Valor total do dia
                  </p>
                  <p className="mt-1 text-3xl font-bold text-primary">
                    {formatBRL(resumoDia.valorTotal)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Soma das corridas concluídas hoje.
                  </p>
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
