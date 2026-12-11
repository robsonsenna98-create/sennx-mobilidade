-- Sennx Mobilidade — Migration 0005 (sincronização automática de bloqueio)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0004. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: create if not exists / DO com guarda.
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
--
-- Contexto: hoje mob_config 'operacao_status' ({"status":"ativa"} ou
-- {"status":"bloqueada"}) é ajustado manualmente na Central e é a fonte da
-- verdade do bloqueio por inadimplência. A Sennx Evolutia passa a atualizar
-- esse status automaticamente via edge function mob-billing-sync (chamada
-- pela Sennx quando a fatura do cliente vence há mais de 7 dias, ou quando
-- o pagamento é confirmado). O formato da chave operacao_status NÃO muda:
-- só passam a existir os campos origem/motivo/fatura_id/atualizado_em no
-- valor, e a chave mob_config 'empresa' guarda o vínculo com a empresa
-- cliente da Sennx ({sennx_company_id, nome}).
--
-- Conteúdo:
--   (1) Tabela mob_sync_eventos: idempotência dos eventos de sync
--       (event_id único — evento repetido não é reaplicado).
--   (2) Tabela mob_bloqueios_log: auditoria de cada mudança de status
--       (anterior/novo, origem, fatura, hash do payload).
-- A edge function mob-billing-sync grava nas duas tabelas; sem esta
-- migration aplicada, os eventos de sync falham (a função é deployada
-- antes, mas só opera depois da migration).

-- ==================== (1) mob_sync_eventos ====================
create table if not exists public.mob_sync_eventos (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique,
  tipo text not null check (tipo in ('bloqueio', 'desbloqueio')),
  empresa_ref uuid,
  fatura_id text,
  resultado text not null,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists mob_sync_eventos_empresa_idx
  on public.mob_sync_eventos (empresa_ref, created_at desc);

alter table public.mob_sync_eventos enable row level security;

-- Central (operador da empresa cliente, logado no Supabase Auth): acesso total.
drop policy if exists central_all_mob_sync_eventos on public.mob_sync_eventos;
create policy central_all_mob_sync_eventos on public.mob_sync_eventos
  for all to authenticated using (true) with check (true);

grant select, insert, update, delete
  on public.mob_sync_eventos
  to authenticated, service_role;

-- ==================== (2) mob_bloqueios_log ====================
create table if not exists public.mob_bloqueios_log (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  status_anterior text,
  status_novo text not null,
  origem text not null default 'sennx',
  fatura_id text,
  payload_hash text,
  created_at timestamptz not null default now()
);

create index if not exists mob_bloqueios_log_evento_idx
  on public.mob_bloqueios_log (event_id);
create index if not exists mob_bloqueios_log_created_idx
  on public.mob_bloqueios_log (created_at desc);

alter table public.mob_bloqueios_log enable row level security;

-- Central (operador da empresa cliente, logado no Supabase Auth): acesso total.
drop policy if exists central_all_mob_bloqueios_log on public.mob_bloqueios_log;
create policy central_all_mob_bloqueios_log on public.mob_bloqueios_log
  for all to authenticated using (true) with check (true);

grant select, insert, update, delete
  on public.mob_bloqueios_log
  to authenticated, service_role;
