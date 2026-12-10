# Sennx Mobilidade — Plano inicial

**Ideia:** app de corridas próprio e independente para Marataízes/ES, no estilo da Maria (FS Íntimos): o passageiro chama no WhatsApp, uma atendente de IA conversa, coleta origem e destino, calcula a corrida e despacha ao motorista mais próximo. Não é o Uber e não se integra ao Uber — é uma central própria.

**Atendente: Eva.** A IA que atende as corridas é a **Eva**, a mesma agente do Sennx Evolutia (tom consultivo e cordial). Não há uma agente nova com outro nome. A oferta do Sennx (R$ 1.997) **não se aplica aqui**: neste projeto a Eva só atende corridas — coleta origem e destino, calcula preço, despacha ao motorista e confirma.

**Status:** MVP (Fases 0–1) construído e validado em 2026-12-10; migration 0001 aplicada no Supabase sennx-evolutia (10 tabelas mob_* + 4 RPCs). GPS ao vivo implementado no código (ver §6) — falta aplicar a migration 0002 e fazer deploy das funções novas/alteradas. Cadastro de motoristas dentro da Central e preços fixos por bairro implementados no código em 2026-12-10 (ver §7) — falta aplicar a migration 0003 e fazer deploy do `mob-orchestrator`. O módulo de estoque do CRM Solar continua pausado, aguardando as aprovações do Robson — este projeto não substitui aquele.

---

## 1. Conceito e fluxos

### Fluxo do passageiro (WhatsApp)

1. Passageiro manda "Oi" no WhatsApp da Sennx Mobilidade.
2. A IA cumprimenta, pergunta o endereço de embarque (ou pede a localização do WhatsApp) e o destino.
3. A IA confirma os dois endereços e calcula: distância, tempo estimado e preço.
4. Passageiro confirma a corrida.
5. O sistema escolhe o motorista online mais próximo do embarque e envia a corrida para ele (link no WhatsApp do motorista).
6. Motorista aceita ou recusa. Se recusar, a corrida vai para o próximo mais próximo.
7. Passageiro recebe: nome do motorista, carro, placa, tempo de chegada e preço fechado.
8. Motorista busca o passageiro, faz a corrida e marca como concluída.
9. Passageiro paga (Pix) e, se quiser, avalia a corrida.

### Fluxo do motorista

1. **Cadastro:** nome, CPF, CNH, foto, dados do carro (modelo, cor, placa, ano), foto do carro, chave Pix para receber, telefone WhatsApp.
2. **Aprovação:** a central aprova o cadastro antes do motorista entrar em operação.
3. **Ficar online:** motorista abre o link/painel e marca "online". Só motoristas online recebem corridas.
4. **Receber corrida:** chega uma mensagem no WhatsApp dele com origem, destino, distância, tempo e valor da corrida, com botões "Aceitar" e "Recusar".
5. **Aceitar:** o passageiro é avisado e o motorista segue para o embarque.
6. **Concluir:** ao chegar ao destino, marca a corrida como concluída. A corrida entra no histórico e no acerto de contas dele.

### Fluxo da central (Robson/operador)

- Ver corridas em andamento, motoristas online e fila de espera.
- Intervir manualmente: reatribuir corrida, cancelar, falar com passageiro ou motorista.
- Aprovar cadastros de motoristas.
- Acompanhar valores: corridas do dia, quanto cada motorista fez, acertos de pagamento.

---

## 2. Arquitetura proposta — reaproveitando a base da Maria

A Maria já provou que o modelo funciona: Vercel + Supabase + Gemini + Evolution API por QR manual. O Sennx Mobilidade usa a mesma base, com um projeto/app separado.

### O que reutilizar da Maria

