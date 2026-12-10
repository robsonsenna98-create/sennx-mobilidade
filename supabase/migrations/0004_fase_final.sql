-- Sennx Mobilidade — Migration 0004 (fase final do MVP)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0003. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: create if not exists / create or replace / DO com guarda.
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
--
-- Quem opera a Central, cadastra motoristas, define preços e usa os
-- controles é a EMPRESA CLIENTE, dentro do acesso dela. Os dados de
-- motoristas, número de WhatsApp e preços são cadastrados pelo cliente
-- quando ele comprar; nada de frota real é fixado aqui.
--
-- Conteúdo:
--   (1) mob_corridas: passageiros/agendamento (qtd_passageiros,
--       agendada_para, cheguei_at, a_caminho_at, em_andamento_at,
--       lembretes) + status 'agendada' no check.
--   (2) Nova tabela mob_despesas_veiculo (combustível, manutenção, outros).
--   (3) mob_conversas.atendimento_humano (pausa da Eva por conversa).
--   (4) mob_config: chave 'eva_pausada' + fusão de taxa_espera e
--       taxa_noturna_pct na tarifa existente.
--   (5) RPC mob_verificar_disponibilidade.
--   (6) RPC mob_despachar_corrida reescrita (RODÍZIO: menos corridas nos
--       últimos 30 dias, depois há mais tempo sem receber, desempate por
--       GPS/bairro; exclusão de motoristas ocupados ou com agendamento
--       conflitante; bloqueio quando a operação está bloqueada).
--   (7) RPC mob_responder_despacho reescrita (aceitar expira ofertas do
--       motorista em outras corridas; 'cheguei' conta como atendida).
--   (8) RPC mob_atualizar_status_corrida ('cheguei' é status real).
--   (9) RPC mob_redistribuir_corrida (com bloqueio quando a operação está
--       bloqueada).
--   Bloqueio por inadimplência: a Sennx Mobilidade só faz a manutenção do
--   app; o financeiro é da Sennx Evolutia, que bloqueia o acesso do cliente
--   quando ele não paga. O status (mob_config 'operacao_status') é ajustado
--   manualmente nas Configurações da Central; a sincronização automática
--   entre as duas bases é um PRÓXIMO PASSO e não existe ainda.

-- ============================ (1) mob_corridas ============================
alter table public.mob_corridas
  add column if not exists qtd_passageiros int not null default 1,
  add column if not exists agendada_para timestamptz,
  add column if not exists cheguei_at timestamptz,
  add column if not exists a_caminho_at timestamptz,
  add column if not exists em_andamento_at timestamptz,
  add column if not exists lembrete_60_enviado boolean not null default false,
  add column if not exists lembrete_15_enviado boolean not null default false;

-- Novo status 'agendada' e 'cheguei' (cheguei é status real do motorista):
-- derruba e recria o check com a lista completa.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'mob_corridas_status_check'
      and conrelid = 'public.mob_corridas'::regclass
  ) then
    alter table public.mob_corridas drop constraint mob_corridas_status_check;
  end if;
end $$;

alter table public.mob_corridas
  add constraint mob_corridas_status_check
  check (status in (
    'solicitada','aguardando_confirmacao','despachada','aceita',
    'a_caminho','cheguei','em_andamento','concluida','cancelada','sem_motorista','agendada'
  ));

create index if not exists mob_corridas_agendada_idx
  on public.mob_corridas (status, agendada_para)
  where status = 'agendada';

