# Sennx Mobilidade — Contrato de construção (MVP Fase 0 + 1)

Projeto: central de corridas própria para Marataízes/ES, no estilo da Maria.
Plano completo: `PLANO.md`. Este arquivo é o contrato técnico que as duas
frentes (edge functions e app web) devem seguir à risca.

## Banco — Supabase Sennx Evolutia (ref `urzzftfxqboglltupeuf`)

- URL: `https://urzzftfxqboglltupeuf.supabase.co`
- Migration: `supabase/migrations/0001_mobilidade.sql` (aplicar no SQL Editor do
  projeto sennx-evolutia; NÃO criar outro projeto Supabase).
- Todas as tabelas usam o prefixo `mob_`. Não tocar nas tabelas do CRM Sennx
  (`plans`, `companies`, `profiles`, `leads`, `conversations`, etc.).
- Auth do painel: Supabase Auth do mesmo projeto (login do Robson funciona).

### Tabelas (ver SQL para colunas exatas)

- `mob_config` (key, value jsonb) — seeds: `tarifa` {base 6.00, por_km 2.50,
  por_minuto 0.50, minimo 8.00, taxa_central_pct 0}, `cobertura` {cidade
  "Marataízes/ES", bairros[]}, `whatsapp` {numero_central null, instancia
  "sennx-mobilidade"}.
- `mob_passageiros` (id, nome, telefone unique, created_at, updated_at).
- `mob_motoristas` (id, nome, telefone unique, cpf, cnh, carro_modelo,
  carro_cor, carro_placa, carro_ano, pix_chave, status
  pendente/aprovado/bloqueado, online boolean, bairro_base, lat, lng,
  ultima_localizacao_at, created_at, updated_at).
- `mob_corridas` (id, passageiro_id, motorista_id, origem_texto, origem_lat,
  origem_lng, origem_bairro, destino_texto, destino_lat, destino_lng,
  destino_bairro, distancia_km, tempo_min, preco, status, canal, motivo_cancelamento,
  created_at, updated_at, aceita_at, concluida_at, cancelada_at).
  Status: solicitada, aguardando_confirmacao, despachada, aceita, a_caminho,
  em_andamento, concluida, cancelada, sem_motorista.
- `mob_despachos` (id, corrida_id, motorista_id, token unique, status
  enviado/aceito/recusado/expirado, enviado_at, respondido_at).
- `mob_pagamentos` (id, corrida_id, valor, meio default 'pix', status
  pendente/pago, recebedor, created_at, pago_at).
- `mob_avaliacoes` (id, corrida_id, de_quem passageiro/motorista, nota 1-5,
  comentario, created_at).
- `mob_conversas` (id, passageiro_id, telefone, estado jsonb, status, created_at,
  updated_at) — estado da conversa da IA (etapa, origem, destino, preço...).
- `mob_mensagens` (id, conversa_id, direcao entrada/saida, corpo, created_at).
- `mob_fila_envio` (id, telefone_destino, corpo, tipo, corrida_id, status
  pendente/enviado/falha, tentativas, erro, created_at, enviado_at).

### RPCs (SECURITY DEFINER, já no SQL)

- `mob_despachar_corrida(p_corrida_id uuid) -> jsonb` — escolhe motorista
  aprovado+online (prioriza bairro_base = origem_bairro), cria despacho com
  token, marca corrida `despachada`. Sem motorista: marca `sem_motorista`.
  Retorno: {ok, despacho_id, token, motorista:{id,nome,telefone,carro_modelo,
  carro_cor,carro_placa}} ou {ok:false, erro}.
- `mob_responder_despacho(p_token text, p_acao text) -> jsonb` — 'aceitar' ou
  'recusar'. Aceitar trava a corrida (FOR UPDATE), expira outras ofertas e
  enfileira confirmação ao passageiro. Recusar despacha o próximo.
- `mob_concluir_corrida(p_corrida_id uuid, p_motorista_id uuid) -> jsonb` —
  marca concluída e cria `mob_pagamentos` pendente (Pix ao motorista).
- `mob_cancelar_corrida(p_corrida_id uuid, p_motivo text) -> jsonb`.

### RLS

- `authenticated` (login Supabase Auth): ALL em todas as tabelas `mob_*`.
- `anon`: sem acesso direto, exceto INSERT em `mob_motoristas` com
  `status = 'pendente'` (cadastro público de motorista). Links do motorista
  passam pelas RPCs.
- A migration inclui os GRANTs nas tabelas `mob_*` (para `authenticated` e
  `service_role`, e INSERT em `mob_motoristas` para `anon`): sem GRANT, o
  papel recebe "permission denied for table" antes da política RLS.

## Edge functions (Deno, `supabase/functions/`)

Padrão da Maria em `~/workspace/maria-fs-intimos/supabase/functions/`:
`nina-orchestrator` (Gemini via `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`,
modelos `gemini-3.5-flash-lite` / `gemini-3.8-flash`, tools OpenAI),
`evolution-webhook`, `whatsapp-sender`, `_shared/evolution.ts`.
NÃO copiar chaves/segredos de lá. As novas funções leem segredos do ambiente
Supabase (definir no dashboard depois, nunca no repo):
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`,
`EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `MOB_APP_URL` (URL do app Vercel).