| Peça | Como reaproveitar |
|---|---|
| App Vercel + Supabase | Mesma receita: app em Vercel, banco e funções no Supabase. Projeto novo, separado do crm-fs-intimos (não misturar os dados da loja com os das corridas). |
| Atendente de IA (Gemini) | A atendente é a **Eva**, a mesma agente do Sennx Evolutia (tom consultivo e cordial). Mesmo padrão do `nina-orchestrator`: recebe a mensagem, decide a resposta, chama ferramentas (buscar preço, despachar corrida). Só muda o roteiro: origem, destino, preço e despacho, em vez de produto e venda. A oferta do Sennx (R$ 1.997) não se aplica aqui — a Eva só atende corridas. |
| WhatsApp por QR (Evolution API) | Mesma Evolution, instância nova para a Sennx Mobilidade, número de WhatsApp próprio da central. |
| Padrão de conversa e leads | Passageiro vira um contato/lead; cada corrida vira uma conversa com histórico. |
| Pix | Robson já usa Efí. O pagamento da corrida pode usar a mesma lógica (QR Code + copia e cola). |

### O que é novo

- **Tabelas novas no Supabase:** `passageiros`, `motoristas`, `corridas`, `tarifas`, `pagamentos`, `avaliacoes`.
  - `motoristas`: dados pessoais, CNH, carro, placa, chave Pix, status (pendente/aprovado/bloqueado), online/offline, localização atual.
  - `corridas`: passageiro, motorista, origem, destino, distância, tempo, preço, status (solicitada, despachada, aceita, em andamento, concluída, cancelada), horários de cada etapa.
  - `tarifas`: preço base, preço por km, preço por minuto, taxa mínima, valores por período se houver.
  - `pagamentos`: corrida, valor, meio (Pix), status, quem recebeu.
- **Cálculo de rota:** precisa de uma API de mapas. Opções:
  - **Google Maps (Routes / Distance Matrix):** a mais precisa, cobra por requisição (há crédito gratuito mensal, depois pago). É o padrão para esse tipo de app.
  - **Mapbox Directions:** alternativa boa, preço por requisição, geralmente mais barato que o Google.
  - **OSRM (gratuito, OpenStreetMap):** sem custo, mas precisa hospedar ou usar servidor público instável; precisão menor e sem trânsito em tempo real. Serve para o MVP, não para a operação final.
  - Decisão: começar com OSRM ou Google no MVP e confirmar o custo por corrida antes de escalar.
- **Despacho (escolha do motorista):** lógica no banco/servidor — motoristas online ordenados pela distância até o embarque. Na fase 1, sem GPS em tempo real do motorista: usa o bairro/área informada por ele. GPS ao vivo só nas fases seguintes.
- **Painel da central:** tela web com corridas ao vivo, motoristas online, histórico, financeiro e aprovação de cadastros.

---

## 3. Fases de entrega — MVP primeiro

### Fase 0 — Base (preparação)
- Criar projeto Supabase novo (ou decidir se usa o mesmo projeto da Maria com tabelas separadas — recomendado: projeto separado).
- Criar app Vercel novo, copiar a estrutura da Maria (orquestrador Gemini + Evolution).
- Criar as tabelas base e a instância Evolution da Sennx Mobilidade.

### Fase 1 — MVP: WhatsApp + despacho por link
- Passageiro pede corrida no WhatsApp; IA coleta origem/destino, calcula preço (tabela de bairros/distância simples no início, API de mapas se viável) e confirma.
- Despacho: o motorista recebe a corrida por WhatsApp com link para aceitar/recusar. Sem app de motorista ainda — tudo por WhatsApp e link.
- Central acompanha por uma tela simples; acerto de pagamento feito por fora (Pix direto ao motorista, conferido pela central).
- **Isso já é um serviço funcionando.** É o MVP.

### Fase 2 — Painel do motorista
- Motorista tem uma tela web: ficar online/offline, ver corridas, aceitar/recusar, ver histórico e valores a receber.
- Cadastro e aprovação de motoristas pelo painel da central.

### Fase 3 — Pagamento e avaliação
- Pagamento via Pix dentro do fluxo (QR Code gerado na confirmação ou no fim da corrida).
- Avaliação do passageiro e do motorista após a corrida.
- Acerto automático: quanto cada motorista tem a receber, com taxa da central se houver.

