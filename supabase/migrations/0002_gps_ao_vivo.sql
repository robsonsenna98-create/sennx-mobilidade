-- Sennx Mobilidade — Migration 0002 (GPS ao vivo)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0001. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: create or replace / if not exists / DO com guarda.
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.

-- ============================ (a) HAVERSINE ============================
-- Distância em km entre dois pontos (lat/lng em graus). Raio da Terra: 6371 km.
create or replace function public.mob_haversine_km(
  lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric
)
returns numeric
language sql
immutable
as $$
  select 6371 * 2 * asin(sqrt(
    power(sin(radians((lat2 - lat1) / 2)), 2)
    + cos(radians(lat1)) * cos(radians(lat2))
      * power(sin(radians((lng2 - lng1) / 2)), 2)
  ));
$$;

-- ============================ (b) RPC: DESPACHAR (com prioridade por GPS) ============================
-- Mesma assinatura e comportamento da 0001, mas com prioridade por distância
-- real: motoristas aprovados + online COM posição recente (lat/lng não nulos
-- e ultima_localizacao_at < 10 minutos) são ordenados primeiro pela distância
-- haversine até (origem_lat, origem_lng) da corrida; motoristas sem GPS
-- recente ficam depois, ordenados pelo critério antigo (bairro_base igual à
-- origem, depois ultima_localizacao_at, created_at). Se a corrida não tem
-- origem_lat/lng, mantém a ordenação antiga. O retorno inclui
-- distancia_motorista_km (haversine ou null).
create or replace function public.mob_despachar_corrida(p_corrida_id uuid)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_corrida public.mob_corridas%rowtype;
  v_motorista public.mob_motoristas%rowtype;
  v_despacho public.mob_despachos%rowtype;
begin
  select * into v_corrida from public.mob_corridas where id = p_corrida_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada');
  end if;
  if v_corrida.status not in ('solicitada','aguardando_confirmacao','despachada','sem_motorista') then
    return jsonb_build_object('ok', false, 'erro', 'corrida_em_status_invalido', 'status', v_corrida.status);
  end if;

  select * into v_motorista
  from public.mob_motoristas m
  where m.status = 'aprovado'
    and m.online = true
    and not exists (
      select 1 from public.mob_despachos d
      where d.corrida_id = p_corrida_id and d.motorista_id = m.id
    )
  order by
    -- 1º: motoristas COM GPS recente (só quando a corrida tem origem geocodificada)
    case when v_corrida.origem_lat is not null
              and v_corrida.origem_lng is not null
              and m.lat is not null
              and m.lng is not null
              and m.ultima_localizacao_at is not null
              and m.ultima_localizacao_at > now() - interval '10 minutes'
         then 0 else 1 end,
    -- 2º: entre os com GPS recente, o mais próximo da origem
    case when v_corrida.origem_lat is not null
              and v_corrida.origem_lng is not null
              and m.lat is not null
              and m.lng is not null
              and m.ultima_localizacao_at is not null
              and m.ultima_localizacao_at > now() - interval '10 minutes'
         then public.mob_haversine_km(v_corrida.origem_lat, v_corrida.origem_lng, m.lat, m.lng)
         end asc nulls last,
    -- 3º: critério antigo (bairro igual, depois online há mais tempo)
    (m.bairro_base = v_corrida.origem_bairro) desc nulls last,
    m.ultima_localizacao_at asc nulls last,
    m.created_at asc
  limit 1;

  if not found then
    update public.mob_corridas
      set status = 'sem_motorista', updated_at = now()
      where id = p_corrida_id;
    return jsonb_build_object('ok', false, 'erro', 'sem_motorista_disponivel');
  end if;

  insert into public.mob_despachos (corrida_id, motorista_id)
  values (p_corrida_id, v_motorista.id)
  returning * into v_despacho;

  update public.mob_corridas
    set status = 'despachada', updated_at = now()
    where id = p_corrida_id;

  return jsonb_build_object(
    'ok', true,
    'despacho_id', v_despacho.id,
    'token', v_despacho.token,
    'motorista', jsonb_build_object(
      'id', v_motorista.id, 'nome', v_motorista.nome, 'telefone', v_motorista.telefone,
      'carro_modelo', v_motorista.carro_modelo, 'carro_cor', v_motorista.carro_cor,
      'carro_placa', v_motorista.carro_placa,
      'distancia_motorista_km',
        case when v_corrida.origem_lat is not null
                  and v_corrida.origem_lng is not null
                  and v_motorista.lat is not null
                  and v_motorista.lng is not null
             then public.mob_haversine_km(v_corrida.origem_lat, v_corrida.origem_lng, v_motorista.lat, v_motorista.lng)
             else null end
    )
  );
