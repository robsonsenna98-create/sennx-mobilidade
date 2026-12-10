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
}

function iconeHtml(cor: string, conteudo: string, titulo: string): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div title="${titulo}" style="display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:9999px;background:${cor};color:#fff;font-size:16px;font-weight:700;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);">${conteudo}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
  });
}

const ICONE_ORIGEM = () => iconeHtml('#16a34a', 'O', 'Origem');
const ICONE_DESTINO = () => iconeHtml('#dc2626', 'D', 'Destino');
const ICONE_MOTORISTA = () => iconeHtml('#2563eb', '🚗', 'Motorista');

/** Ajusta o enquadramento para caber origem, destino e motorista(s). */
function AjustarEnquadramento({ pontos }: { pontos: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    if (pontos.length === 0) return;
    if (pontos.length === 1) {
      map.setView(pontos[0], 15);
      return;
    }
    map.fitBounds(L.latLngBounds(pontos), { padding: [40, 40] });
  }, [map, pontos]);
  return null;
}

export default function MapaCorrida({
  origem,
  destino,
  motorista,
  motoristas,
  rota,
  altura = '320px',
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

  if (pontos.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-dashed border-border bg-muted/40 p-6 text-center text-sm text-muted-foreground"
        style={{ height: altura }}
      >
        Sem localização no mapa ainda
      </div>
    );
  }

  const centro: [number, number] = pontos[0];

  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div style={{ height: altura }}>
        <MapContainer
          center={centro}
          zoom={14}
          style={{ height: '100%', width: '100%' }}
          scrollWheelZoom
        >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <AjustarEnquadramento pontos={pontos} />
        {rotaExibir && rotaExibir.length > 1 && (
          <Polyline positions={rotaExibir} color="#2563eb" weight={4} opacity={0.8} />
        )}
        {origem && (
          <Marker position={[origem.lat, origem.lng]} icon={ICONE_ORIGEM()} />
        )}
        {destino && (
          <Marker position={[destino.lat, destino.lng]} icon={ICONE_DESTINO()} />
        )}
        {todosMotoristas.map((m, i) => (
          <Marker
            key={`${m.lat}-${m.lng}-${i}`}
            position={[m.lat, m.lng]}
            icon={ICONE_MOTORISTA()}
          />
        ))}
        </MapContainer>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border bg-card px-3 py-2 text-xs text-muted-foreground">
        <span>
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-green-600 align-middle" />
          Origem{origem?.texto ? `: ${origem.texto}` : ''}
        </span>
        <span>
          <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-red-600 align-middle" />
          Destino{destino?.texto ? `: ${destino.texto}` : ''}
        </span>
        {todosMotoristas.length > 0 && (
          <span>
            <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-blue-600 align-middle" />
            Motorista
            {motorista?.nome ? `: ${motorista.nome}` : ''}
            {motorista?.carro ? ` (${motorista.carro})` : ''}
          </span>
        )}
      </div>
    </div>
  );
}