### Fase 4 — Escala (só depois que o básico estiver rodando)
- GPS em tempo real do motorista e mapa ao vivo para o passageiro — **implementado no código (ver §6)**; falta aplicar a migration 0002 e fazer deploy das funções.
- Preço dinâmico, cadastro de passageiro no app, expansão para outras cidades.

---

## 4. Decisões que só o Robson pode tomar

1. **Área de cobertura:** só Marataízes ou inclui Itapemirim, Marataízes interior e distritos? Quais bairros no início?
2. **Preço:** qual o preço base (bandeirada), o valor por km e por minuto, e o valor mínimo da corrida?
3. **Taxa da central:** a Sennx Mobilidade cobra alguma taxa do motorista por corrida? Quanto?
4. **Primeiros motoristas:** quem são? Quantos começam? Eles já toparam?
5. **Número de WhatsApp:** qual número vai atender a central? É um número novo, só da Sennx Mobilidade?
6. **Pagamento:** o passageiro paga direto ao motorista no Pix dele, ou paga à central e a central repassa? Se repassa, de quanto em quanto tempo?
7. **Nome e marca:** Sennx Mobilidade é o nome final? Quer logo e cores próprias?
8. **Cadastro do motorista:** quais documentos exigir (CNH, CRLV do carro, antecedentes)? E idade mínima do carro?
9. **Horário de funcionamento:** 24 horas ou só em certos horários no início?

---

## 5. Riscos e limites honestos

- **Não é o Uber.** Não há integração com a Uber e não dá para criar "dentro do Uber". É uma central própria, independente.
- **Precisa de motoristas reais.** Sem motoristas cadastrados, aprovados e online, não há corrida. O sucesso depende de recrutar e manter motoristas.
- **WhatsApp por QR tem risco de bloqueio.** É o mesmo risco que a Maria corre: não é a API oficial. Se o número for bloqueado, a central para até recuperar outro número.
- **Cálculo de rota depende de API de mapas.** Sem API de mapas, o preço sai de tabela fixa por bairro/distância estimada — funciona, mas é menos preciso. Com Google/Mapbox, há custo por consulta.
- **Projeto grande.** Estimativa de esforço (trabalho de construção, sem prazo fechado):
  - Fase 0 (base): 1 a 2 horas.
  - Fase 1 (MVP no WhatsApp): 6 a 10 horas.
  - Fase 2 (painel do motorista): 4 a 6 horas.
  - Fase 3 (pagamento e avaliação): 3 a 5 horas.
  - Fase 4 (escala/GPS): a definir depois do MVP rodando.
  - Total até o MVP completo: em torno de 8 a 12 horas de construção, em partes, com testes entre cada etapa.
- **Legalização:** transporte de passageiros por aplicativo tem regras municipais. Vale verificar com a prefeitura de Marataízes se precisa de cadastro/autorização antes de operar.
- **O CRM Solar continua primeiro.** O módulo de estoque está pausado aguardando aprovações — este plano não muda isso. O Sennx Mobilidade só começa a ser construído quando o Robson liberar.

---

## 6. GPS ao vivo (implementado no código em 2026-12-10, aprovado pelo Robson)

Como funciona (igual a Uber/99): o celular do motorista envia a localização dele periodicamente; o sistema usa a posição real para escolher o motorista mais próximo e mostra o carro se movendo no mapa para o passageiro e para a central.

