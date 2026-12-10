import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CalendarClock,
  CarTaxiFront,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Navigation,
  Phone,
  Route,
  ThumbsDown,
  User,
  Users,
  X,
} from 'lucide-react';
import { cn, formatBRL, formatDateTime } from '../lib/utils';
import { maskTelefone, statusBadge, statusLabel } from '../lib/mob';

const DRIVER_ACTION_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mob-driver-action`;

interface Oferta {
  corridaId: string | null;
  motoristaId: string | null;
  origem: string;
  origemBairro: string | null;
  origemLat: number | null;
  origemLng: number | null;
  destino: string;
  destinoBairro: string | null;
  distanciaKm: number | null;
  tempoMin: number | null;
  preco: number | null;
  passageiroNome: string | null;
  passageiroTelefone: string | null;
  qtdPassageiros: number | null;
  agendadaPara: string | null;
  statusCorrida: string | null;
  statusDespacho: string | null;
  motoristaNome: string | null;
  carro: string | null;
  criadoEm: string | null;
}

function rotuloStatusCorrida(status: string | null): string {
  if (!status) return '—';
  return statusLabel(status);
}

function badgeStatusCorrida(status: string | null): string {
  if (!status) return 'bg-muted text-muted-foreground';
  return statusBadge(status);
}

function traduzErroOferta(erro: string | undefined, statusDespacho?: string | null): string {
  switch (erro) {
    case 'token_invalido':
      return 'Link inválido ou expirado. Peça à central um novo link de oferta.';
    case 'despacho_ja_respondido':
      return 'Esta oferta já foi respondida.';
    case 'corrida_ja_atendida':
      return 'Esta corrida já foi atendida por outro motorista.';
    case 'acao_invalida':
      return 'Ação inválida.';
    case 'transicao_invalida':
    case 'status_invalido':
      return 'Esta ação não vale para o status atual da corrida. Atualize a página e use o botão indicado para o andamento atual.';
    case 'motorista_diferente':
      return 'Esta oferta pertence a outro motorista.';
    case 'acao_falhou':
      return 'A ação não foi aceita pela central. Tente novamente.';
    default:
      if (statusDespacho === 'aceito') return 'Esta oferta já foi aceita.';
      if (statusDespacho === 'recusado') return 'Esta oferta já foi recusada.';
      if (statusDespacho === 'expirado') return 'Esta oferta expirou.';
      return erro ?? 'Não foi possível carregar a oferta.';
  }
}

function normalizarOferta(data: Record<string, unknown>): Oferta {
  const corrida = (data.corrida ?? data.oferta ?? data) as Record<string, unknown>;
  const motorista = (data.motorista ?? {}) as Record<string, unknown>;
  const passageiro = (data.passageiro ?? corrida.passageiro ?? {}) as Record<string, unknown>;
  const nome = (v: unknown) => (typeof v === 'string' ? v : null);
  const num = (v: unknown) => (typeof v === 'number' ? v : v != null ? Number(v) : null);
  return {
    corridaId: nome(corrida.id ?? data.corrida_id) ?? null,
    motoristaId:
      nome(motorista.id ?? corrida.motorista_id ?? data.motorista_id) ?? null,
    origem: nome(corrida.origem_texto ?? corrida.origem) ?? 'Origem não informada',
    origemBairro: nome(corrida.origem_bairro) ?? null,
    origemLat: num(corrida.origem_lat),
    origemLng: num(corrida.origem_lng),
    destino: nome(corrida.destino_texto ?? corrida.destino) ?? 'Destino não informado',
    destinoBairro: nome(corrida.destino_bairro) ?? null,
    distanciaKm: num(corrida.distancia_km ?? data.distancia_km),
    tempoMin: num(corrida.tempo_min ?? data.tempo_min),
    preco: num(corrida.preco ?? data.preco),
    passageiroNome:
      nome(passageiro.nome ?? corrida.passageiro_nome ?? data.passageiro_nome) ?? null,
    passageiroTelefone:
      nome(passageiro.telefone ?? corrida.passageiro_telefone) ?? null,
    qtdPassageiros: num(corrida.qtd_passageiros),
    agendadaPara: nome(corrida.agendada_para) ?? null,
    statusCorrida: nome(corrida.status ?? data.status_corrida) ?? null,
    statusDespacho: nome(data.status ?? corrida.status_despacho) ?? null,
    motoristaNome: nome(motorista.nome) ?? null,
    carro: [nome(motorista.carro_modelo), nome(motorista.carro_cor), nome(motorista.carro_placa)]
      .filter(Boolean)
      .join(' · ') || null,
    criadoEm: nome(corrida.created_at ?? data.criado_em) ?? null,
  };
}

type Fase = 'carregando' | 'oferta' | 'aceita' | 'recusada' | 'concluida' | 'erro';

export default function Motorista() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const [fase, setFase] = useState<Fase>('carregando');
  const [oferta, setOferta] = useState<Oferta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [acaoEmAndamento, setAcaoEmAndamento] = useState<string | null>(null);
  const [mensagemAcao, setMensagemAcao] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [gpsStatus, setGpsStatus] = useState<
    'inativo' | 'ativo' | 'sem-permissao' | 'indisponivel'
  >('inativo');
  const gpsUltimoEnvioRef = useRef(0);

  /** Envia a posição ao servidor (throttle local de 12s, salvo envio imediato). */
  const enviarLocalizacao = useCallback(
    async (lat: number, lng: number, imediato = false) => {
      if (!token) return;
      const agora = Date.now();
      if (!imediato && agora - gpsUltimoEnvioRef.current < 12_000) return;
      gpsUltimoEnvioRef.current = agora;
      try {
        const resp = await fetch(DRIVER_ACTION_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, acao: 'localizacao', lat, lng }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
        };
        if (resp.ok && data.ok !== false) setGpsStatus('ativo');
      } catch {
        // Falha no envio nunca trava a página; o próximo ciclo tenta de novo.
      }
    },
    [token],
  );

  // GPS ao vivo: envia a posição enquanto online e a fase for oferta/aceita.
  const rastrearGps = online && (fase === 'oferta' || fase === 'aceita');
  useEffect(() => {
    if (!rastrearGps) {
      setGpsStatus('inativo');
      return;
    }
    if (!('geolocation' in navigator)) {
      setGpsStatus('indisponivel');
      return;
    }
    const onErro = (err: GeolocationPositionError) => {
      if (err.code === err.PERMISSION_DENIED) setGpsStatus('sem-permissao');
    };
    // Posição imediata ao ficar online / aceitar a corrida.
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        enviarLocalizacao(pos.coords.latitude, pos.coords.longitude, true),
      onErro,
      { enableHighAccuracy: true, timeout: 15_000 },
    );
    const watchId = navigator.geolocation.watchPosition(
      (pos) => enviarLocalizacao(pos.coords.latitude, pos.coords.longitude),
      onErro,
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 5_000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [rastrearGps, enviarLocalizacao]);

  const carregarOferta = useCallback(async () => {
    if (!token) {
      setErro('Link sem token. Abra o link enviado pela central no WhatsApp.');
      setFase('erro');
      return;
    }
    setFase('carregando');
    setErro(null);
    try {
      const resp = await fetch(
        `${DRIVER_ACTION_URL}?token=${encodeURIComponent(token)}`,
      );
      const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (!resp.ok || data.ok === false) {
        const msg = traduzErroOferta(
          typeof data.erro === 'string' ? data.erro : undefined,
          typeof data.status === 'string' ? data.status : null,
        );
        setErro(msg);
        setFase('erro');
        return;
      }
      const ofertaNormalizada = normalizarOferta(data);
      setOferta(ofertaNormalizada);
      if (ofertaNormalizada.statusDespacho === 'aceito') {
        setFase('aceita');
      } else if (ofertaNormalizada.statusDespacho === 'recusado') {
        setErro('Esta oferta já foi recusada.');
        setFase('erro');
      } else if (ofertaNormalizada.statusDespacho === 'expirado') {
        setErro('Esta oferta expirou.');
        setFase('erro');
      } else if (
        ofertaNormalizada.statusCorrida &&
        ['concluida', 'cancelada'].includes(ofertaNormalizada.statusCorrida)
      ) {
        setErro(
          ofertaNormalizada.statusCorrida === 'concluida'
            ? 'Esta corrida já foi concluída.'
            : 'Esta corrida foi cancelada.',
        );
        setFase('erro');
      } else {
        setFase('oferta');
      }
    } catch {
      setErro('Falha de conexão. Verifique a internet e tente novamente.');
      setFase('erro');
    }
  }, [token]);

  useEffect(() => {
    carregarOferta();
  }, [carregarOferta]);

  async function chamarAcao(
    acao: string,
  ): Promise<{ ok: boolean; erro?: string; status?: string }> {
    setAcaoEmAndamento(acao);
    setMensagemAcao(null);
    setErroAcao(null);
    try {
      const resp = await fetch(DRIVER_ACTION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, acao }),
      });
      const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (!resp.ok || data.ok === false) {
        return {
          ok: false,
          erro:
            typeof data.erro === 'string'
              ? traduzErroOferta(data.erro)
              : 'A ação não foi aceita.',
        };
      }
      return {
        ok: true,
        status: typeof data.status === 'string' ? data.status : undefined,
      };
    } catch {
      return { ok: false, erro: 'Falha de conexão. Tente novamente.' };
    } finally {
      setAcaoEmAndamento(null);
    }
  }

  async function aceitar() {
    const r = await chamarAcao('aceitar');
    if (r.ok) {
      setFase('aceita');
      setMensagemAcao('Corrida aceita! Dirija-se ao ponto de embarque.');
    } else {
      setErro(r.erro ?? 'Não foi possível aceitar a corrida.');
      setFase('erro');
    }
  }

  async function recusar() {
    if (!window.confirm('Recusar esta corrida? Ela será oferecida a outro motorista.')) return;
    const r = await chamarAcao('recusar');
    if (r.ok) {
      setFase('recusada');
    } else {
      setErro(r.erro ?? 'Não foi possível recusar a corrida.');
      setFase('erro');
    }
  }

  /**
   * Botões de andamento (a_caminho, cheguei, iniciada, finalizada).
   * Em caso de sucesso, a tela passa a mostrar o novo status devolvido pelo
   * servidor; em caso de erro (ex.: ação fora de ordem, recusada pelo
   * servidor), a mensagem aparece sem travar a página e o botão correto
   * continua visível, porque o status não muda.
   */
  async function executarAndamento(
    acao: 'a_caminho' | 'cheguei' | 'iniciada' | 'finalizada',
    mensagemOk: string,
  ) {
    const r = await chamarAcao(acao);
    if (r.ok) {
      if (r.status) {
        setOferta((o) => (o ? { ...o, statusCorrida: r.status ?? null } : o));
      } else {
        await carregarOferta();
      }
      setMensagemAcao(mensagemOk);
      if (acao === 'finalizada') setFase('concluida');
    } else {
      setErroAcao(r.erro ?? 'Não foi possível executar esta ação.');
    }
  }

  async function alternarOnline() {
    const novo = !online;
    const r = await chamarAcao(novo ? 'online' : 'offline');
    if (r.ok) {
      setOnline(novo);
      setMensagemAcao(novo ? 'Você está online e pode receber corridas.' : 'Você está offline.');
    } else {
      setMensagemAcao(
        'Não foi possível mudar o status online/offline por aqui. Avise a central.',
      );
    }
  }

  // Botões de andamento conforme o status atual da corrida. O servidor é a
  // autoridade da ordem: se recusar, a página mostra o erro e o botão
  // correto continua visível (o status não muda).
  const statusCorrida = oferta?.statusCorrida ?? null;
  const mostrarACaminho = statusCorrida === 'aceita';
  const mostrarCheguei = statusCorrida === 'a_caminho';
  const mostrarIniciada =
    statusCorrida === 'aceita' || statusCorrida === 'a_caminho' || statusCorrida === 'cheguei';
  const mostrarFinalizada = statusCorrida === 'em_andamento';
  const bannerAndamento =
    statusCorrida === 'a_caminho'
      ? 'Você está a caminho do embarque'
      : statusCorrida === 'cheguei'
        ? 'Você chegou ao local de embarque'
        : statusCorrida === 'em_andamento'
          ? 'Viagem em andamento'
          : 'Corrida aceita — dirija-se ao embarque';

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <CarTaxiFront className="h-8 w-8" />
          </div>
          <h1 className="text-xl font-bold">Sennx Mobilidade</h1>
          <p className="text-sm text-muted-foreground">Oferta de corrida — Marataízes/ES</p>
        </div>

        {fase === 'carregando' && (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card p-8 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Carregando a oferta…
          </div>
        )}

        {fase === 'erro' && (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-destructive" />
            <h2 className="mt-3 font-semibold">Não foi possível abrir a oferta</h2>
            <p className="mt-1 text-sm text-muted-foreground">{erro}</p>
            <button
              type="button"
              onClick={carregarOferta}
              className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {fase === 'recusada' && (
          <div className="rounded-2xl border border-border bg-card p-6 text-center">
            <ThumbsDown className="mx-auto h-8 w-8 text-muted-foreground" />
            <h2 className="mt-3 font-semibold">Corrida recusada</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              A oferta foi recusada e a corrida será oferecida a outro motorista. Fique atento às
              próximas ofertas no WhatsApp.
            </p>
          </div>
        )}

        {fase === 'concluida' && (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-6 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
            <h2 className="mt-3 font-semibold text-emerald-900">Corrida concluída!</h2>
            <p className="mt-1 text-sm text-emerald-800">
              {oferta?.preco != null
                ? `Valor de ${formatBRL(oferta.preco)} registrado para pagamento via Pix.`
                : 'Pagamento via Pix registrado.'}{' '}
              Obrigado por dirigir com a Sennx Mobilidade.
            </p>
          </div>
        )}

        {(fase === 'oferta' || fase === 'aceita') && oferta && (
          <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-xs font-medium',
                  badgeStatusCorrida(oferta.statusCorrida ?? 'despachada'),
                )}
              >
                {rotuloStatusCorrida(oferta.statusCorrida ?? 'despachada')}
              </span>
              {oferta.criadoEm && (
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(oferta.criadoEm)}
                </span>
              )}
            </div>

            <div className="mt-4 space-y-3">
              <p className="flex items-start gap-2 text-sm">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>
                  <strong>Origem:</strong> {oferta.origem}
                  {oferta.origemBairro ? ` (${oferta.origemBairro})` : ''}
                </span>
              </p>
              <p className="flex items-start gap-2 text-sm">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <span>
                  <strong>Destino:</strong> {oferta.destino}
                  {oferta.destinoBairro ? ` (${oferta.destinoBairro})` : ''}
                </span>
              </p>
              <p className="flex items-center gap-2 text-sm">
                <Route className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span>
                  {oferta.distanciaKm != null
                    ? `${Number(oferta.distanciaKm).toFixed(1)} km`
                    : 'Distância não informada'}
                </span>
              </p>
              <p className="flex items-center gap-2 text-sm">
                <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span>
                  {oferta.tempoMin != null
                    ? `Cerca de ${oferta.tempoMin} min`
                    : 'Tempo não informado'}
                </span>
              </p>
              <p className="flex items-center gap-2 text-sm">
                <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span>
                  Passageiro: <strong>{oferta.passageiroNome ?? 'Passageiro'}</strong>
                </span>
              </p>
              <p className="flex items-center gap-2 text-sm">
                <Phone className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span>Contato: {maskTelefone(oferta.passageiroTelefone)}</span>
              </p>
              <p className="flex items-center gap-2 text-sm">
                <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span>
                  Horário:{' '}
                  <strong>
                    {oferta.agendadaPara ? formatDateTime(oferta.agendadaPara) : 'Agora'}
                  </strong>
                </span>
              </p>
              {oferta.qtdPassageiros != null && (
                <p className="flex items-center gap-2 text-sm">
                  <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span>
                    Passageiros: <strong>{oferta.qtdPassageiros}</strong>
                  </span>
                </p>
              )}
              {oferta.origemLat != null && oferta.origemLng != null && (
                <p className="flex items-center gap-2 text-sm">
                  <Navigation className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <a
                    href={`https://www.google.com/maps?q=${oferta.origemLat},${oferta.origemLng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-primary underline"
                  >
                    Ver localização compartilhada pelo passageiro no mapa
                  </a>
                </p>
              )}
            </div>

            <div className="mt-5 rounded-xl bg-accent/60 p-4 text-center">
              <p className="text-xs font-medium uppercase tracking-wide text-accent-foreground">
                Valor da corrida
              </p>
              <p className="mt-1 text-3xl font-bold text-accent-foreground">
                {formatBRL(oferta.preco)}
              </p>
            </div>

            {mensagemAcao && (
              <div className="mt-4 flex items-start gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                <Check className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{mensagemAcao}</span>
              </div>
            )}

            {erroAcao && (
              <div className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{erroAcao}</span>
              </div>
            )}

            <div
              className={cn(
                'mt-4 flex items-start gap-2 rounded-md px-3 py-2 text-sm',
                gpsStatus === 'ativo' &&
                  'border border-emerald-300 bg-emerald-50 text-emerald-800',
                gpsStatus === 'sem-permissao' &&
                  'border border-amber-300 bg-amber-50 text-amber-800',
                gpsStatus === 'indisponivel' &&
                  'border border-border bg-muted/50 text-muted-foreground',
                gpsStatus === 'inativo' &&
                  'border border-border bg-muted/50 text-muted-foreground',
              )}
            >
              <Navigation className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {gpsStatus === 'ativo' && 'GPS ativo — compartilhando localização'}
                {gpsStatus === 'sem-permissao' &&
                  'GPS sem permissão — ative a localização do navegador para o despacho por distância'}
                {gpsStatus === 'indisponivel' && 'GPS indisponível neste navegador'}
                {gpsStatus === 'inativo' &&
                  'GPS pausado — fique online para compartilhar sua localização.'}
              </span>
            </div>

            {fase === 'oferta' && (
              <div className="mt-5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={acaoEmAndamento !== null}
                  onClick={aceitar}
                  className="flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                >
                  {acaoEmAndamento === 'aceitar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  Aceitar
                </button>
                <button
                  type="button"
                  disabled={acaoEmAndamento !== null}
                  onClick={recusar}
                  className="flex items-center justify-center gap-2 rounded-md border border-destructive/40 px-4 py-3 text-sm font-medium text-destructive hover:bg-destructive/10 disabled:opacity-60"
                >
                  {acaoEmAndamento === 'recusar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <X className="h-4 w-4" />
                  )}
                  Recusar
                </button>
              </div>
            )}

            {fase === 'aceita' && (
              <div className="mt-5 space-y-3">
                <p className="rounded-md bg-teal-50 px-3 py-2 text-center text-sm font-medium text-teal-800">
                  {bannerAndamento}
                </p>
                {mostrarACaminho && (
                  <button
                    type="button"
                    disabled={acaoEmAndamento !== null}
                    onClick={() =>
                      executarAndamento(
                        'a_caminho',
                        'Você está a caminho do embarque. O passageiro foi avisado.',
                      )
                    }
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-primary px-4 py-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                  >
                    {acaoEmAndamento === 'a_caminho' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Navigation className="h-4 w-4" />
                    )}
                    A caminho
                  </button>
                )}
                {mostrarCheguei && (
                  <button
                    type="button"
                    disabled={acaoEmAndamento !== null}
                    onClick={() =>
                      executarAndamento(
                        'cheguei',
                        'Você chegou ao local de embarque. O passageiro foi avisado.',
                      )
                    }
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-primary px-4 py-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                  >
                    {acaoEmAndamento === 'cheguei' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <MapPin className="h-4 w-4" />
                    )}
                    Cheguei ao local
                  </button>
                )}
                {mostrarIniciada && (
                  <button
                    type="button"
                    disabled={acaoEmAndamento !== null}
                    onClick={() =>
                      executarAndamento('iniciada', 'Viagem iniciada. Boa viagem!')
                    }
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-teal-600 px-4 py-3 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
                  >
                    {acaoEmAndamento === 'iniciada' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CarTaxiFront className="h-4 w-4" />
                    )}
                    Viagem iniciada
                  </button>
                )}
                {mostrarFinalizada && (
                  <button
                    type="button"
                    disabled={acaoEmAndamento !== null}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Finalizar esta viagem? O pagamento via Pix será registrado.',
                        )
                      ) {
                        void executarAndamento(
                          'finalizada',
                          'Viagem finalizada! Valor registrado para pagamento via Pix.',
                        );
                      }
                    }}
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-3 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {acaoEmAndamento === 'finalizada' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Viagem finalizada
                  </button>
                )}

                <div className="flex items-center justify-between rounded-md border border-input px-3 py-2">
                  <span className="text-sm font-medium">
                    Status: {online ? 'Online' : 'Offline'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={online}
                    aria-label="Disponível para corridas"
                    disabled={acaoEmAndamento !== null}
                    onClick={alternarOnline}
                    className={cn(
                      'relative h-6 w-11 rounded-full transition-colors disabled:opacity-60',
                      online ? 'bg-primary' : 'bg-muted',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                        online ? 'left-[22px]' : 'left-0.5',
                      )}
                    />
                  </button>
                </div>
                <p className="text-center text-xs text-muted-foreground">
                  Desligar o online pausa o recebimento de novas ofertas.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
