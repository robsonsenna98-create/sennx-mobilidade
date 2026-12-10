-- Sennx Mobilidade — Migration 0003 (preços fixos por bairro)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0002. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: create if not exists / drop policy if exists / DO com guarda.
-- A tabela começa VAZIA: é o cliente (empresa) quem cadastra os pares de
-- bairros e o preço fixo dentro do próprio acesso dele (Painel da Central >
-- Configurações > Preços por bairro). Nenhum valor padrão de tarifa é fixado.
-- Quando origem e destino caem numa tarifa ativa, o preço fixo vale no lugar
-- do cálculo por km/min (ver mob-orchestrator / buscarTarifaBairro).
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.

-- ============================ TABELA ============================
create table if not exists public.mob_tarifas_bairro (
  id uuid primary key default gen_random_uuid(),
  origem_bairro text not null,
  destino_bairro text not null,
  preco_fixo numeric not null check (preco_fixo > 0),
  ativa boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Um par de bairros só tem uma tarifa: a comparação ignora maiúsculas e
-- espaços nas pontas (o bairro vem do Nominatim e do cadastro da central).
create unique index if not exists mob_tarifas_bairro_par_idx
  on public.mob_tarifas_bairro (lower(btrim(origem_bairro)), lower(btrim(destino_bairro)));

create index if not exists mob_tarifas_bairro_ativa_idx
  on public.mob_tarifas_bairro (ativa, lower(btrim(origem_bairro)), lower(btrim(destino_bairro)));

-- ============================ RLS ============================
alter table public.mob_tarifas_bairro enable row level security;

-- Central (usuário logado no Supabase Auth): acesso total de leitura e escrita.
drop policy if exists central_all_mob_tarifas_bairro on public.mob_tarifas_bairro;
create policy central_all_mob_tarifas_bairro on public.mob_tarifas_bairro
  for all to authenticated using (true) with check (true);

-- ============================ GRANTS ============================
-- RLS sozinha não basta: sem GRANT o papel recebe "permission denied for
-- table" antes mesmo da política ser avaliada.
grant select, insert, update, delete
  on public.mob_tarifas_bairro
  to authenticated, service_role;