### O que foi construído
- **Envio de GPS (motorista):** na página `/motorista?token=`, quando o motorista está online e a oferta está aberta ou a corrida aceita, o navegador envia a posição a cada ~12 s via `mob-driver-action` (ação `localizacao`, autenticada pelo token do despacho; throttle de 5 s no servidor). Atualiza `mob_motoristas.lat/lng/ultima_localizacao_at`. Se o navegador negar a permissão, a página mostra o aviso e continua funcionando (o despacho volta a usar bairro).
- **Mapa ao vivo (Leaflet + OpenStreetMap, gratuito):** componente `MapaCorrida` com origem, destino, rota (OSRM, via `mob-route` com `geometria:true`) e marcador do motorista se movendo. Usado na página do passageiro e no Painel da Central.
- **Página do passageiro:** rota pública `/acompanhar?id=<uuid da corrida>` — busca a função pública `mob-tracking` a cada 10 s (só dados seguros, sem telefone) e mostra status, motorista, carro, preço e o mapa ao vivo. O link é incluído na mensagem de aceite do WhatsApp quando a central preenche a `app_url` em Configurações.
- **Painel da Central:** no cartão da corrida (aceita/a caminho/em andamento) há "Ver no mapa" com a posição ao vivo do motorista (Supabase Realtime + polling de 10 s de fallback); na aba Motoristas, mapa com todos os online que têm posição.
- **Despacho por distância real:** `mob_despachar_corrida` (migration 0002) prioriza motoristas com GPS recente (menos de 10 min) pela distância haversine até a origem (`mob_haversine_km`); sem GPS recente, mantém o critério antigo (bairro). O retorno inclui `distancia_motorista_km`.

### Arquivos
- Migration `supabase/migrations/0002_gps_ao_vivo.sql` — **escrita, NÃO aplicada** (aplicar no SQL Editor depois da 0001; é reaplicável). Inclui `mob_haversine_km`, o despacho por distância, o link de acompanhamento no aceite e a liberação das tabelas `mob_motoristas`/`mob_corridas` no Realtime.
- Funções novas/alteradas: `mob-tracking` (nova, pública), `mob-driver-action` (ação `localizacao`), `mob-route` (parâmetro `geometria`).
- Frontend: `src/components/MapaCorrida.tsx`, `src/hooks/usePosicaoMotorista.ts`, `src/pages/Acompanhar.tsx`, `src/lib/gps.ts`, e ajustes em `Motorista.tsx`, `Central.tsx`, `App.tsx`, `lib/mob.ts`. Mapa via `leaflet` + `react-leaflet`.

### Validação feita
- `npm run build` passa; `deno check` passa nas 3 funções.
- Teste local da migration 0002 com pglite (11 casos): haversine correto (1° ≈ 111,19 km), GPS recente vence bairro, GPS com mais de 10 min é ignorado, sem coordenadas mantém o critério antigo, link de acompanhamento só aparece com `app_url` configurada.

### Falta para o GPS funcionar de ponta a ponta
1. Aplicar a migration 0002 no SQL Editor do projeto Supabase sennx-evolutia.
2. Deploy das funções `mob-driver-action`, `mob-tracking` e `mob-route` (e configurar os segredos usuais).
3. Preencher a "URL do app" em Configurações no Painel da Central (campo novo) para o link de acompanhamento sair no WhatsApp.
4. Teste real: motorista aceitar e compartilhar posição, central ver o mapa ao vivo e passageiro abrir `/acompanhar?id=…`.

### Decisões pendentes (do Robson)
- Preços finais e número de WhatsApp da central: **não fixar** — o cliente (empresa) cadastra dentro do próprio acesso dele (decisão de 2026-12-10).
- Voz estilo Ana Talks (a Eva ligar para motorista/passageiro): pedido a confirmar, **não** construído neste MVP.
- Robson pediu um vídeo explicativo de como o app vai funcionar — fazer quando o app estiver no ar.

---

## 7. Cadastro de motoristas na Central e preços por bairro (implementado no código em 2026-12-10, pedido do Robson)

Pedido do Robson: dentro do acesso do cliente, a central cadastra os motoristas (com o número para receber a rota no WhatsApp do motorista) e configura os valores por bairro, como a Ana Telecomunicações faz com as configurações dela.