-- ============================ (2) mob_despesas_veiculo ============================
create table if not exists public.mob_despesas_veiculo (
  id uuid primary key default gen_random_uuid(),
  motorista_id uuid not null references public.mob_motoristas(id) on delete cascade,
  categoria text not null check (categoria in ('combustivel','manutencao','outros')),
  descricao text,
  valor numeric not null check (valor > 0),
  data date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists mob_despesas_veiculo_motorista_idx
  on public.mob_despesas_veiculo (motorista_id, data desc);

alter table public.mob_despesas_veiculo enable row level security;

-- Central (operador da empresa cliente, logado no Supabase Auth): acesso total.
drop policy if exists central_all_mob_despesas_veiculo on public.mob_despesas_veiculo;
create policy central_all_mob_despesas_veiculo on public.mob_despesas_veiculo
  for all to authenticated using (true) with check (true);

grant select, insert, update, delete
  on public.mob_despesas_veiculo
  to authenticated, service_role;

-- ============================ (3) mob_conversas ============================
alter table public.mob_conversas
  add column if not exists atendimento_humano boolean not null default false;

-- ============================ (4) mob_config ============================
insert into public.mob_config (key, value)
  values ('eva_pausada', 'false'::jsonb)
on conflict (key) do nothing;

-- Status da operação (bloqueio por inadimplência): a Sennx Mobilidade só
-- faz a manutenção do app; o financeiro é da Sennx Evolutia, que bloqueia
-- o acesso do cliente quando ele não paga. O valor é ajustado manualmente
-- nas Configurações da Central e reflete a decisão da Sennx Evolutia — a
-- sincronização automática entre as duas bases é um próximo passo.
insert into public.mob_config (key, value)
  values ('operacao_status', '{"status":"ativa"}'::jsonb)
on conflict (key) do nothing;

-- Funde as novas chaves na tarifa existente sem apagar as atuais.
update public.mob_config
  set value = value || '{"taxa_espera": 0, "taxa_noturna_pct": 0}'::jsonb
  where key = 'tarifa';

-- ============================ (5) RPC: VERIFICAR DISPONIBILIDADE ============================
-- Motorista livre = aprovado + online + sem corrida ativa (aceita /
-- a_caminho / cheguei / em_andamento) + sem corrida 'agendada' com
-- agendada_para dentro de ±60 min de p_agendada_para (só quando informado).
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
    and m.online = true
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

-- ============================ (6) RPC: DESPACHAR (reescrita, RODÍZIO) ============================
-- Distribuição por RODÍZIO (revezamento justo), não só pelo mais próximo:
--   1º menos corridas do motorista nos últimos 30 dias (status aceita /
--      a_caminho / cheguei / em_andamento / concluida);
--   2º há mais tempo desde a última corrida aceita (quem nunca recebeu
--      vem primeiro — NULLS FIRST);
--   3º só como desempate, a distância por GPS (haversine, quando houver
--      origem geocodificada e GPS recente < 10 min) e depois bairro_base.
-- Mantém a trava de concorrência (motorista com corrida ativa — aceita /
-- a_caminho / cheguei / em_andamento — não recebe outra) e a exclusão de
-- conflito com agendamento (±60 min). Se a operação está bloqueada por
-- inadimplência (mob_config operacao_status.status = 'bloqueada'), recusa
-- sem despachar. Sem motorista livre, o comportamento atual se mantém
-- (status 'sem_motorista').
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
    and m.online = true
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
    -- 4º: bairro igual, depois online há mais tempo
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

-- ============================ (7) RPC: RESPONDER DESPACHO (reescrita) ============================
-- Igual à 0002 (link de acompanhamento via mob_config 'app_url'), ACRESCENTANDO:
-- ao aceitar, além de expirar as demais ofertas desta corrida, expirar
-- também as ofertas 'enviado' DESSE motorista em OUTRAS corridas
-- (ele ficou ocupado).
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
    -- o motorista ficou ocupado: expira as ofertas dele em OUTRAS corridas
    update public.mob_despachos
      set status = 'expirado', respondido_at = now()
      where motorista_id = v_motorista.id and corrida_id <> v_corrida.id and status = 'enviado';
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

-- ============================ (8) RPC: ATUALIZAR STATUS DA CORRIDA ============================
-- Ações do motorista pelo app/link: a_caminho, cheguei, iniciada, finalizada.
-- 'cheguei' É UM STATUS REAL: grava status='cheguei', cheguei_at e avisa o
-- passageiro na fila de envio. 'iniciada' vale a partir de 'aceita',
-- 'a_caminho' ou 'cheguei'. 'finalizada' delega para mob_concluir_corrida
-- e retorna o resultado dela.
create or replace function public.mob_atualizar_status_corrida(
  p_corrida_id uuid, p_motorista_id uuid, p_acao text
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_corrida public.mob_corridas%rowtype;
  v_passageiro public.mob_passageiros%rowtype;
  v_novo_status text;
  v_resultado jsonb;
begin
  if p_acao not in ('a_caminho','cheguei','iniciada','finalizada') then
    return jsonb_build_object('ok', false, 'erro', 'acao_invalida');
  end if;

  select * into v_corrida from public.mob_corridas where id = p_corrida_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada');
  end if;
  if v_corrida.motorista_id is distinct from p_motorista_id then
    return jsonb_build_object('ok', false, 'erro', 'motorista_diferente');
  end if;

  if p_acao = 'a_caminho' then
    if v_corrida.status <> 'aceita' then
      return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
    end if;
    v_novo_status := 'a_caminho';
    update public.mob_corridas
      set status = v_novo_status, a_caminho_at = now(), updated_at = now()
      where id = p_corrida_id;
  elsif p_acao = 'cheguei' then
    if v_corrida.status <> 'a_caminho' then
      return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
    end if;
    v_novo_status := 'cheguei';
    update public.mob_corridas
      set status = 'cheguei', cheguei_at = now(), updated_at = now()
      where id = p_corrida_id;
    select * into v_passageiro from public.mob_passageiros where id = v_corrida.passageiro_id;
    if v_passageiro.telefone is not null then
      insert into public.mob_fila_envio (telefone_destino, corpo, tipo, corrida_id)
      values (v_passageiro.telefone,
        'Seu motorista chegou ao local de embarque.',
        'texto', p_corrida_id);
    end if;
  elsif p_acao = 'iniciada' then
    if v_corrida.status not in ('aceita','a_caminho','cheguei') then
      return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
    end if;
    v_novo_status := 'em_andamento';
    update public.mob_corridas
      set status = v_novo_status, em_andamento_at = now(), updated_at = now()
      where id = p_corrida_id;
  else -- p_acao = 'finalizada'
    if v_corrida.status <> 'em_andamento' then
      return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
    end if;
    v_resultado := public.mob_concluir_corrida(p_corrida_id, p_motorista_id);
    return v_resultado;
  end if;

  return jsonb_build_object('ok', true, 'status', v_novo_status);
end;
$$;

-- ============================ (9) RPC: REDISTRIBUIR CORRIDA ============================
-- Central redistribui uma corrida: para um motorista específico (atribuição
-- direta) ou para o próximo livre (novo despacho).
-- Recusa corrida finalizada/cancelada. Expira os despachos 'enviado' da
-- corrida. Com motorista informado: valida aprovado + online + livre
-- (mesmo critério de mob_verificar_disponibilidade, usando a agendada_para
-- da própria corrida como referência) e atribui direto, avisando passageiro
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
       or v_motorista.online <> true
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
