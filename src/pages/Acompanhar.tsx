import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Car,
  CarTaxiFront,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  MapPin,
  Navigation,
  QrCode,
  Route,
  XCircle,
} from 'lucide-react';
import { cn, formatBRL, formatDateTime } from '../lib/utils';
import { formatarDistanciaKm, haversineKm } from '../lib/gps';
import { statusBadge, statusLabel } from '../lib/mob';
import MapaCorrida from '../components/MapaCorrida';
import ThemeToggle from '../components/ThemeToggle';

const TRACKING_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mob-tracking`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

interface CorridaTracking {
  id: string;
  status: string;
  preco: number | null;
  distancia_km: number | null;
  tempo_min: number | null;
  origem_texto: string;
  origem_lat: number | null;
  origem_lng: number | null;
  origem_bairro: string | null;
  destino_texto: string;
  destino_lat: number | null;
  destino_lng: number | null;
  destino_bairro: string | null;
  aceita_at: string | null;
  concluida_at: string | null;
}

interface MotoristaTracking {
  id: string;
  nome: string | null;
  carro_modelo: string | null;
  carro_cor: string | null;
  carro_placa: string | null;
  lat: number | null;
  lng: number | null;
  ultima_localizacao_at: string | null;
}

interface PagamentoTracking {
  meio: string | null;
  valor: number | null;
  status: string | null;
  copia_e_cola: string | null;
  cobranca_obs: string | null;
}

interface TrackingData {
  corrida: CorridaTracking;
  motorista: MotoristaTracking | null;
  passageiro_nome: string | null;
  pagamento: PagamentoTracking | null;
  /** Distância do motorista até o embarque (ou até o destino, quando em andamento). Null sem GPS. */
  distancia_km: number | null;
  /** Tempo estimado de chegada ao alvo, em minutos. Null sem GPS. */
  tempo_estimado_min: number | null;
  /** Alvo da estimativa: 'embarque' ou 'destino' (corrida em andamento). Null sem GPS. */
  alvo: 'embarque' | 'destino' | null;
}

type Estado = 'carregando' | 'ok' | 'nao-encontrada' | 'erro';

function tituloPorStatus(status: string): string {
  switch (status) {
    case 'aceita':
    case 'a_caminho':
      return 'Seu motorista está a caminho';
    case 'cheguei':
      return 'Seu motorista chegou ao embarque';
    case 'em_andamento':
      return 'Corrida em andamento';
    case 'concluida':
      return 'Corrida concluída';
    case 'cancelada':
      return 'Corrida cancelada';
    case 'sem_motorista':
      return 'Nenhum motorista disponível';
    default:
      return 'Aguardando um motorista';
  }
}

export default function Acompanhar() {
  const [params] = useSearchParams();
  const id = params.get('id');
  const [estado, setEstado] = useState<Estado>('carregando');
  const [dados, setDados] = useState<TrackingData | null>(null);
  const [erroMsg, setErroMsg] = useState<string | null>(null);
  const dadosRef = useRef<TrackingData | null>(null);

  const buscar = useCallback(async () => {
    if (!id) {
      setEstado('nao-encontrada');
      return;
    }
    try {
      const resp = await fetch(
        `${TRACKING_URL}?id=${encodeURIComponent(id)}`,
        {
          headers: {
            apikey: ANON_KEY,
            Authorization: `Bearer ${ANON_KEY}`,
          },
        },
      );
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        erro?: string;
        corrida?: CorridaTracking;
        motorista?: MotoristaTracking | null;
        passageiro_nome?: string | null;
        pagamento?: PagamentoTracking | null;
        distancia_km?: number | null;
        tempo_estimado_min?: number | null;
        alvo?: string | null;
      };
      if (!resp.ok || data.ok === false || !data.corrida) {
        if (dadosRef.current && data.erro !== 'corrida_nao_encontrada') return;
        if (data.erro === 'corrida_nao_encontrada') {
          setEstado('nao-encontrada');
        } else {
          setErroMsg('Não foi possível carregar o acompanhamento.');
          setEstado('erro');
        }
        return;
      }
      setDados({
        corrida: data.corrida,
        motorista: data.motorista ?? null,
        passageiro_nome: data.passageiro_nome ?? null,
        pagamento: data.pagamento ?? null,
        distancia_km:
          typeof data.distancia_km === 'number' && Number.isFinite(data.distancia_km)
            ? data.distancia_km
            : null,
        tempo_estimado_min:
          typeof data.tempo_estimado_min === 'number' &&
          Number.isFinite(data.tempo_estimado_min)
            ? data.tempo_estimado_min
            : null,
        alvo:
          data.alvo === 'embarque' || data.alvo === 'destino' ? data.alvo : null,
      });
      dadosRef.current = {
        corrida: data.corrida,
        motorista: data.motorista ?? null,
        passageiro_nome: data.passageiro_nome ?? null,
        pagamento: data.pagamento ?? null,
        distancia_km: typeof data.distancia_km === 'number' ? data.distancia_km : null,
        tempo_estimado_min: typeof data.tempo_estimado_min === 'number' ? data.tempo_estimado_min : null,
        alvo: data.alvo === 'embarque' || data.alvo === 'destino' ? data.alvo : null,
      };
      setEstado('ok');
    } catch {
      if (dadosRef.current) return; // polling: mantém a última tela boa
      setErroMsg('Falha de conexão. Verifique a internet e tente novamente.');
      setEstado('erro');
    }
  }, [id]);

  const [qrPix, setQrPix] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    buscar();
    const intervalo = window.setInterval(buscar, 10_000);
    return () => window.clearInterval(intervalo);
  }, [buscar]);

  // Gera o QR Code do Pix a partir do copia e cola da corrida.
  const copiaECola = dados?.pagamento?.copia_e_cola ?? null;
  useEffect(() => {
    if (!copiaECola) {
      setQrPix(null);
      return;
    }
    let ativo = true;
    QRCode.toDataURL(copiaECola, { width: 256, margin: 1 })
      .then((url) => {
        if (ativo) setQrPix(url);
      })
      .catch(() => {
        if (ativo) setQrPix(null);
      });
    return () => {
      ativo = false;
    };
  }, [copiaECola]);

  async function copiarCopiaECola() {
    if (!copiaECola) return;
    try {
      await navigator.clipboard.writeText(copiaECola);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = copiaECola;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* copia manual do texto visível */ }
      document.body.removeChild(ta);
    }
    setCopiado(true);
    window.setTimeout(() => setCopiado(false), 2000);
  }

  const distanciaMotoristaOrigem = useMemo(() => {
    const c = dados?.corrida;
    const m = dados?.motorista;
    if (
      !c ||
      !m ||
      m.lat == null ||
      m.lng == null ||
      c.origem_lat == null ||
      c.origem_lng == null
    ) {
      return null;
    }
    return haversineKm(m.lat, m.lng, c.origem_lat, c.origem_lng);
  }, [dados]);

  // Estimativa vinda do backend (mob-tracking); se o backend ainda não enviar
  // os campos, usa a distância em linha reta calculada no cliente como fallback.
  const distanciaEstimada = dados?.distancia_km ?? distanciaMotoristaOrigem;
  const tempoEstimado = dados?.tempo_estimado_min ?? null;
  const alvoEstimativa =
    dados?.alvo ?? (distanciaMotoristaOrigem != null ? 'embarque' : null);
  // A estimativa só faz sentido enquanto o motorista está a caminho ou a
  // corrida está em andamento; depois de concluída/cancelada ela é ocultada.
  const mostrarEstimativa =
    dados?.motorista != null &&
    ['aceita', 'a_caminho', 'cheguei', 'em_andamento'].includes(dados.corrida.status);

  const etapaAtual = (() => {
    switch (dados?.corrida.status) {
      case 'aceita':
      case 'a_caminho':
        return 1;
      case 'cheguei':
        return 2;
      case 'em_andamento':
        return 3;
      case 'concluida':
        return 4;
      default:
        return 0;
    }
  })();
  const etapas = ['Aguardando', 'A caminho', 'Chegou', 'Em corrida', 'Concluída'];

  return (
    <div className="relative flex min-h-screen justify-center bg-background px-3 py-5 sm:p-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-lg">
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500 to-sky-600 text-white shadow-lg shadow-teal-600/35">
            <CarTaxiFront className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold leading-tight">Sennx Mobilidade</h1>
            <p className="text-xs text-muted-foreground">Acompanhar corrida — Marataízes/ES</p>
          </div>
        </div>

        {estado === 'carregando' && (
          <div className="flex items-center justify-center gap-2 rounded-[2rem] border border-border/70 bg-card/90 p-8 shadow-lg backdrop-blur text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Carregando a corrida…
          </div>
        )}

        {estado === 'nao-encontrada' && (
          <div className="rounded-[2rem] border border-border/70 bg-card/90 p-6 text-center shadow-[0_25px_60px_-20px_rgba(13,148,136,0.45)] backdrop-blur">
            <AlertCircle className="mx-auto h-8 w-8 text-muted-foreground" />
            <h2 className="mt-3 font-semibold">Corrida não encontrada</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Confira o link enviado pela central ou peça um novo link de acompanhamento.
            </p>
          </div>
        )}

        {estado === 'erro' && (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-destructive" />
            <h2 className="mt-3 font-semibold">Não foi possível carregar</h2>
            <p className="mt-1 text-sm text-muted-foreground">{erroMsg}</p>
            <button
              type="button"
              onClick={buscar}
              className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {estado === 'ok' && dados && (
          <div className="space-y-4">
            {/* Mapa em destaque, com status e estimativa sobrepostos */}
            <div className="relative">
              <MapaCorrida
                origem={
                  dados.corrida.origem_lat != null && dados.corrida.origem_lng != null
                    ? {
                        lat: dados.corrida.origem_lat,
                        lng: dados.corrida.origem_lng,
                        texto: dados.corrida.origem_texto,
                      }
                    : null
                }
                destino={
                  dados.corrida.destino_lat != null && dados.corrida.destino_lng != null
                    ? {
                        lat: dados.corrida.destino_lat,
                        lng: dados.corrida.destino_lng,
                        texto: dados.corrida.destino_texto,
                      }
                    : null
                }
                motorista={
                  dados.motorista && dados.motorista.lat != null && dados.motorista.lng != null
                    ? {
                        lat: dados.motorista.lat,
                        lng: dados.motorista.lng,
                        nome: dados.motorista.nome,
                        carro: [dados.motorista.carro_modelo, dados.motorista.carro_cor, dados.motorista.carro_placa]
                          .filter(Boolean)
                          .join(' · '),
                      }
                    : null
                }
                altura="min(52vh, 420px)"
                semLegenda
              />
              <div className="pointer-events-none absolute left-3 top-3 z-[1001] flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  {tituloPorStatus(dados.corrida.status)}
                </span>
                {mostrarEstimativa && (distanciaEstimada != null || tempoEstimado != null) && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/90 px-3 py-1.5 text-xs font-semibold text-teal-800 shadow-lg backdrop-blur">
                    <Navigation className="h-3.5 w-3.5" />
                    {distanciaEstimada != null ? formatarDistanciaKm(distanciaEstimada) : ''}
                    {tempoEstimado != null ? ` · ~${Math.round(tempoEstimado)} min` : ''}
                    {alvoEstimativa === 'destino' ? ' até o destino' : ' até você'}
                  </span>
                )}
              </div>
              <span className="pointer-events-none absolute bottom-3 right-3 z-[1001] rounded-full bg-slate-900/70 px-2.5 py-1 text-[10px] font-medium text-white backdrop-blur">
                Atualiza a cada 10s
              </span>
            </div>

            <div className="rounded-[2rem] border border-border/70 bg-card/90 p-5 shadow-[0_25px_60px_-20px_rgba(13,148,136,0.45)] backdrop-blur sm:p-6">
              {/* Progresso da corrida */}
              {dados.corrida.status !== 'cancelada' && dados.corrida.status !== 'sem_motorista' && (
                <div className="mb-5">
                  <div className="flex items-center">
                    {etapas.map((etapa, i) => (
                      <div key={etapa} className={cn('flex items-center', i < etapas.length - 1 && 'flex-1')}>
                        <span
                          className={cn(
                            'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold transition-colors',
                            i < etapaAtual
                              ? 'bg-teal-600 text-white'
                              : i === etapaAtual
                                ? 'bg-gradient-to-br from-teal-500 to-sky-600 text-white ring-4 ring-teal-500/25'
                                : 'bg-muted text-muted-foreground',
                          )}
                        >
                          {i < etapaAtual ? <Check className="h-3.5 w-3.5" /> : i + 1}
                        </span>
                        {i < etapas.length - 1 && (
                          <span
                            className={cn(
                              'mx-1 h-1 flex-1 rounded-full',
                              i < etapaAtual ? 'bg-teal-600' : 'bg-muted',
                            )}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="mt-1.5 flex justify-between text-[10px] font-medium text-muted-foreground">
                    {etapas.map((etapa, i) => (
                      <span key={etapa} className={cn(i === etapaAtual && 'font-bold text-teal-700 dark:text-teal-300')}>
                        {etapa}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs font-medium',
                    statusBadge(dados.corrida.status),
                  )}
                >
                  {statusLabel(dados.corrida.status)}
                </span>
                <span className="text-xs text-muted-foreground">
                  Atualiza a cada 10s
                </span>
              </div>

              <h2 className="mt-3 flex items-center gap-2 text-lg font-semibold">
                {dados.corrida.status === 'concluida' ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                ) : dados.corrida.status === 'cancelada' ? (
                  <XCircle className="h-5 w-5 text-destructive" />
                ) : (
                  <Clock className="h-5 w-5 text-primary" />
                )}
                {tituloPorStatus(dados.corrida.status)}
              </h2>
              {mostrarEstimativa && alvoEstimativa === 'embarque' && distanciaEstimada != null && distanciaEstimada <= 0.5 && (
                <div className="mt-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 p-3 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  {distanciaEstimada <= 0.08 ? '📍 Seu motorista chegou! Vá ao local de embarque.' : `🚗 Motorista próximo — a cerca de ${Math.max(50, Math.round(distanciaEstimada*1000/50)*50)} m. Já pode ir para o embarque.`}
                </div>
              )}
              {dados.passageiro_nome && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Passageiro: {dados.passageiro_nome}
                </p>
              )}

              {dados.motorista && (
                <div className="mt-4 rounded-xl bg-accent/60 p-4">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <Car className="h-4 w-4 text-primary" />
                    {dados.motorista.nome ?? 'Motorista'}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {[dados.motorista.carro_modelo, dados.motorista.carro_cor]
                      .filter(Boolean)
                      .join(' · ')}
                    {dados.motorista.carro_placa
                      ? ` · placa ${dados.motorista.carro_placa}`
                      : ''}
                  </p>
                  {dados.motorista.ultima_localizacao_at && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Última localização: {formatDateTime(dados.motorista.ultima_localizacao_at)}
                    </p>
                  )}
                </div>
              )}

              {mostrarEstimativa && (
                <div className="mt-4 rounded-xl border border-primary/20 bg-primary/5 p-4">
                  {distanciaEstimada != null || tempoEstimado != null ? (
                    <>
                      <p className="flex items-center gap-2 text-sm font-medium">
                        <Navigation className="h-4 w-4 text-primary" />
                        {alvoEstimativa === 'destino'
                          ? 'Distância até o destino'
                          : 'Distância até o embarque'}
                      </p>
                      <p className="mt-1 text-2xl font-bold">
                        {distanciaEstimada != null
                          ? formatarDistanciaKm(distanciaEstimada)
                          : '—'}
                        {tempoEstimado != null && (
                          <span className="ml-2 text-base font-medium text-muted-foreground">
                            · ~{Math.round(tempoEstimado)} min
                          </span>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {alvoEstimativa === 'destino'
                          ? 'Tempo estimado até o destino.'
                          : 'Tempo estimado de chegada ao embarque.'}
                      </p>
                    </>
                  ) : (
                    <p className="flex items-start gap-2 text-xs text-muted-foreground">
                      <Navigation className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      Distância e tempo estimado aparecem quando o motorista compartilhar a
                      localização.
                    </p>
                  )}
                </div>
              )}

              <div className="relative mt-5 space-y-4 pl-1">
                <span className="absolute bottom-4 left-[13px] top-4 w-0.5 rounded bg-gradient-to-b from-teal-500 via-sky-500 to-rose-500 opacity-60" />
                <p className="relative flex items-start gap-3 text-sm">
                  <span className="z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-600 text-white ring-4 ring-teal-600/20">
                    <MapPin className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <span className="block text-[11px] font-bold uppercase tracking-wide text-teal-700 dark:text-teal-300">Origem</span>
                    {dados.corrida.origem_texto}
                    {dados.corrida.origem_bairro ? ` (${dados.corrida.origem_bairro})` : ''}
                  </span>
                </p>
                <p className="relative flex items-start gap-3 text-sm">
                  <span className="z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-600 text-white ring-4 ring-rose-600/20">
                    <MapPin className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <span className="block text-[11px] font-bold uppercase tracking-wide text-rose-700 dark:text-rose-300">Destino</span>
                    {dados.corrida.destino_texto}
                    {dados.corrida.destino_bairro ? ` (${dados.corrida.destino_bairro})` : ''}
                  </span>
                </p>
                <p className="relative flex items-center gap-3 pl-9 text-sm text-muted-foreground">
                  <Route className="h-4 w-4 shrink-0" />
                  <span>
                    {dados.corrida.distancia_km != null
                      ? `${Number(dados.corrida.distancia_km).toFixed(1)} km`
                      : 'Distância não informada'}
                    {dados.corrida.tempo_min != null
                      ? ` · cerca de ${dados.corrida.tempo_min} min`
                      : ''}
                  </span>
                </p>
              </div>

              <div className="mt-5 rounded-3xl bg-gradient-to-br from-teal-600 to-sky-700 p-4 text-center text-white shadow-lg shadow-teal-700/30">
                <p className="text-[11px] font-bold uppercase tracking-widest text-teal-100">
                  Valor da corrida
                </p>
                <p className="mt-1 text-3xl font-extrabold tracking-tight">
                  {formatBRL(dados.corrida.preco)}
                </p>
              </div>

              {dados.corrida.status === 'concluida' && dados.corrida.concluida_at && (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Concluída em {formatDateTime(dados.corrida.concluida_at)}
                </p>
              )}

              {dados.corrida.status === 'concluida' &&
                dados.pagamento?.meio === 'pix' && (
                  <div className="mt-5 rounded-3xl border border-border/70 bg-card/90 p-5 shadow-[0_10px_35px_-15px_rgba(13,148,136,0.35)] backdrop-blur transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_45px_-15px_rgba(13,148,136,0.45)]">
                    <h3 className="flex items-center gap-2 font-medium">
                      <QrCode className="h-5 w-5 text-primary" />
                      Pagamento via Pix
                    </h3>
                    {dados.pagamento.copia_e_cola ? (
                      <>
                        <p className="mt-3 text-center text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          Valor a pagar
                        </p>
                        <p className="mt-1 text-center text-2xl font-bold">
                          {formatBRL(dados.pagamento.valor ?? dados.corrida.preco)}
                        </p>
                        {qrPix && (
                          <img
                            src={qrPix}
                            alt="QR Code Pix para pagamento da corrida"
                            className="mx-auto mt-4 h-56 w-56 rounded-md border border-border bg-white"
                          />
                        )}
                        <p className="mt-4 text-xs font-medium text-muted-foreground">
                          Pix copia e cola
                        </p>
                        <p className="mt-1 break-all rounded-md bg-accent/60 p-3 text-xs">
                          {dados.pagamento.copia_e_cola}
                        </p>
                        <button
                          type="button"
                          onClick={() => void copiarCopiaECola()}
                          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                        >
                          {copiado ? (
                            <Check className="h-4 w-4" />
                          ) : (
                            <Copy className="h-4 w-4" />
                          )}
                          {copiado ? 'Copiado!' : 'Copiar'}
                        </button>
                      </>
                    ) : (
                      <p className="mt-3 text-sm text-muted-foreground">
                        {dados.pagamento.cobranca_obs ??
                          'Pagamento via Pix — a chave Pix ainda não foi cadastrada pela empresa.'}
                      </p>
                    )}
                  </div>
                )}
            </div>

          </div>
        )}
      </div>
    </div>
  );
}