### Cadastro de motoristas na Central
- **Nova aba "Cadastro de motoristas" no Painel da Central** (além da aba "Motoristas online" e da "Aprovação de motoristas"): lista todos os motoristas cadastrados (nome, carro, placa, bairro base, telefone, status aprovado/pendente/bloqueado e online/offline) e formulário de cadastro com nome, telefone/WhatsApp, modelo e cor do veículo, placa, bairro base (com sugestão dos bairros da cobertura) e CPF/CNH opcionais.
- Quem é cadastrado pela central **já entra aprovado** (não passa pela aprovação) e já pode receber corridas. Ativar/desativar na mesma lista (aprovado ↔ bloqueado).
- O cadastro público `/motorista/cadastro` continua existindo (motorista se cadastra sozinho e cai em "pendente" para a central aprovar).
- **Aviso ao motorista já existia e foi confirmado:** o `mob-dispatch` monta a oferta (origem, destino, distância, tempo, valor) com o link de aceitar/recusar (`/motorista?token=<token>`) e enfileira em `mob_fila_envio` para o **telefone cadastrado do motorista**; o `mob-sender` envia via Evolution/WhatsApp. Nenhuma mudança foi necessária no despacho.

### Preços fixos por bairro
- **Migration `supabase/migrations/0003_tarifas_bairro.sql` — escrita, NÃO aplicada** (aplicar no SQL Editor depois da 0002; é reaplicável). Cria a tabela `mob_tarifas_bairro` (origem_bairro, destino_bairro, preco_fixo, ativa, created_at) com RLS e grants no mesmo padrão das migrations anteriores, índice único no par de bairros (ignora maiúsculas/espaços) e check `preco_fixo > 0`. **A tabela começa vazia: nenhum valor padrão de tarifa é fixado** — o cliente cadastra os pares e os preços.
- **Configurações > "Preços por bairro" no Painel da Central:** adicionar, editar, ativar/desativar e excluir tarifas (bairro de origem, bairro de destino, preço fixo). Os campos de bairro sugerem os bairros da cobertura e os bairros já usados nas corridas (lista livre — dá para digitar outro). Um par de bairros só tem uma tarifa.
- **Cálculo do preço (`mob-orchestrator` + `_shared/mob.ts`):** ao calcular a corrida, o novo helper `buscarTarifaBairro` procura uma tarifa ativa para o par (origem_bairro, destino_bairro); se houver, **vale o preço fixo** no lugar do cálculo por km/min; senão, mantém o cálculo atual (base + por km + por minuto, com mínimo). A tool `calcular_corrida` devolve `tarifa_fixa: true/false` e a Eva avisa o passageiro quando o valor é o preço fechado do trajeto. O preço final continua sendo apresentado para confirmação do passageiro — nada é cobrado sem ele confirmar.

### Arquivos
- Migration `supabase/migrations/0003_tarifas_bairro.sql` (nova, não aplicada).
- Funções: `supabase/functions/_shared/mob.ts` (`buscarTarifaBairro`, `normalizarBairro`), `supabase/functions/mob-orchestrator/index.ts` (usa a tarifa fixa no `calcular_corrida` e no prompt da Eva).
- Frontend: `src/pages/Central.tsx` (aba "Cadastro de motoristas" e seção "Preços por bairro" em Configurações), `src/lib/mob.ts` (tipo `TarifaBairro`).

### Validação feita
- `npm run build` passa; `deno check` passa em `mob-orchestrator` e `_shared/mob.ts`.
- Teste local da migration 0003 com pglite (12 casos, 12 PASS): aplicável 2x sem erro; tabela começa vazia; consulta por par de bairros (exata, sem diferenciar maiúsculas/espaços e direcional); tarifa desativada não vale; par duplicado rejeitado pelo índice único; preço 0 rejeitado; RLS ligada e policy da central existe.

### Falta para funcionar de ponta a ponta
1. Aplicar a migration 0003 no SQL Editor do projeto Supabase sennx-evolutia (depois da 0002).
2. Deploy do `mob-orchestrator` (alterado) no mesmo projeto.
3. Teste real: cadastrar uma tarifa por bairro na Central, pedir uma corrida naquele trajeto pelo WhatsApp e confirmar que a Eva cobra o preço fixo; cadastrar um motorista na Central e confirmar que ele recebe a oferta no WhatsApp dele.

---

## 8. Fase final do MVP (construída e validada em 2026-12-10)