end;
$$;

-- ============================ (c) RPC: RESPONDER DESPACHO (com link de acompanhamento) ============================
-- Idêntica à da 0001, exceto: ao aceitar, se existir mob_config com
-- key='app_url' e valor string não vazio, acrescenta ao texto da fila de
-- envio "\nAcompanhe sua corrida: <app_url>/acompanhar?id=<corrida_id>".
-- Ação do motorista pelo link (token): aceitar ou recusar.
-- Aceitar: trava a corrida para o motorista (concorrência via FOR UPDATE),
-- expira as demais ofertas pendentes e avisa o passageiro na fila de envio.
-- Recusar: marca recusado e despacha para o próximo motorista disponível.
create or replace function public.mob_responder_despacho(p_token text, p_acao text)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_despacho public.mob_despachos%rowtype;
  v_corrida public.mob_corridas%rowtype;
  v_motorista public.mob_motoristas%rowtype;
  v_passageiro public.mob_passageiros%rowtype;
  v_proximo jsonb;
  v_app_url text;
begin
  if p_acao not in ('aceitar','recusar') then
    return jsonb_build_object('ok', false, 'erro', 'acao_invalida');
  end if;

  select * into v_despacho
  from public.mob_despachos where token = p_token for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'token_invalido');
  end if;
  if v_despacho.status <> 'enviado' then
    return jsonb_build_object('ok', false, 'erro', 'despacho_ja_respondido', 'status', v_despacho.status);
  end if;

  select * into v_corrida
  from public.mob_corridas where id = v_despacho.corrida_id for update;
  if v_corrida.status in ('aceita','a_caminho','em_andamento','concluida','cancelada') then
    update public.mob_despachos
      set status = 'expirado', respondido_at = now() where id = v_despacho.id;
    return jsonb_build_object('ok', false, 'erro', 'corrida_ja_atendida', 'status', v_corrida.status);
  end if;

  select * into v_motorista from public.mob_motoristas where id = v_despacho.motorista_id;
  select * into v_passageiro from public.mob_passageiros where id = v_corrida.passageiro_id;

  if p_acao = 'aceitar' then
    update public.mob_despachos
      set status = 'aceito', respondido_at = now() where id = v_despacho.id;
    update public.mob_despachos
      set status = 'expirado', respondido_at = now()
      where corrida_id = v_corrida.id and id <> v_despacho.id and status = 'enviado';
    update public.mob_corridas
      set status = 'aceita', motorista_id = v_motorista.id,
          aceita_at = now(), updated_at = now()
      where id = v_corrida.id;
    if v_passageiro.telefone is not null then
      select case when jsonb_typeof(value) = 'string' then value #>> '{}' else null end
        into v_app_url
      from public.mob_config where key = 'app_url';
      insert into public.mob_fila_envio (telefone_destino, corpo, tipo, corrida_id)
      values (v_passageiro.telefone,
        format('Sua corrida foi aceita! %s está indo até você. Carro: %s %s — Placa: %s. Valor: R$ %s.',
          v_motorista.nome, v_motorista.carro_modelo, coalesce(v_motorista.carro_cor, ''),
          coalesce(v_motorista.carro_placa, ''), to_char(v_corrida.preco, 'FM999G990D00'))
        || case when v_app_url is not null and btrim(v_app_url) <> ''
             then chr(10) || 'Acompanhe sua corrida: ' || rtrim(btrim(v_app_url), '/') || '/acompanhar?id=' || v_corrida.id::text
             else '' end,
        'texto', v_corrida.id);
    end if;
    return jsonb_build_object('ok', true, 'acao', 'aceita', 'corrida_id', v_corrida.id);
  else
    update public.mob_despachos
      set status = 'recusado', respondido_at = now() where id = v_despacho.id;
    -- tenta o próximo motorista
    v_proximo := public.mob_despachar_corrida(v_corrida.id);
    return jsonb_build_object('ok', true, 'acao', 'recusada', 'proximo', v_proximo);
  end if;
end;
$$;

-- ============================ (d) REALTIME (mapa ao vivo) ============================
-- O frontend assina as mudanças de posição do motorista e de status da
-- corrida via Realtime. Guardado em DO para a migration ser reaplicável
-- (alter publication não aceita if not exists).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mob_motoristas'
     ) then
    alter publication supabase_realtime add table public.mob_motoristas;
  end if;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mob_corridas'
     ) then
    alter publication supabase_realtime add table public.mob_corridas;
  end if;
end $$;

-- ============================ (e) ÍNDICE DE POSIÇÃO ============================
create index if not exists mob_motoristas_posicao_idx
  on public.mob_motoristas (online, status, ultima_localizacao_at desc);
