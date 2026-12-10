-- Sennx Mobilidade — Migration 0001
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia).
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
-- RLS: painel da central usa Supabase Auth (usuários do próprio projeto Sennx).
-- Links públicos do motorista usam token (RPC SECURITY DEFINER), sem acesso direto às tabelas.

-- ============================ CONFIG ============================
create table if not exists public.mob_config (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.mob_config (key, value) values
  ('tarifa', '{"base": 6.00, "por_km": 2.50, "por_minuto": 0.50, "minimo": 8.00, "taxa_central_pct": 0}'::jsonb),
  ('cobertura', '{"cidade": "Marataízes/ES", "bairros": ["Centro", "Cidade Nova", "Ilmenita", "Barra do Itapemirim", "Pontal", "Lagoa do Siri", "Praia das Neves", "Jacaraípe", "Boa Vista", "Santa Rita"], "observacao": "Ajustar bairros e limites com o Robson"}'::jsonb),
  ('whatsapp', '{"numero_central": null, "instancia": "sennx-mobilidade", "observacao": "Preencher o numero quando o Robson indicar"}'::jsonb)
on conflict (key) do nothing;

-- ============================ PASSAGEIROS ============================
create table if not exists public.mob_passageiros (
  id uuid primary key default gen_random_uuid(),
  nome text,
  telefone text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================ MOTORISTAS ============================
create table if not exists public.mob_motoristas (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  telefone text not null unique,
  cpf text,
  cnh text,
  carro_modelo text,
  carro_cor text,
  carro_placa text,
  carro_ano int,
  pix_chave text,
  status text not null default 'pendente' check (status in ('pendente','aprovado','bloqueado')),
  online boolean not null default false,
  bairro_base text,
  lat numeric,
  lng numeric,
  ultima_localizacao_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================ CORRIDAS ============================
create table if not exists public.mob_corridas (
  id uuid primary key default gen_random_uuid(),
  passageiro_id uuid references public.mob_passageiros(id) on delete set null,
  motorista_id uuid references public.mob_motoristas(id) on delete set null,
  origem_texto text not null,
  origem_lat numeric,
  origem_lng numeric,
  origem_bairro text,
  destino_texto text not null,
  destino_lat numeric,
  destino_lng numeric,
  destino_bairro text,
  distancia_km numeric,
  tempo_min int,
  preco numeric,
  status text not null default 'solicitada' check (status in (
    'solicitada','aguardando_confirmacao','despachada','aceita',
    'a_caminho','em_andamento','concluida','cancelada','sem_motorista'
  )),
  canal text not null default 'whatsapp',
  motivo_cancelamento text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  aceita_at timestamptz,
  concluida_at timestamptz,
  cancelada_at timestamptz
);

-- ============================ DESPACHOS ============================
create table if not exists public.mob_despachos (
  id uuid primary key default gen_random_uuid(),
  corrida_id uuid not null references public.mob_corridas(id) on delete cascade,
  motorista_id uuid not null references public.mob_motoristas(id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  status text not null default 'enviado' check (status in ('enviado','aceito','recusado','expirado')),
  enviado_at timestamptz not null default now(),
  respondido_at timestamptz
);

-- ============================ PAGAMENTOS ============================
create table if not exists public.mob_pagamentos (
  id uuid primary key default gen_random_uuid(),
  corrida_id uuid not null references public.mob_corridas(id) on delete cascade,
  valor numeric not null,
  meio text not null default 'pix',
  status text not null default 'pendente' check (status in ('pendente','pago')),
  recebedor text,
  created_at timestamptz not null default now(),
  pago_at timestamptz
);

-- ============================ AVALIAÇÕES ============================
create table if not exists public.mob_avaliacoes (
  id uuid primary key default gen_random_uuid(),
  corrida_id uuid not null references public.mob_corridas(id) on delete cascade,
  de_quem text not null check (de_quem in ('passageiro','motorista')),
  nota int not null check (nota between 1 and 5),
  comentario text,
  created_at timestamptz not null default now()
);

-- ============================ CONVERSAS / MENSAGENS (IA WhatsApp) ============================
create table if not exists public.mob_conversas (
  id uuid primary key default gen_random_uuid(),
  passageiro_id uuid references public.mob_passageiros(id) on delete set null,
  telefone text not null,
  estado jsonb not null default '{}'::jsonb,
  status text not null default 'ativa',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists mob_conversas_telefone_ativa_idx
  on public.mob_conversas (telefone) where status = 'ativa';

create table if not exists public.mob_mensagens (
  id uuid primary key default gen_random_uuid(),
  conversa_id uuid not null references public.mob_conversas(id) on delete cascade,
  direcao text not null check (direcao in ('entrada','saida')),
  corpo text not null,
  created_at timestamptz not null default now()
);

-- ============================ FILA DE ENVIO (WhatsApp) ============================
create table if not exists public.mob_fila_envio (
  id uuid primary key default gen_random_uuid(),
  telefone_destino text not null,
  corpo text not null,
  tipo text not null default 'texto',
  corrida_id uuid references public.mob_corridas(id) on delete set null,
  status text not null default 'pendente' check (status in ('pendente','enviado','falha')),
  tentativas int not null default 0,
  erro text,
  created_at timestamptz not null default now(),
  enviado_at timestamptz
);

-- ============================ ÍNDICES ============================
create index if not exists mob_corridas_status_idx on public.mob_corridas (status, created_at desc);
create index if not exists mob_corridas_motorista_idx on public.mob_corridas (motorista_id, created_at desc);
create index if not exists mob_corridas_passageiro_idx on public.mob_corridas (passageiro_id, created_at desc);
create index if not exists mob_despachos_corrida_idx on public.mob_despachos (corrida_id, enviado_at);
create index if not exists mob_motoristas_online_idx on public.mob_motoristas (online, status);
create index if not exists mob_fila_envio_pendente_idx on public.mob_fila_envio (status, created_at);
create index if not exists mob_mensagens_conversa_idx on public.mob_mensagens (conversa_id, created_at);

-- ============================ RLS ============================
alter table public.mob_config enable row level security;
alter table public.mob_passageiros enable row level security;
alter table public.mob_motoristas enable row level security;
alter table public.mob_corridas enable row level security;
alter table public.mob_despachos enable row level security;
alter table public.mob_pagamentos enable row level security;
alter table public.mob_avaliacoes enable row level security;
alter table public.mob_conversas enable row level security;
alter table public.mob_mensagens enable row level security;
alter table public.mob_fila_envio enable row level security;

-- Central (usuário logado no Supabase Auth): acesso total de leitura e escrita.
-- Anônimo: sem acesso direto (links do motorista passam pelas RPCs).
-- Exceção: cadastro público de motorista (página /motorista/cadastro, sem
-- login) pode INSERIR em mob_motoristas, somente com status 'pendente'.
-- Políticas explícitas por tabela (sem DO/FOREACH, para máxima compatibilidade).
create policy central_all_mob_config on public.mob_config
  for all to authenticated using (true) with check (true);
create policy central_all_mob_passageiros on public.mob_passageiros
  for all to authenticated using (true) with check (true);
create policy central_all_mob_motoristas on public.mob_motoristas
  for all to authenticated using (true) with check (true);
create policy central_all_mob_corridas on public.mob_corridas
  for all to authenticated using (true) with check (true);
create policy central_all_mob_despachos on public.mob_despachos
  for all to authenticated using (true) with check (true);
create policy central_all_mob_pagamentos on public.mob_pagamentos
  for all to authenticated using (true) with check (true);
create policy central_all_mob_avaliacoes on public.mob_avaliacoes
  for all to authenticated using (true) with check (true);
create policy central_all_mob_conversas on public.mob_conversas
  for all to authenticated using (true) with check (true);
create policy central_all_mob_mensagens on public.mob_mensagens
  for all to authenticated using (true) with check (true);
create policy central_all_mob_fila_envio on public.mob_fila_envio
  for all to authenticated using (true) with check (true);

create policy mob_motoristas_anon_insert on public.mob_motoristas
  for insert to anon with check (status = 'pendente');

-- ============================ GRANTS ============================
-- RLS sozinha não basta: sem GRANT o papel recebe "permission denied for
-- table" antes mesmo da política ser avaliada. Conceder só nas tabelas mob_*.
grant select, insert, update, delete
  on public.mob_config, public.mob_passageiros, public.mob_motoristas,
     public.mob_corridas, public.mob_despachos, public.mob_pagamentos,
     public.mob_avaliacoes, public.mob_conversas, public.mob_mensagens,
     public.mob_fila_envio
  to authenticated, service_role;
grant insert on public.mob_motoristas to anon;

-- ============================ RPC: DESPACHAR ============================
-- Escolhe o motorista aprovado + online mais adequado que ainda não recebeu
-- oferta desta corrida. Sem GPS ao vivo no MVP: prioriza bairro_base igual
-- ao bairro de origem; desempata por quem está online há mais tempo.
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
  order by (m.bairro_base = v_corrida.origem_bairro) desc nulls last,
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
      'carro_placa', v_motorista.carro_placa
    )
  );
end;
$$;

-- ============================ RPC: RESPONDER DESPACHO ============================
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
      insert into public.mob_fila_envio (telefone_destino, corpo, tipo, corrida_id)
      values (v_passageiro.telefone,
        format('Sua corrida foi aceita! %s está indo até você. Carro: %s %s — Placa: %s. Valor: R$ %s.',
          v_motorista.nome, v_motorista.carro_modelo, coalesce(v_motorista.carro_cor, ''),
          coalesce(v_motorista.carro_placa, ''), to_char(v_corrida.preco, 'FM999G990D00')),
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

-- ============================ RPC: CONCLUIR CORRIDA ============================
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
  if v_corrida.status not in ('aceita','a_caminho','em_andamento') then
    return jsonb_build_object('ok', false, 'erro', 'status_invalido', 'status', v_corrida.status);
  end if;

  update public.mob_corridas
    set status = 'concluida', concluida_at = now(), updated_at = now()
    where id = p_corrida_id;

  insert into public.mob_pagamentos (corrida_id, valor, meio, status, recebedor)
  values (p_corrida_id, coalesce(v_corrida.preco, 0), 'pix', 'pendente', 'motorista')
  on conflict do nothing;

  return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id, 'valor', v_corrida.preco);
end;
$$;

-- ============================ RPC: CANCELAR CORRIDA ============================
create or replace function public.mob_cancelar_corrida(p_corrida_id uuid, p_motivo text default null)
returns jsonb
language plpgsql
security definer
as $$
begin
  update public.mob_corridas
    set status = 'cancelada', motivo_cancelamento = p_motivo,
        cancelada_at = now(), updated_at = now()
    where id = p_corrida_id
      and status not in ('concluida','cancelada');
  update public.mob_despachos
    set status = 'expirado', respondido_at = now()
    where corrida_id = p_corrida_id and status = 'enviado';
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'corrida_nao_encontrada_ou_finalizada');
  end if;
  return jsonb_build_object('ok', true, 'corrida_id', p_corrida_id);
end;
$$;
