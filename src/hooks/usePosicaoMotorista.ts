import { useEffect, useState } from 'react';
import { supabase } from '../integrations/supabase/client';

export interface PosicaoMotorista {
  lat: number | null;
  lng: number | null;
  ultima_localizacao_at: string | null;
  fonte: 'tempo-real' | 'polling';
}

/**
 * Posição ao vivo de um motorista (uso autenticado, Central).
 * Assina o Realtime (postgres_changes em mob_motoristas filtrado pelo id)
 * e faz polling de 10s via supabase-js como fallback.
 */
export function usePosicaoMotorista(
  motoristaId: string | null,
  ativo: boolean,
): PosicaoMotorista {
  const [posicao, setPosicao] = useState<PosicaoMotorista>({
    lat: null,
    lng: null,
    ultima_localizacao_at: null,
    fonte: 'polling',
  });

  useEffect(() => {
    if (!ativo || !motoristaId) return;

    let cancelado = false;

    const buscar = async () => {
      const { data, error } = await supabase
        .from('mob_motoristas')
        .select('lat, lng, ultima_localizacao_at')
        .eq('id', motoristaId)
        .maybeSingle();
      if (cancelado || error || !data) return;
      setPosicao((atual) => ({
        lat: (data.lat as number | null) ?? atual.lat,
        lng: (data.lng as number | null) ?? atual.lng,
        ultima_localizacao_at:
          (data.ultima_localizacao_at as string | null) ??
          atual.ultima_localizacao_at,
        fonte: atual.fonte,
      }));
    };

    buscar();
    const intervalo = window.setInterval(buscar, 10_000);

    const canal = supabase
      .channel(`mob-gps-${motoristaId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'mob_motoristas',
          filter: `id=eq.${motoristaId}`,
        },
        (payload) => {
          const novo = payload.new as {
            lat?: number | null;
            lng?: number | null;
            ultima_localizacao_at?: string | null;
          };
          if (novo.lat == null || novo.lng == null) return;
          setPosicao({
            lat: novo.lat,
            lng: novo.lng,
            ultima_localizacao_at: novo.ultima_localizacao_at ?? null,
            fonte: 'tempo-real',
          });
        },
      )
      .subscribe();

    return () => {
      cancelado = true;
      window.clearInterval(intervalo);
      supabase.removeChannel(canal);
    };
  }, [motoristaId, ativo]);

  return posicao;
}
