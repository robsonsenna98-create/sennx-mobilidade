-- Sennx Mobilidade — Migration 0006 (despacho sem filtro de online)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0005. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: create or replace (idempotente).
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
--
-- Motivo: o motorista não precisa mais estar "online" no app para receber
-- corrida. Motorista disponível passa a ser: aprovado + sem corrida ativa
-- (aceita / a_caminho / cheguei / em_andamento) + sem corrida 'agendada'
-- conflitante (±60 min, quando houver). O rodízio, a trava de concorrência,
-- a exclusão de conflito com agendada e a recusa quando a operação está
-- bloqueada por inadimplência continuam exatamente como na 0004.
--
-- Conteúdo:
--   (1) RPC mob_verificar_disponibilidade redefinida (sem m.online).
--   (2) RPC mob_despachar_corrida redefinida (sem m.online no WHERE;
--       rodízio, trava e bloqueio inalterados).
--   (3) RPC mob_redistribuir_corrida redefinida (sem a condição
--       v_motorista.online no ramo de motorista explícito; o ramo sem
--       motorista explícito chama mob_despachar_corrida, já redefinida).

-- ============================ (1) RPC: VERIFICAR DISPONIBILIDADE ============================
-- Motorista livre = aprovado + sem corrida ativa (aceita / a_caminho /
-- cheguei / em_andamento) + sem corrida 'agendada' com agendada_para
-- dentro de ±60 min de p_agendada_para (só quando informado).
-- NÃO exige mais que o motorista esteja online.
create or replace function public.mob_verificar_disponibilidade(
  p_agendada_para timestamptz default null
)
returns jsonb
language sql
stable
security definer
as $$
  select jsonb_build_object(
    'ok', true,
    'disponiveis', count(*),
    'motoristas', coalesce(
      jsonb_agg(
        jsonb_build_object('id', m.id, 'nome', m.nome, 'telefone', m.telefone)
        order by m.nome asc
      ) filter (where m.id is not null),
      '[]'::jsonb
    )
  )
  from public.mob_motoristas m
  where m.status = 'aprovado'
    and not exists (
      select 1 from public.mob_corridas c
      where c.motorista_id = m.id
        and c.status in ('aceita','a_caminho','cheguei','em_andamento')
    )
    and not exists (
      select 1 from public.mob_corridas c
      where c.motorista_id = m.id
        and c.status = 'agendada'
        and p_agendada_para is not null
        and c.agendada_para is not null
        and c.agendada_para >= p_agendada_para - interval '60 minutes'
        and c.agendada_para <= p_agendada_para + interval '60 minutes'
    );
$$;

-- ============================ (2) RPC: DESPACHAR (reescrita, RODÍZIO) ============================
-- Distribuição por RODÍZIO (revezamento justo), não só pelo mais próximo:
--   1º menos corridas do motorista nos últimos 30 dias (status aceita /
--      a_caminho / cheguei / em_andamento / concluida);
--   2º há mais tempo desde a última corrida aceita (quem nunca recebeu
--      vem primeiro — NULLS FIRST);
--   3º só como desempate, a distância por GPS (haversine, quando houver
--      origem geocodificada e GPS recente < 10 min) e depois bairro_base.
-- NÃO exige mais que o motorista esteja online: basta estar aprovado e
-- livre. Mantém a trava de concorrência (motorista com corrida ativa —
-- aceita / a_caminho / cheguei / em_andamento — não recebe outra) e a
-- exclusão de conflito com agendamento (±60 min). Se a operação está
-- bloqueada por inadimplência (mob_config operacao_status.status =
-- 'bloqueada'), recusa sem despachar. Sem motorista livre, o comportamento
-- atual se mantém (status 'sem_motorista').
create or replace function public.mob_despachar_corrida(p_corrida_id uuid)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_corrida public.mob_corridas%rowtype;
  v_motorista public.mob_motoristas%rowtype;
  v_despacho public.mob_despachos%rowtype;
  v_operacao_status text;
begin
  -- Bloqueio por inadimplência (decisão da Sennx Evolutia, refletida
  -- manualmente em mob_config): nada é despachado enquanto bloqueada.
  select coalesce(value ->> 'status', 'ativa') into v_operacao_status
  from public.mob_config where key = 'operacao_status';
  if v_operacao_status = 'bloqueada' then
    return jsonb_build_object('ok', false, 'erro', 'operacao_bloqueada');
  end if;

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
    and not exists (
      select 1 from public.mob_despachos d
      where d.corrida_id = p_corrida_id and d.motorista_id = m.id
    )
    -- motorista sem corrida ativa (cheguei conta como ativa)
    and not exists (
      select 1 from public.mob_corridas c
      where c.motorista_id = m.id
        and c.status in ('aceita','a_caminho','cheguei','em_andamento')
    )
    -- motorista sem corrida 'agendada' conflitante (±60 min, quando houver)
    and not exists (
      select 1 from public.mob_corridas c
      where c.motorista_id = m.id
        and c.status = 'agendada'
        and v_corrida.agendada_para is not null
        and c.agendada_para is not null
        and c.agendada_para >= v_corrida.agendada_para - interval '60 minutes'
        and c.agendada_para <= v_corrida.agendada_para + interval '60 minutes'
    )
  order by
    -- 1º RODÍZIO: menos corridas nos últimos 30 dias
    (select count(*) from public.mob_corridas c2
      where c2.motorista_id = m.id
        and c2.status in ('aceita','a_caminho','cheguei','em_andamento','concluida')
        and c2.created_at >= now() - interval '30 days') asc,
    -- 2º RODÍZIO: há mais tempo desde a última corrida aceita
    -- (quem nunca recebeu vem primeiro — NULLS FIRST)
    (select max(coalesce(c2.aceita_at, c2.created_at)) from public.mob_corridas c2
      where c2.motorista_id = m.id
        and c2.status in ('aceita','a_caminho','cheguei','em_andamento','concluida')) asc nulls first,
    -- 3º desempate: motoristas COM GPS recente primeiro ...
    case when v_corrida.origem_lat is not null
              and v_corrida.origem_lng is not null
              and m.lat is not null
              and m.lng is not null
              and m.ultima_localizacao_at is not null
              and m.ultima_localizacao_at > now() - interval '10 minutes'
         then 0 else 1 end,
    -- ... e entre eles, o mais próximo da origem
    case when v_corrida.origem_lat is not null
              and v_corrida.origem_lng is not null
              and m.lat is not null
              and m.lng is not null
              and m.ultima_localizacao_at is not null
              and m.ultima_localizacao_at > now() - interval '10 minutes'
         then public.mob_haversine_km(v_corrida.origem_lat, v_corrida.origem_lng, m.lat, m.lng)
         end asc nulls last,
    -- 4º: bairro igual, depois última localização mais antiga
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