Funções a criar (nomes exatos):

1. `mob-webhook` — `verify_jwt = false` em `supabase/config.toml`. Recebe
   webhook da Evolution (mensagem de passageiro/motorista), normaliza telefone
   (BR, E.164 sem +), grava `mob_mensagens` (entrada) e `mob_conversas`,
   invoca `mob-orchestrator`. Ignora mensagens `fromMe`.
2. `mob-orchestrator` — **Eva**, atendente de IA (Gemini). É a mesma agente do
   Sennx Evolutia (tom consultivo e cordial); a oferta do Sennx (R$ 1.997)
   não se aplica aqui — a Eva só atende corridas. Roteiro: cumprimenta, coleta
   origem e destino (aceita endereço digitado ou localização), chama a tool
   `calcular_corrida` (via `mob-route`), apresenta distância/tempo/preço,
   pede confirmação; ao confirmar, cria passageiro + corrida
   (status `aguardando_confirmacao` -> `solicitada`), chama `mob-dispatch`.
   Também responde status de corrida e cancela a pedido. Respostas curtas,
   em pt-BR, tom simpático. Enfileira respostas em `mob_fila_envio`
   (não envia direto).
3. `mob-route` — geocodifica origem/destino com Nominatim
   (`nominatim.openstreetmap.org`, User-Agent `SennxMobilidade/1.0`, viés
   Marataízes/ES) e calcula rota com OSRM público
   (`router.project-osrm.org/route/v1/driving/`). Retorna
   {origem:{lat,lng,texto,bairro}, destino:{...}, distancia_km, tempo_min}.
   Se geocodificação falhar: retorna {ok:false, erro} para a IA pedir
   esclarecimento (não inventar endereço).
4. `mob-dispatch` — chama `mob_despachar_corrida`, monta a mensagem de oferta
   ao motorista (origem, destino, distância, tempo, valor da corrida) com o
   link de aceite `${MOB_APP_URL}/motorista?token=<token>` e enfileira em
   `mob_fila_envio`. Se `sem_motorista`, enfileira aviso ao passageiro.
5. `mob-sender` — consome `mob_fila_envio` pendente e envia via Evolution
   (`POST {EVOLUTION_API_URL}/message/sendText/{instancia}`, header apikey
   `EVOLUTION_API_KEY`, instância de `mob_config.whatsapp.instancia`).
   Marca enviado/falha + tentativas. Não envia se WhatsApp não configurado.
6. `mob-driver-action` — `verify_jwt = false`. Endpoint público
   `POST {token, acao}` e `GET ?token=` (consulta os dados da oferta para a
   página do motorista: corrida, motorista, origem, destino, preço, status).
   POST chama `mob_responder_despacho` para aceitar/recusar,
   `mob_concluir_corrida` para concluir, atualiza a corrida para `a_caminho`
   (ação `a_caminho`, só quando aceita) e o toggle online/offline do
   motorista (ações `online`/`offline`). Nunca expõe dados de outros.
7. `mob-cron-dispatch` — re-despacha ofertas `enviado` há mais de 3 minutos
   sem resposta (marca expirado, chama `mob-dispatch`). Invocável
   manualmente; cron do Supabase fica para depois.

Preço: `preco = max(minimo, base + por_km*distancia_km + por_minuto*tempo_min)`,
lido de `mob_config.tarifa`. Arredondar para 2 casas.

## App web (Vite + React + TS + Tailwind)

Scaffold já criado na raiz do projeto (copiar padrão da Maria:
`~/workspace/maria-fs-intimos/` — `package.json`, `vite.config.ts`,
`tailwind.config.ts`, `src/integrations/supabase/client.ts`).
Env: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (ver `.env.example`).
Identidade: verde meio azul (teal), marca "Sennx Mobilidade".

Rotas:
- `/` — Painel da Central (login Supabase Auth obrigatório): corridas ao
  vivo (solicitada/despachada/aceita/em andamento), motoristas online,
  histórico com busca, aprovação de motoristas (pendente -> aprovado),
  configuração de tarifa e cobertura (edita `mob_config`), resumo do dia.
- `/motorista?token=<token>` — página pública do motorista: mostra a oferta
  (origem, destino, distância, tempo, valor), botões Aceitar / Recusar
  (chamam `mob-driver-action`), e após aceitar: botão "Concluir corrida"
  (chama `mob_concluir_corrida` via edge `mob-driver-action` com ação
  concluir) e toggle online/offline.
- `/motorista/cadastro` — formulário de cadastro de motorista (grava
  `mob_motoristas` status pendente).

## Deploy

- Vercel, projeto `sennx-mobilidade`. `vercel.json` com SPA rewrites.
- Env vars no Vercel: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
- `.env` local NÃO vai para o Git. Segredos de edge function NÃO vão no repo.

## O que NÃO fazer

- Não conectar WhatsApp real, não escanear QR, não gastar saldo.
- Não criar projeto Supabase novo. Não mexer em Maria, CRM FS, Sennx CRM,
  CRM Solar. Não commitar `.env` nem chaves.
- Não inventar preços finais: os valores em `mob_config.tarifa` são sugestão
  inicial e precisam da confirmação do Robson.
