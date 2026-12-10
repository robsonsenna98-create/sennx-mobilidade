import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Ban,
  Car,
  CarTaxiFront,
  Check,
  ChevronDown,
  Clock,
  Loader2,
  LogOut,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../integrations/supabase/client';
import MapaCorrida from '../components/MapaCorrida';
import { usePosicaoMotorista } from '../hooks/usePosicaoMotorista';
import { cn, formatBRL, formatDateTime } from '../lib/utils';
import {
  maskTelefone,
  statusBadge,
  statusLabel,
  type Cobertura,
  type Corrida,
  type Motorista,
  type Tarifa,
  type TarifaBairro,
} from '../lib/mob';

const STATUS_AO_VIVO = ['solicitada', 'despachada', 'aceita', 'a_caminho', 'em_andamento'];

const STATUS_HISTORICO = [
  'solicitada',
  'aguardando_confirmacao',
  'despachada',
  'aceita',
  'a_caminho',
  'em_andamento',
  'concluida',
  'cancelada',
  'sem_motorista',
];

type Aba =
  | 'ao-vivo'
  | 'motoristas'
  | 'cadastro-motoristas'
  | 'historico'
  | 'aprovacao'
  | 'config'
  | 'resumo';

const ABAS: { id: Aba; rotulo: string; icone: React.ReactNode }[] = [
  { id: 'ao-vivo', rotulo: 'Corridas ao vivo', icone: <CarTaxiFront className="h-4 w-4" /> },
  { id: 'motoristas', rotulo: 'Motoristas online', icone: <Car className="h-4 w-4" /> },
  { id: 'cadastro-motoristas', rotulo: 'Cadastro de motoristas', icone: <UserPlus className="h-4 w-4" /> },
  { id: 'historico', rotulo: 'Histórico', icone: <Clock className="h-4 w-4" /> },
  { id: 'aprovacao', rotulo: 'Aprovação de motoristas', icone: <UserCheck className="h-4 w-4" /> },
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

async function buscarMotoristasOnline(): Promise<Motorista[]> {
  const { data, error } = await supabase
    .from('mob_motoristas')
    .select('*')
    .eq('status', 'aprovado')
    .eq('online', true)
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
}> {
  const { data, error } = await supabase
    .from('mob_config')
    .select('key, value')
    .in('key', ['tarifa', 'cobertura', 'app_url']);
  if (error) throw error;
  const tarifa =
    (data?.find((r) => r.key === 'tarifa')?.value as Tarifa | undefined) ??
    ({ base: 6, por_km: 2.5, por_minuto: 0.5, minimo: 8, taxa_central_pct: 0 } as Tarifa);
  const cobertura =
    (data?.find((r) => r.key === 'cobertura')?.value as Cobertura | undefined) ??
    ({ cidade: 'Marataízes/ES', bairros: [] } as Cobertura);
  const appUrl =
    (data?.find((r) => r.key === 'app_url')?.value as string | undefined) ?? '';
  return { tarifa, cobertura, appUrl };
}

function CartaoCorrida({
  corrida,
  onCancelar,
  cancelando,
}: {
  corrida: Corrida;
  onCancelar?: (corrida: Corrida) => void;
  cancelando?: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const [mapaAberto, setMapaAberto] = useState(false);
  const passageiro = corrida.mob_passageiros;
  const motorista = corrida.mob_motoristas;
  const temGpsMotorista = ['aceita', 'a_caminho', 'em_andamento'].includes(
    corrida.status,
  );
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
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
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
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setAberto((v) => !v)}
          className="inline-flex items-center gap-1 rounded-md border border-input px-3 py-1.5 text-xs font-medium hover:bg-accent"
        >
          Ver detalhes
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', aberto && 'rotate-180')} />
        </button>
        {mostrarBotaoMapa && (
          <button
            type="button"
            onClick={() => setMapaAberto((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-input px-3 py-1.5 text-xs font-medium hover:bg-accent"
          >
            <MapPin className="h-3.5 w-3.5" />
            {mapaAberto ? 'Fechar mapa' : 'Ver no mapa'}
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
  const [aba, setAba] = useState<Aba>('ao-vivo');
  const [autenticado, setAutenticado] = useState<boolean | null>(null);
  const [emailUsuario, setEmailUsuario] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [erroGeral, setErroGeral] = useState<string | null>(null);

  // Guarda de login: sem sessão, volta para /login.
  useEffect(() => {
    let ativo = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!ativo) return;
      if (!data.session) {
        navigate('/login', { replace: true });
      } else {
        setEmailUsuario(data.session.user.email ?? null);
        setAutenticado(true);
      }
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
    queryFn: buscarMotoristasOnline,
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
  const resumo = useQuery({
    queryKey: ['mob-resumo-dia'],
    queryFn: buscarResumoDia,
    refetchInterval: 30_000,
    enabled: autenticado === true && aba === 'resumo',
  });
  const config = useQuery({
    queryKey: ['mob-config'],
    queryFn: buscarConfig,
    enabled: autenticado === true && (aba === 'config' || aba === 'cadastro-motoristas'),
  });
  const todosMotoristas = useQuery({
    queryKey: ['mob-motoristas-todos'],
    queryFn: buscarTodosMotoristas,
    enabled: autenticado === true && aba === 'cadastro-motoristas',
  });
  const tarifasBairro = useQuery({
    queryKey: ['mob-tarifas-bairro'],
    queryFn: buscarTarifasBairro,
    enabled: autenticado === true && aba === 'config',
  });
  const bairrosUsados = useQuery({
    queryKey: ['mob-bairros-usados'],
    queryFn: buscarBairrosUsados,
    enabled: autenticado === true && (aba === 'config' || aba === 'cadastro-motoristas'),
  });

  const cancelar = useMutation({
    mutationFn: async ({ id, motivo }: { id: string; motivo: string }) => {
      const { data, error } = await supabase.rpc('mob_cancelar_corrida', {
        p_corrida_id: id,
        p_motivo: motivo,
      });
      if (error) throw error;
      if (data && typeof data === 'object' && (data as { ok?: boolean }).ok === false) {
        throw new Error(
          (data as { erro?: string }).erro ?? 'Não foi possível cancelar a corrida.',
        );
      }
    },
    onSuccess: () => {
      setAviso('Corrida cancelada.');
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-ao-vivo'] });
      queryClient.invalidateQueries({ queryKey: ['mob-corridas-historico'] });
      queryClient.invalidateQueries({ queryKey: ['mob-resumo-dia'] });
    },
    onError: (e: Error) => setErroGeral(e.message),
  });

  const mudarStatusMotorista = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'aprovado' | 'bloqueado' }) => {
      const { error } = await supabase
        .from('mob_motoristas')
        .update({ status })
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

  const salvarTarifaBairro = useMutation({
    mutationFn: async (dados: {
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
      if (dataInicio && c.created_at.slice(0, 10) < dataInicio) return false;
      if (dataFim && c.created_at.slice(0, 10) > dataFim) return false;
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

  // --- Configurações: formulário ---
  const [tarifaForm, setTarifaForm] = useState<Tarifa | null>(null);
  const [coberturaForm, setCoberturaForm] = useState<Cobertura | null>(null);
  const [bairrosTexto, setBairrosTexto] = useState('');
  const [appUrlForm, setAppUrlForm] = useState('');
  const [salvandoConfig, setSalvandoConfig] = useState(false);

  useEffect(() => {
    if (config.data && tarifaForm === null) {
      setTarifaForm(config.data.tarifa);
      setCoberturaForm(config.data.cobertura);
      setBairrosTexto((config.data.cobertura.bairros ?? []).join(', '));
      setAppUrlForm(config.data.appUrl ?? '');
    }
  }, [config.data, tarifaForm]);

  async function salvarConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!tarifaForm || !coberturaForm) return;
    setErroGeral(null);
    setAviso(null);
    setSalvandoConfig(true);
    const coberturaSalvar: Cobertura = {
      cidade: coberturaForm.cidade,
      bairros: bairrosTexto
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean),
    };
    const { error } = await supabase.from('mob_config').upsert([
      { key: 'tarifa', value: tarifaForm },
      { key: 'cobertura', value: coberturaSalvar },
      { key: 'app_url', value: appUrlForm.trim() },
    ]);
    setSalvandoConfig(false);
    if (error) {
      setErroGeral(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setCoberturaForm(coberturaSalvar);
    setAviso('Configurações salvas.');
    queryClient.invalidateQueries({ queryKey: ['mob-config'] });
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
    cadastrarMotorista.mutate({
      nome: motoristaForm.nome.trim(),
      telefone: motoristaForm.telefone.trim(),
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
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b border-border bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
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
            <button
              type="button"
              onClick={sair}
              className="inline-flex items-center gap-1.5 rounded-md border border-input px-3 py-1.5 text-sm hover:bg-accent"
            >
              <LogOut className="h-4 w-4" />
              Sair
            </button>
          </div>
        </div>

        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pb-2">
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
                'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium',
                aba === a.id
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {a.icone}
              {a.rotulo}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        {aviso && (
          <div className="mb-4 flex items-start gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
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
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Nenhuma corrida ativa no momento.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(aoVivo.data ?? []).map((c) => (
                <CartaoCorrida
                  key={c.id}
                  corrida={c}
                  cancelando={cancelar.isPending && cancelar.variables?.id === c.id}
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
          </section>
        )}

        {aba === 'motoristas' && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">
              Motoristas online ({online.data?.length ?? 0})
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
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Nenhum motorista aprovado está online agora.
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
                  Motoristas online com localização ativa (atualiza a cada 15s).
                </p>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(online.data ?? []).map((m) => (
                <div key={m.id} className="rounded-xl border border-border bg-card p-4 shadow-sm">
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
                </div>
              ))}
            </div>
          </section>
        )}

        {aba === 'cadastro-motoristas' && (
          <section>
            <h2 className="mb-1 text-lg font-semibold">Cadastro de motoristas</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Cadastre aqui os motoristas da empresa. Quem é cadastrado pela central
              já entra aprovado e passa a receber as ofertas de corrida no WhatsApp
              cadastrado (origem, destino, valor e link para aceitar ou recusar).
            </p>

            <form
              onSubmit={submitMotorista}
              className="mb-6 rounded-xl border border-border bg-card p-4 shadow-sm"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Cor do carro
                  <input
                    type="text"
                    placeholder="Ex.: Branco"
                    value={motoristaForm.carroCor}
                    onChange={(e) => setMotoristaForm({ ...motoristaForm, carroCor: e.target.value })}
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={cadastrarMotorista.isPending}
                className="mt-4 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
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
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Nenhum motorista cadastrado ainda.
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(todosMotoristas.data ?? []).map((m) => (
                <div key={m.id} className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{m.nome}</p>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium',
                        m.status === 'aprovado'
                          ? 'bg-emerald-100 text-emerald-800'
                          : m.status === 'pendente'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-800',
                      )}
                    >
                      {m.status === 'aprovado'
                        ? 'Aprovado'
                        : m.status === 'pendente'
                          ? 'Pendente'
                          : 'Bloqueado'}
                      {m.status === 'aprovado' && (m.online ? ' · online' : ' · offline')}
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

        {aba === 'historico' && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">Histórico de corridas</h2>
            <div className="mb-4 grid gap-2 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative sm:col-span-2 lg:col-span-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  placeholder="Passageiro, telefone, origem, destino…"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  className="w-full rounded-md border border-input bg-background py-2 pl-10 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <select
                value={filtroStatus}
                onChange={(e) => setFiltroStatus(e.target.value)}
                className="rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                className="rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
              <input
                type="date"
                value={dataFim}
                onChange={(e) => setDataFim(e.target.value)}
                aria-label="Até"
                className="rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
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
            <h2 className="mb-4 text-lg font-semibold">Aprovação de motoristas</h2>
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
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Nenhum cadastro pendente ou bloqueado.
              </p>
            )}
            <div className="grid gap-3 lg:grid-cols-2">
              {(pendentes.data ?? []).map((m) => (
                <div key={m.id} className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{m.nome}</p>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium',
                        m.status === 'pendente'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-red-100 text-red-800',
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

        {aba === 'config' && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">Configurações</h2>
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
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <h3 className="font-medium">Tarifa</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Preço = maior entre o mínimo e (base + por km × distância + por minuto ×
                    tempo).
                  </p>
                  <div className="mt-4 space-y-3">
                    {(
                      [
                        ['base', 'Bandeirada (base)'],
                        ['por_km', 'Por km'],
                        ['por_minuto', 'Por minuto'],
                        ['minimo', 'Valor mínimo'],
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
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <h3 className="font-medium">Cobertura</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Cidade atendida e bairros cobertos.
                  </p>
                  <div className="mt-4 space-y-3">
                    <label className="block text-sm font-medium">
                      Cidade
                      <input
                        type="text"
                        required
                        value={coberturaForm.cidade}
                        onChange={(e) =>
                          setCoberturaForm({ ...coberturaForm, cidade: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      Bairros (separados por vírgula)
                      <textarea
                        rows={5}
                        value={bairrosTexto}
                        onChange={(e) => setBairrosTexto(e.target.value)}
                        className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      URL do app (para o link de acompanhamento)
                      <input
                        type="url"
                        placeholder="https://seu-app.vercel.app"
                        value={appUrlForm}
                        onChange={(e) => setAppUrlForm(e.target.value)}
                        className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Usada para montar o link de acompanhamento enviado ao passageiro
                      (/acompanhar?id=…).
                    </p>
                  </div>
                </div>

                <div className="lg:col-span-2">
                  <button
                    type="submit"
                    disabled={salvandoConfig}
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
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

              <div className="mt-4 rounded-xl border border-border bg-card p-4 shadow-sm">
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
                      className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                      className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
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
                      className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                  </label>
                  <div className="flex items-end gap-2">
                    <button
                      type="submit"
                      disabled={salvarTarifaBairro.isPending}
                      className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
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
                  <p className="mt-4 rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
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
                                ? 'border-amber-300 text-amber-800 hover:bg-amber-50'
                                : 'border-emerald-300 text-emerald-800 hover:bg-emerald-50',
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
          </section>
        )}

        {aba === 'resumo' && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">Resumo do dia</h2>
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
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <CarTaxiFront className="h-4 w-4" /> Corridas hoje
                  </p>
                  <p className="mt-1 text-3xl font-bold">{resumoDia.total}</p>
                </div>
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Check className="h-4 w-4" /> Concluídas
                  </p>
                  <p className="mt-1 text-3xl font-bold text-emerald-600">
                    {resumoDia.concluidas}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <X className="h-4 w-4" /> Canceladas
                  </p>
                  <p className="mt-1 text-3xl font-bold text-destructive">
                    {resumoDia.canceladas}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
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
