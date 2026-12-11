-- Sennx Mobilidade — Migration 0008 (alertas ao passageiro com link de acompanhamento)
-- Projeto Supabase: Sennx Evolutia (urzzftfxqboglltupeuf)
-- COMO APLICAR: rodar no SQL Editor do Supabase (projeto sennx-evolutia),
-- DEPOIS da 0007. Não aplicar automaticamente: só escrever o arquivo.
-- Reaplicável: guardas em information_schema (idempotente).
-- Não criar tabelas fora do prefixo mob_* para não misturar com o CRM Sennx.
--
-- Motivo: o passageiro passa a receber o link de acompanhamento da corrida
-- (${MOB_APP_URL}/acompanhar?id=<corrida_id>) no WhatsApp — na confirmação
-- (mob-orchestrator), quando o motorista aceita (mob-driver-action) e nos
-- alertas de "a caminho" e "cheguei" (mob-driver-action). Para o link não
-- ser enviado duas vezes, a corrida ganha um marcador de envio.
--
-- Conteúdo:
--   (1) mob_corridas.link_mapa_enviado_em timestamptz null (marcador de
--       deduplicação do envio do link de acompanhamento; null = ainda não
--       enviado).
--   (2) Redefinição de mob_atualizar_status_corrida (cópia do corpo da
--       0004) REMOVENDO apenas o insert em mob_fila_envio do ramo
--       'cheguei' ("Seu motorista chegou ao local de embarque."). O alerta
--       de cheguei passa a ser enviado pelo mob-driver-action COM o link
--       do mapa — se o insert ficasse aqui, o passageiro receberia o
--       "cheguei" DUPLICADO. Nenhuma transição, validação ou outro
--       comportamento do RPC foi alterado.
--
-- ATENÇÃO AO DEPLOY: o deploy das edge functions acontece ANTES desta
-- migration ser aplicada. As funções leem/gravam link_mapa_enviado_em de
-- forma tolerante (select/update com erro ignorado): sem a coluna, o link
-- é enviado sem marcar e nada quebra — a deduplicação só passa a valer
-- depois que esta migration for aplicada.

-- ============================ (1) MARCADOR DE ENVIO DO LINK ============================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mob_corridas'
      and column_name = 'link_mapa_enviado_em'
  ) then
    alter table public.mob_corridas
      add column link_mapa_enviado_em timestamptz;
  end if;
end $$;

-- ============================ (2) RPC: ATUALIZAR STATUS DA CORRIDA ============================
-- Cópia do corpo da 0004, com UMA única mudança: removido o insert em
-- mob_fila_envio do ramo 'cheguei'. O alerta de cheguei (agora COM o link
-- de acompanhamento) é enviado pelo mob-driver-action, após o RPC
-- confirmar a transição — manter o insert aqui duplicaria a mensagem.
-- A variável v_passageiro foi mantida na declaração para preservar a
-- estrutura original; ela não é mais usada desde a remoção do insert.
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
    -- (0008) Sem insert em mob_fila_envio aqui: o alerta de cheguei é
    -- enviado pelo mob-driver-action, COM o link de acompanhamento.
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
