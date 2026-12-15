-- Sennx Mobilidade — Migration 0010 (auditoria de botões/ações)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase, DEPOIS da 0009.
-- Reaplicável: create or replace (idempotente).
--
-- Correções:
--  (1) mob_cancelar_corrida: o "if not found" lia o FOUND do update em
--      mob_despachos — corrida sem despacho 'enviado' era cancelada mas a
--      RPC devolvia ok:false (a Central mostrava erro). Agora o FOUND é
--      capturado logo após o update da corrida. (A Central já contorna
--      cancelando direto nas tabelas; esta migration conserta a RPC para
--      qualquer outro chamador.)
--  (2) mob_responder_despacho: aceite devolve também status='aceita'
--      (a tela do motorista usa o status para mostrar A caminho/Cheguei).
--  (3) mob_concluir_corrida: aceita concluir também de 'cheguei' e devolve
--      status='concluida'.
--  (4) mob_redistribuir_corrida (motorista explícito): cria o despacho já
--      'aceito' para o motorista ter o link da tela dele (a caminho/
--      cheguei/finalizar) e inclui o link na mensagem enfileirada.
--      (A Central já cria esse despacho pelo frontend; com a migration, a
--      RPC passa a fazer sozinha — o frontend só cria se a RPC não criou,
--      pois o retorno traz despacho_id.)

-- ============================ (1) CANCELAR ============================
create or replace function public.mob_cancelar_corrida(p_corrida_id uuid, p_motivo text default null)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_cancelou boolean;
begin
  update public.mob_corridas
    set status = 'cancelada', motivo_cancelamento = p_motivo,
        cancelada_at = now(), updated_at = now()
    where id = p_corrida_id
      and status not in ('concluida','cancelada');
  v_cancelou := found;
  if not v_cancelou then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada_ou_finalizada');
  end if;
  update public.mob_despachos
    set status = 'expirado', respondido_at = now()
    where corrida_id = p_corrida_id and status = 'enviado';
  return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id, 'status', 'cancelada');
end;
$$;

-- ============================ (2) RESPONDER DESPACHO ============================
-- Cópia da 0009, com status no retorno do aceite.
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
  if v_corrida.status in ('aceita','a_caminho','cheguei','em_andamento','concluida','cancelada') then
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
    update public.mob_despachos
      set status = 'expirado', respondido_at = now()
      where motorista_id = v_motorista.id and corrida_id <> v_corrida.id and status = 'enviado';
    update public.mob_corridas
      set status = 'aceita', motorista_id = v_motorista.id,
          aceita_at = now(), updated_at = now()
      where id = v_corrida.id;
    return jsonb_build_object('ok', true, 'acao', 'aceita', 'status', 'aceita', 'corrida_id', v_corrida.id);
  else
    update public.mob_despachos
      set status = 'recusado', respondido_at = now() where id = v_despacho.id;
    v_proximo := public.mob_despachar_corrida(v_corrida.id);
    return jsonb_build_object('ok', true, 'acao', 'recusada', 'proximo', v_proximo);
  end if;
end;
$$;

-- ============================ (3) CONCLUIR ============================
create or replace function public.mob_concluir_corrida(p_corrida_id uuid, p_motorista_id uuid)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_corrida public.mob_corridas%rowtype;
begin
  select * into v_corrida from public.mob_corridas where id = p_corrida_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada');
  end if;
  if v_corrida.motorista_id is distinct from p_motorista_id then
    return jsonb_build_object('ok', false, 'erro', 'motorista_diferente');
  end if;
  if v_corrida.status not in ('aceita','a_caminho','cheguei','em_andamento') then
    return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
  end if;

  update public.mob_corridas
    set status = 'concluida', concluida_at = now(), updated_at = now()
    where id = p_corrida_id;

  insert into public.mob_pagamentos (corrida_id, valor, meio, status, recebedor)
  values (p_corrida_id, coalesce(v_corrida.preco, 0), 'pix', 'pendente', 'motorista')
  on conflict do nothing;

  return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id, 'valor', v_corrida.preco, 'status', 'concluida');
end;
$$;

-- ============================ (4) REDISTRIBUIR (direto com link) ============================
-- Cópia da 0006; no ramo de motorista explícito cria o despacho 'aceito'
-- e inclui o link da tela do motorista na mensagem (app_url de mob_config).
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
  v_novo_despacho public.mob_despachos%rowtype;
  v_operacao_status text;
  v_app_url text;
begin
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

    -- Despacho já aceito: é o token da tela do motorista (a caminho etc).
    insert into public.mob_despachos (corrida_id, motorista_id, status, respondido_at)
    values (p_corrida_id, p_motorista_id, 'aceito', now())
    returning * into v_novo_despacho;

    select nullif(value #>> '{}', '') into v_app_url
    from public.mob_config where key = 'app_url';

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
      format('Você foi designado para uma corrida: %s → %s. Valor: R$ %s.%s',
        v_corrida.origem_texto, v_corrida.destino_texto,
        to_char(v_corrida.preco, 'FM999G990D00'),
        case when v_app_url is not null
          then format(E'\nAbra o link para ver os detalhes e usar os botões A caminho/Cheguei/Finalizar: %s/motorista?token=%s',
            rtrim(v_app_url, '/'), v_novo_despacho.token)
          else '' end),
      'texto', p_corrida_id);

    return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id,
      'motorista_id', p_motorista_id, 'status', 'aceita',
      'despacho_id', v_novo_despacho.id, 'despacho_aceito', true);
  else
    update public.mob_corridas
      set motorista_id = null, status = 'despachada', updated_at = now()
      where id = p_corrida_id;
    v_despacho := public.mob_despachar_corrida(p_corrida_id);
    return v_despacho;
  end if;
end;
$$;