-- ============================ (3) RPC: REDISTRIBUIR CORRIDA ============================
-- Central redistribui uma corrida: para um motorista específico (atribuição
-- direta) ou para o próximo livre (novo despacho).
-- Recusa corrida finalizada/cancelada. Expira os despachos 'enviado' da
-- corrida. Com motorista informado: valida aprovado + livre (mesmo
-- critério de mob_verificar_disponibilidade, usando a agendada_para da
-- própria corrida como referência) e atribui direto, avisando passageiro
-- e motorista na fila de envio. Sem motorista: limpa motorista_id, volta
-- para 'despachada' e chama mob_despachar_corrida.
-- Se a operação está bloqueada por inadimplência (mob_config
-- operacao_status.status = 'bloqueada'), recusa sem redistribuir.
create or replace function public.mob_redistribuir_corrida(
  p_corrida_id uuid, p_motorista_id uuid default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_corrida public.mob_corridas%rowtype;
  v_motorista public.mob_motoristas%rowtype;
  v_passageiro public.mob_passageiros%rowtype;
  v_despacho jsonb;
  v_operacao_status text;
begin
  -- Bloqueio por inadimplência (decisão da Sennx Evolutia, refletida
  -- manualmente em mob_config): nada é redistribuído enquanto bloqueada.
  select coalesce(value ->> 'status', 'ativa') into v_operacao_status
  from public.mob_config where key = 'operacao_status';
  if v_operacao_status = 'bloqueada' then
    return jsonb_build_object('ok', false, 'erro', 'operacao_bloqueada');
  end if;

  select * into v_corrida from public.mob_corridas where id = p_corrida_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada');
  end if;
  if v_corrida.status in ('concluida','cancelada') then
    return jsonb_build_object('ok', false, 'erro', 'corrida_finalizada_ou_cancelada', 'status', v_corrida.status);
  end if;

  -- expira as ofertas pendentes desta corrida
  update public.mob_despachos
    set status = 'expirado', respondido_at = now()
    where corrida_id = p_corrida_id and status = 'enviado';

  select * into v_passageiro from public.mob_passageiros where id = v_corrida.passageiro_id;

  if p_motorista_id is not null then
    select * into v_motorista from public.mob_motoristas where id = p_motorista_id;
    if not found
       or v_motorista.status <> 'aprovado'
       or exists (
         select 1 from public.mob_corridas c
         where c.motorista_id = p_motorista_id
           and c.id <> p_corrida_id
           and c.status in ('aceita','a_caminho','cheguei','em_andamento')
       )
       or exists (
         select 1 from public.mob_corridas c
         where c.motorista_id = p_motorista_id
           and c.id <> p_corrida_id
           and c.status = 'agendada'
           and v_corrida.agendada_para is not null
           and c.agendada_para is not null
           and c.agendada_para >= v_corrida.agendada_para - interval '60 minutes'
           and c.agendada_para <= v_corrida.agendada_para + interval '60 minutes'
       ) then
      return jsonb_build_object('ok', false, 'erro', 'motorista_indisponivel');
    end if;

    update public.mob_corridas
      set motorista_id = p_motorista_id, status = 'aceita',
          aceita_at = now(), updated_at = now()
      where id = p_corrida_id;

    if v_passageiro.telefone is not null then
      insert into public.mob_fila_envio (telefone_destino, corpo, tipo, corrida_id)
      values (v_passageiro.telefone,
        format('Sua corrida foi redistribuída. %s será seu motorista. Carro: %s %s — Placa: %s.',
          v_motorista.nome, v_motorista.carro_modelo, coalesce(v_motorista.carro_cor, ''),
          coalesce(v_motorista.carro_placa, '')),
        'texto', p_corrida_id);
    end if;
    insert into public.mob_fila_envio (telefone_destino, corpo, tipo, corrida_id)
    values (v_motorista.telefone,
      format('Você foi designado para uma corrida: %s → %s. Valor: R$ %s.',
        v_corrida.origem_texto, v_corrida.destino_texto,
        to_char(v_corrida.preco, 'FM999G990D00')),
      'texto', p_corrida_id);

    return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id,
      'motorista_id', p_motorista_id, 'status', 'aceita');
  else
    update public.mob_corridas
      set motorista_id = null, status = 'despachada', updated_at = now()
      where id = p_corrida_id;
    v_despacho := public.mob_despachar_corrida(p_corrida_id);
    return v_despacho;
  end if;
end;
$$;
