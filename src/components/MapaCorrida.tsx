import { useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import { MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

const ROUTE_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mob-route`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

export interface PontoMapa {
  lat: number;
  lng: number;
  texto?: string | null;
}

export interface MotoristaMapa {
  lat: number;
  lng: number;
  nome?: string | null;
  carro?: string | null;
}

interface MapaCorridaProps {
  origem: PontoMapa | null;
  destino: PontoMapa | null;
  motorista: MotoristaMapa | null;
  /** Demais motoristas (ex.: mapa da aba de motoristas da Central). */
  motoristas?: MotoristaMapa[] | null;
  rota?: [number, number][] | null;
  altura?: string;
  /** Esconde a legenda inferior (ex.: quando a página já mostra os dados). */
  semLegenda?: boolean;
}

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Pino moderno com rótulo: bolha colorida + pontinha, ancorado no ponto. */
function iconePino(cor: string, simbolo: string, rotulo: string): L.DivIcon {
  return L.divIcon({
    className: 'sennx-marcador',
    html: `
      <div class="sennx-pino" title="${escaparHtml(rotulo)}">
        <span class="sennx-pino-rotulo" style="background:${cor}">${escaparHtml(rotulo)}</span>
        <span class="sennx-pino-bolha" style="background:${cor}">${simbolo}</span>
        <span class="sennx-pino-ponta" style="border-top-color:${cor}"></span>
        <span class="sennx-pino-sombra"></span>
      </div>`,
    iconSize: [72, 58],
    iconAnchor: [36, 54],
  });
}

/** Motorista: círculo gradiente Sennx com anel pulsante e nome. */
function iconeMotorista(nome?: string | null): L.DivIcon {
  const rotulo = nome?.trim() ? escaparHtml(nome.trim().split(' ')[0]) : 'Motorista';
  return L.divIcon({
    className: 'sennx-marcador',
    html: `
      <div class="sennx-motorista" title="${rotulo}">
        <span class="sennx-motorista-rotulo">${rotulo}</span>
        <span class="sennx-motorista-pulso"></span>
        <span class="sennx-motorista-bolha">🚗</span>
      </div>`,
    iconSize: [84, 62],
    iconAnchor: [42, 58],
  });
}

const ICONE_ORIGEM = () => iconePino('#0d9488', '●', 'Origem');
const ICONE_DESTINO = () => iconePino('#e11d48', '⚑', 'Destino');

/** Ajusta o enquadramento para caber origem, destino e motorista(s). */
function AjustarEnquadramento({ pontos }: { pontos: [number, number][] }) {
  const map = useMap();
  const chave = pontos.map((p) => p.join(',')).join('|');
  useEffect(() => {
    if (pontos.length === 0) return;
    if (pontos.length === 1) {
      map.setView(pontos[0], 15, { animate: true });
      return;
    }
    map.fitBounds(L.latLngBounds(pontos), {
      paddingTopLeft: [36, 64],
      paddingBottomRight: [36, 44],
      maxZoom: 16,
      animate: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, chave]);
  return null;
}

export default function MapaCorrida({
  origem,
  destino,
  motorista,
  motoristas,
  rota,
  altura = '320px',
  semLegenda = false,
}: MapaCorridaProps) {
  const [rotaBuscada, setRotaBuscada] = useState<[number, number][] | null>(null);

  const todosMotoristas = useMemo<MotoristaMapa[]>(() => {
    const lista: MotoristaMapa[] = [];
    if (motorista) lista.push(motorista);
    if (motoristas) lista.push(...motoristas);
    return lista;
  }, [motorista, motoristas]);

  const pontos = useMemo<[number, number][]>(() => {
    const lista: [number, number][] = [];
    if (origem) lista.push([origem.lat, origem.lng]);
    if (destino) lista.push([destino.lat, destino.lng]);
    for (const m of todosMotoristas) lista.push([m.lat, m.lng]);
    return lista;
  }, [origem, destino, todosMotoristas]);

  // Se origem/destino têm coords mas nenhuma rota foi passada, busca via mob-route.
  useEffect(() => {
    if (rota) {
      setRotaBuscada(null);
      return;
    }
    if (!origem || !destino) return;
    let cancelado = false;
    const buscar = async () => {
      try {
        const resp = await fetch(ROUTE_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: ANON_KEY,
            Authorization: `Bearer ${ANON_KEY}`,
          },
          body: JSON.stringify({
            origem: { lat: origem.lat, lng: origem.lng },
            destino: { lat: destino.lat, lng: destino.lng },
            geometria: true,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          rota?: [number, number][];
        };
        if (!cancelado && data.ok && Array.isArray(data.rota)) {
          setRotaBuscada(data.rota);
        }
      } catch {
        // Sem rota desenhada o mapa continua útil com os marcadores.
      }
    };
    buscar();
    return () => {
      cancelado = true;
    };
  }, [rota, origem?.lat, origem?.lng, destino?.lat, destino?.lng]);

  const rotaExibir = rota ?? rotaBuscada;
  // Sem geometria da rota, liga origem→destino com linha tracejada para o
  // cliente enxergar o trajeto mesmo antes de a rota carregar.
  const linhaDireta: [number, number][] | null =
    !rotaExibir && origem && destino
      ? [
          [origem.lat, origem.lng],
          [destino.lat, destino.lng],
        ]
      : null;

  if (pontos.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-[1.75rem] border border-dashed border-border bg-muted/40 p-6 text-center text-sm text-muted-foreground"
        style={{ height: altura }}
      >
        Sem localização no mapa ainda
      </div>
    );
  }

  const centro: [number, number] = pontos[0];

  return (
    <div className="overflow-hidden rounded-[1.75rem] border border-border/70 bg-card shadow-[0_20px_50px_-20px_rgba(13,148,136,0.45)] ring-1 ring-black/5">
      <div className="relative" style={{ height: altura }}>
        <MapContainer
          center={centro}
          zoom={14}
          style={{ height: '100%', width: '100%' }}
          scrollWheelZoom
          zoomControl={false}
          attributionControl
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
            url="https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png"
            subdomains="abcd"
            maxZoom={20}
          />
          <AjustarEnquadramento pontos={pontos} />
          {linhaDireta && (
            <Polyline
              positions={linhaDireta}
              pathOptions={{
                color: '#0d9488',
                weight: 3,
                opacity: 0.55,
                dashArray: '2 8',
                lineCap: 'round',
              }}
            />
          )}
          {rotaExibir && rotaExibir.length > 1 && (
            <>
              {/* Contorno branco para a rota destacar sobre qualquer rua */}
              <Polyline
                positions={rotaExibir}
                pathOptions={{ color: '#ffffff', weight: 9, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }}
              />
              <Polyline
                positions={rotaExibir}
                pathOptions={{ color: '#0d9488', weight: 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }}
              />
              {/* Fluxo animado no sentido do destino */}
              <Polyline
                positions={rotaExibir}
                pathOptions={{
                  color: '#7dd3fc',
                  weight: 5,
                  opacity: 0.85,
                  dashArray: '1 14',
                  lineCap: 'round',
                  className: 'sennx-rota-fluxo',
                }}
              />
            </>
          )}
          {motorista && origem && (
            <Polyline
              positions={[
                [motorista.lat, motorista.lng],
                [origem.lat, origem.lng],
              ]}
              pathOptions={{
                color: '#0284c7',
                weight: 3,
                opacity: 0.6,
                dashArray: '2 7',
                lineCap: 'round',
              }}
            />
          )}
          {origem && (
            <Marker position={[origem.lat, origem.lng]} icon={ICONE_ORIGEM()} zIndexOffset={600} />
          )}
          {destino && (
            <Marker position={[destino.lat, destino.lng]} icon={ICONE_DESTINO()} zIndexOffset={600} />
          )}
          {todosMotoristas.map((m, i) => (
            <Marker
              key={`${m.lat}-${m.lng}-${i}`}
              position={[m.lat, m.lng]}
              icon={iconeMotorista(m.nome)}
              zIndexOffset={1000}
            />
          ))}
        </MapContainer>
        {/* Véu suave nas bordas para integrar o mapa ao card */}
        <div className="pointer-events-none absolute inset-0 z-[500] shadow-[inset_0_0_40px_rgba(2,44,40,0.18)]" />
      </div>
      {!semLegenda && (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-border/60 bg-card px-4 py-2.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-teal-600 ring-2 ring-teal-600/25" />
            Origem{origem?.texto ? `: ${origem.texto}` : ''}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-rose-600 ring-2 ring-rose-600/25" />
            Destino{destino?.texto ? `: ${destino.texto}` : ''}
          </span>
          {todosMotoristas.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-600 ring-2 ring-sky-600/25" />
              Motorista
              {motorista?.nome ? `: ${motorista.nome}` : ''}
              {motorista?.carro ? ` (${motorista.carro})` : ''}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