Fecha os gaps listados na especificação: botões de andamento do motorista,
quantidade de passageiros, agendamento com lembretes, checagem de
disponibilidade antes de confirmar, trava de concorrência, financeiro
completo, controles do admin (pausar Eva, assumir conversa, redistribuir) e
documentação/treinamento (ver `GUIA-USO.md`).

### Correção de modelo (decisão de 2026-12-10)

A Sennx Mobilidade é um **produto para vender a uma empresa cliente** — não
é frota do Robson. Quem opera a Central, cadastra motoristas, define preços
e usa os controles é a **empresa cliente**, dentro do acesso dela. O
"Robson" escrito na especificação (`ESPECIFICACAO-CONTRATACAO.md`) é o
papel do cliente (dono da frota / operador). A Sennx Mobilidade só faz a
manutenção do app; a Sennx Evolutia é a responsável financeira e bloqueia o
cliente quando ele não paga (ver abaixo). O guia de uso (`GUIA-USO.md`) é
escrito para a empresa cliente e não menciona o Robson como operador.

### O que foi fechado nesta fase

- **Migration `supabase/migrations/0004_fase_final.sql` — escrita, NÃO
  aplicada** (aplicar no SQL Editor depois da 0003; é reaplicável).
  - `mob_corridas`: 7 colunas novas — `qtd_passageiros` (default 1),
    `agendada_para`, `cheguei_at`, `a_caminho_at`, `em_andamento_at`,
    `lembrete_60_enviado`, `lembrete_15_enviado`; status novos **'agendada'**
    e **'cheguei'** no check (lista completa: solicitada,
    aguardando_confirmacao, despachada, aceita, a_caminho, cheguei,
    em_andamento, concluida, cancelada, sem_motorista, agendada).
  - Nova tabela `mob_despesas_veiculo` (combustivel, manutencao, outros;
    valor > 0; RLS + grants no padrão das migrations anteriores).
  - `mob_conversas.atendimento_humano` (pausa da Eva por conversa).
  - `mob_config`: seeds `eva_pausada=false`, `operacao_status={"status":
    "ativa"}`, e fusão de `taxa_espera=0` e `taxa_noturna_pct=0` na tarifa
    existente (sem apagar as chaves atuais).
  - 5 RPCs: `mob_verificar_disponibilidade` (nova),
    `mob_despachar_corrida` (reescrita — rodízio), `mob_responder_despacho`
    (reescrita — aceitar expira ofertas do motorista em outras corridas),
    `mob_atualizar_status_corrida` (nova — a_caminho/cheguei/iniciada/
    finalizada, 'cheguei' é status real e avisa o passageiro),
    `mob_redistribuir_corrida` (nova — para motorista específico ou próximo
    livre; recusa concluída/cancelada e operação bloqueada).
- **Eva (`mob-orchestrator`, `mob-webhook`, `mob-cron-dispatch`,
  `_shared/mob.ts`):** coleta `qtd_passageiros`; agendamento
  (data/hora, status 'agendada', sem despacho na hora); **verifica
  disponibilidade real antes de confirmar** (RPC
  `mob_verificar_disponibilidade`, imediata ou no horário agendado — sem
  motorista livre, não cria a corrida); taxa noturna (`taxa_noturna_pct`,
  22:00–05:59 no fuso da central, aplicada no preço e avisada ao passageiro);
  `mob-webhook` pausa a Eva (global `eva_pausada` ou `atendimento_humano`
  por conversa) e aplica o bloqueio da operação (não atende novas corridas,
  exceto passageiro com corrida em andamento); `mob-cron-dispatch` expira
  despachos, despacha agendadas perto do horário, envia lembretes ~60 e
  ~15 min antes e retenta corridas 'sem_motorista' recentes.
- **Central (`src/pages/Central.tsx`, 3379 linhas, e `src/lib/mob.ts`):**
  Dashboard alinhado ao **mockup aprovado** (cards Corridas hoje / Receita
  hoje / Motoristas online, Corridas Recentes, tabela de Motoristas, Preços
  por bairro, Mapa ao vivo); aba **Financeiro** (receita hoje/7 dias/mês,
  receita por motorista, receita por corrida, despesas de veículos, lucro
  líquido = receita − despesas − valores aos motoristas); aba **Controles**
  (pausar/retomar Eva, conversas do WhatsApp, assumir atendimento,
  bloquear motorista); aba **Agendamentos** (lista + alertas de conflito de
  horários); **Configurações com status da operação** (ativa/bloqueada) e
  preços por bairro; status 'cheguei' tratado (rótulo "Chegou ao local").
