-- Sennx Mobilidade — Migration 0007 (cobrança via Pix)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0006. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: guardas em information_schema / pg_constraint (idempotente).
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
--
-- Motivo: a Eva passa a perguntar a forma de pagamento (Pix ou dinheiro)
-- antes de confirmar a corrida, e na finalização a cobrança Pix é gerada
-- automaticamente (BR Code copia-e-cola, sem API e sem Efí) e enviada ao
-- passageiro no WhatsApp. A chave Pix e o recebedor são cadastrados pela
-- central em mob_config.pagamento {pix_chave, pix_recebedor} (a frente de
-- frontend cria os campos em Configurações; aqui só LEIA essa chave).
--
-- Conteúdo:
--   (1) mob_corridas.forma_pagamento text null | 'pix' | 'dinheiro'
--       (null = não informado; o pagamento segue como Pix por padrão).
--   (2) mob_pagamentos.copia_e_cola text null (BR Code gerado na
--       finalização; só é gerado uma vez — se já houver valor, não regera).
--   (3) mob_pagamentos.cobranca_obs text null (ex.: "sem chave Pix
--       cadastrada" quando a cobrança não puder ser gerada).

-- ============================ (1) FORMA DE PAGAMENTO DA CORRIDA ============================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mob_corridas'
      and column_name = 'forma_pagamento'
  ) then
    alter table public.mob_corridas
      add column forma_pagamento text;
  end if;
end $$;

-- Check: só 'pix' ou 'dinheiro' (null = não informado, segue o padrão Pix).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'mob_corridas_forma_pagamento_check'
  ) then
    alter table public.mob_corridas
      add constraint mob_corridas_forma_pagamento_check
      check (forma_pagamento is null or forma_pagamento in ('pix', 'dinheiro'));
  end if;
end $$;

-- ============================ (2) COPIA-E-COLA DO PIX NO PAGAMENTO ============================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mob_pagamentos'
      and column_name = 'copia_e_cola'
  ) then
    alter table public.mob_pagamentos
      add column copia_e_cola text;
  end if;
end $$;

-- ============================ (3) OBSERVAÇÃO DA COBRANÇA ============================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mob_pagamentos'
      and column_name = 'cobranca_obs'
  ) then
    alter table public.mob_pagamentos
      add column cobranca_obs text;
  end if;
end $$;
