import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Car,
  CarTaxiFront,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Navigation,
  Route,
  XCircle,
} from 'lucide-react';
import { cn, formatBRL, formatDateTime } from '../lib/utils';
import { formatarDistanciaKm, haversineKm } from '../lib/gps';
import { statusBadge, statusLabel } from '../lib/mob';
import MapaCorrida from '../components/MapaCorrida';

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

interface TrackingData {
  corrida: CorridaTracking;
  motorista: MotoristaTracking | null;
  passageiro_nome: string | null;
}

type Estado = 'carregando' | 'ok' | 'nao-encontrada' | 'erro';

function tituloPorStatus(status: string): string {
  switch (status) {
    case 'aceita':
    case 'a_caminho':
      return 'Seu motorista está a caminho';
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
      };
      if (!resp.ok || data.ok === false || !data.corrida) {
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
      });
      setEstado('ok');
    } catch {
      setErroMsg('Falha de conexão. Verifique a internet e tente novamente.');
      setEstado('erro');
    }
  }, [id]);

  useEffect(() => {
    buscar();
    const intervalo = window.setInterval(buscar, 10_000);
    return () => window.clearInterval(intervalo);
  }, [buscar]);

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

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <CarTaxiFront className="h-8 w-8" />
          </div>
          <h1 className="text-xl font-bold">Sennx Mobilidade</h1>
          <p className="text-sm text-muted-foreground">Acompanhar corrida — Marataízes/ES</p>
        </div>

        {estado === 'carregando' && (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card p-8 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Carregando a corrida…
          </div>
        )}

        {estado === 'nao-encontrada' && (
          <div className="rounded-2xl border border-border bg-card p-6 text-center">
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
            <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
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
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                ) : dados.corrida.status === 'cancelada' ? (
                  <XCircle className="h-5 w-5 text-destructive" />
                ) : (
                  <Clock className="h-5 w-5 text-primary" />
                )}
                {tituloPorStatus(dados.corrida.status)}
              </h2>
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
                  {distanciaMotoristaOrigem != null && (
                    <p className="mt-2 flex items-center gap-1.5 text-sm">
                      <Navigation className="h-4 w-4 text-primary" />
                      Motorista a {formatarDistanciaKm(distanciaMotoristaOrigem)} do embarque
                    </p>
                  )}
                  {dados.motorista.ultima_localizacao_at && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Última localização: {formatDateTime(dados.motorista.ultima_localizacao_at)}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-4 space-y-3">
                <p className="flex items-start gap-2 text-sm">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span>
                    <strong>Origem:</strong> {dados.corrida.origem_texto}
                    {dados.corrida.origem_bairro ? ` (${dados.corrida.origem_bairro})` : ''}
                  </span>
                </p>
                <p className="flex items-start gap-2 text-sm">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <span>
                    <strong>Destino:</strong> {dados.corrida.destino_texto}
                    {dados.corrida.destino_bairro ? ` (${dados.corrida.destino_bairro})` : ''}
                  </span>
                </p>
                <p className="flex items-center gap-2 text-sm">
                  <Route className="h-4 w-4 shrink-0 text-muted-foreground" />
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

              <div className="mt-5 rounded-xl bg-accent/60 p-4 text-center">
                <p className="text-xs font-medium uppercase tracking-wide text-accent-foreground">
                  Valor da corrida
                </p>
                <p className="mt-1 text-3xl font-bold text-accent-foreground">
                  {formatBRL(dados.corrida.preco)}
                </p>
              </div>

              {dados.corrida.status === 'concluida' && dados.corrida.concluida_at && (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Concluída em {formatDateTime(dados.corrida.concluida_at)}
                </p>
              )}
            </div>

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
              altura="320px"
            />
          </div>
        )}
      </div>
    </div>
  );
}