- **Motorista (`src/pages/Motorista.tsx` + `mob-driver-action`):** botões
  **A caminho / Cheguei ao local / Viagem iniciada / Viagem finalizada**
  (só aparecem quando a transição é válida), via RPC
  `mob_atualizar_status_corrida`; aceitar/recusar via
  `mob_responder_despacho`; concluir via `mob_concluir_corrida`.

### Regra do rodízio (despacho)

O despacho **não** vai sempre para o motorista mais próximo. Ordem de
escolha em `mob_despachar_corrida`:

1. Menos corridas do motorista nos últimos 30 dias (aceita / a_caminho /
   cheguei / em_andamento / concluida);
2. Há mais tempo desde a última corrida aceita (quem nunca recebeu vem
   primeiro — NULLS FIRST);
3. Só como desempate: distância por GPS (haversine, GPS recente < 10 min)
   e depois bairro_base.

Trava de concorrência mantida: motorista com corrida ativa (aceita /
a_caminho / **cheguei** / em_andamento) não recebe outra; duas corridas
simultâneas vão para dois motoristas diferentes. Motorista com corrida
'agendada' conflitante (±60 min) também é excluído.

### Modelo de bloqueio (inadimplência)

- A decisão e a contagem (7 dias de carência após o vencimento) são da
  **Sennx Evolutia** (financeiro). O app Mobilidade só executa/reflete.
- Reflexo: `mob_config` chave **`operacao_status`** (`{"status":"ativa"}`
  ou `{"status":"bloqueada"}`, seed 'ativa' na 0004). Com 'bloqueada':
  `mob_despachar_corrida` e `mob_redistribuir_corrida` recusam com
  `operacao_bloqueada`; o `mob-webhook` não invoca o orchestrator para
  novas corridas (resposta curta ao passageiro), exceto quem já tem corrida
  em andamento; o `mob-orchestrator` recusa criar nova corrida.
- **Ajuste hoje é manual** em Configurações no Painel da Central (campo
  "Status da operação"). A **sincronização automática** entre a base da
  Sennx Evolutia (artefato) e o Supabase da Mobilidade é um **próximo
  passo e não existe**.

### Mockup aprovado do Dashboard

`~/workspace/imagine_media/media-generation-painel-cliente-sennx-mobilidad-0-3024364a-4867-413c-86fe-8d811586cee4.webp` — "Painel da Central •
Visão do Cliente": cabeçalho teal Sennx Mobilidade com abas Corridas /
Motoristas / Preços por bairro / Configurações; 3 cards (Corridas hoje,
Receita hoje, Motoristas Online); Corridas Recentes; tabela Motoristas;
Preços por bairro; Mapa ao vivo. O Dashboard implementado segue esse
layout; as demais abas (Corridas ao vivo, Cadastro de motoristas,
Histórico, Aprovação, Agendamentos, Financeiro, Controles, Resumo do dia)
estendem o painel além do mockup.

### Validação feita (2026-12-10)

- `npm run build` passa (tsc + vite).
- `deno check` passa nas 9 funções: `mob-orchestrator`, `mob-webhook`,
  `mob-cron-dispatch`, `mob-driver-action`, `mob-dispatch`, `mob-route`,
  `mob-sender`, `mob-tracking` e `_shared/mob.ts`.
- Teste local com pglite (`/tmp/pglite-test-0004/test-0004.mjs`): banco
  limpo, 0001→0002→0003→0004 em sequência (0004 aplicada 2x sem erro) —
  **68 testes, 68 passaram, 0 falharam**. Cobertura: 7 colunas novas,
  despesas (valor 0 e categoria inválida rejeitados), seeds
  (`eva_pausada=false`, `operacao_status=ativa`, tarifa preserva chaves
  antigas + novas), 2 corridas simultâneas para 2 motoristas diferentes
  (ocupado não recebe a segunda; oferta pendente não ocupa), disponibilidade
  (3 → 0 com os 3 ocupados; sem motorista livre → `sem_motorista`),
  agendamento (±60 min bloqueia, fora disso não), transições
  a_caminho → cheguei (status 'cheguei' gravado, `cheguei_at` preenchido,
  aviso ao passageiro) → iniciada → finalizada (conclui e cria pagamento),
  erros (motorista diferente, status inválido, ação inválida, corrida
  inexistente), redistribuição (direta, redespacho, recusas),
  **rodízio** (menos corridas vence o mais próximo; empate desempata pelo
  GPS; há mais tempo sem receber vence; ocupado não recebe), bloqueio
  (despacho e redistribuição recusados com `operacao_bloqueada`, corrida
  mantém status, reativação volta a funcionar).
- Consistência entre frentes (leitura de código): todos os RPCs chamados
  pelo frontend e pelas funções existem nas migrations com as mesmas
  assinaturas (`mob_despachar_corrida`, `mob_responder_despacho`,
  `mob_verificar_disponibilidade`, `mob_atualizar_status_corrida`,
  `mob_redistribuir_corrida`, `mob_concluir_corrida`,
  `mob_cancelar_corrida`); 'cheguei' tratado em Central, Motorista e Eva
  (orchestrator + webhook); `operacao_status` lida por webhook,
  orchestrator e Central. **1 divergência encontrada e corrigida:**
  `Motorista.tsx` tinha rótulo/badge locais de 'cheguei' com comentário
  desatualizado dizendo que `lib/mob.ts` não conhecia o status — o
  `lib/mob.ts` já o conhece com os mesmos valores; os mapas locais foram
  removidos e a página passou a usar `statusLabel`/`statusBadge` de
  `lib/mob.ts` (build revalidado após a correção).

### Falta para a fase final funcionar de ponta a ponta

1. Aplicar as migrations **0002, 0003 e 0004** no SQL Editor do projeto
   Supabase sennx-evolutia (nessa ordem; a 0001 já foi aplicada).
2. Deploy das edge functions no mesmo projeto (via GitHub Actions ou
   Supabase CLI) — novas/alteradas: `mob-orchestrator`, `mob-webhook`,
   `mob-cron-dispatch`, `mob-driver-action`, `mob-dispatch`, `mob-route`,
   `mob-sender`, `mob-tracking` — e configurar os segredos
   (`GEMINI_API_KEY`, `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
   `MOB_APP_URL`). Depende do token Supabase que o Robson ainda vai
   fornecer.
3. Conectar o WhatsApp real (instância `sennx-mobilidade` na Evolution,
   número a indicar) e escanear o QR.
4. Preencher a "URL do app" em Configurações no Painel da Central.
5. Teste real de ponta a ponta com motoristas de verdade: pedir corrida no
   WhatsApp, aceitar no link do motorista, botões a caminho/cheguei/
   iniciada/finalizada, agendamento com lembretes, rodízio com 2+ corridas
   simultâneas, pausar Eva e assumir conversa, bloqueio da operação.
6. Vídeo explicativo de como o app funciona (pedido do Robson).

### Pendências que continuam (não desta fase)

- Integração **oficial** WhatsApp Business (hoje é Evolution QR, não
  oficial) — exige verificação do negócio no Meta e número WhatsApp
  Business.
- Sincronização automática do `operacao_status` entre Sennx Evolutia e
  Mobilidade (hoje é manual no painel).
- Voz estilo Ana Talks (a Eva ligar para motorista/passageiro): pedido a
  confirmar, não construído neste MVP.
- Decisões do cliente (não fixar no sistema): preços finais, número de
  WhatsApp, bairros da cobertura, primeiros motoristas, pagamento (direto
  ao motorista ou via central), taxa da central, documentos do cadastro,
  horário de funcionamento.

