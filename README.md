# Sennx Mobilidade — Central de Corridas (Marataízes/ES)

App próprio de corridas, no estilo da Maria: o passageiro chama no WhatsApp,
a IA coleta origem e destino, calcula preço e despacha ao motorista mais
próximo, que aceita por link. A atendente é a **Eva**, a mesma agente do
Sennx Evolutia (tom consultivo e cordial) — neste projeto ela só atende
corridas e não vende o sistema Sennx. Projeto da empresa **Sennx Evolutia**.

- Plano: `PLANO.md` (fase final: §8)
- Guia de uso da empresa cliente: `GUIA-USO.md`
- Contrato técnico: `CONTRACT.md`
- Banco: Supabase **Sennx Evolutia** (`urzzftfxqboglltupeuf`) — tabelas `mob_*`
  (migrations em `supabase/migrations/0001_mobilidade.sql` — aplicada —,
  `supabase/migrations/0002_gps_ao_vivo.sql` — escrita, **não aplicada** —,
  `supabase/migrations/0003_tarifas_bairro.sql` — escrita, **não aplicada** — e
  `supabase/migrations/0004_fase_final.sql` — escrita, **não aplicada**).
  Não foi criado terceiro projeto Supabase.

**Correção de modelo:** a Sennx Mobilidade é um **produto para vender a uma
empresa cliente** — não é frota do Robson. Quem opera a Central, cadastra
motoristas, define preços e usa os controles é a **empresa cliente**,
dentro do acesso dela. O "Robson" escrito na especificação
(`ESPECIFICACAO-CONTRATACAO.md`) é o papel do cliente (dono da frota /
operador). A Sennx Mobilidade só faz a manutenção do app; a Sennx Evolutia
é a responsável financeira e bloqueia o cliente quando ele não paga (o app
só executa/reflete o bloqueio via `mob_config` `operacao_status`; a
sincronização automática entre as bases é um próximo passo, não existe).

## Estrutura

- `src/` — app web (Vite + React + TS + Tailwind): Painel da Central (`/`),
  página do motorista (`/motorista?token=...`), cadastro (`/motorista/cadastro`).
  Na Central: Dashboard alinhado ao mockup aprovado, abas Corridas ao vivo,
  Motoristas online, Cadastro de motoristas, Histórico, Aprovação,
  Agendamentos, Financeiro, Controles e Configurações (com status da
  operação); em Configurações, seção "Preços por bairro".
- `supabase/functions/` — edge functions Deno: `mob-webhook`, `mob-orchestrator`,
  `mob-route`, `mob-dispatch`, `mob-sender`, `mob-driver-action`, `mob-cron-dispatch`,
  `mob-tracking` (nova, pública — acompanhamento do passageiro).
- `supabase/migrations/0001_mobilidade.sql` — tabelas, RLS e RPCs.
- `supabase/migrations/0002_gps_ao_vivo.sql` — GPS ao vivo: haversine,
  despacho por distância real, link de acompanhamento, Realtime.
- `supabase/migrations/0003_tarifas_bairro.sql` — preços fixos por bairro:
  tabela `mob_tarifas_bairro`, usada pelo `mob-orchestrator` (preço fixo vale
  quando origem e destino caem numa tarifa ativa).
- `supabase/migrations/0004_fase_final.sql` — fase final: 7 colunas novas em
  `mob_corridas` (passageiros/agendamento), status 'agendada' e 'cheguei',
  `mob_despesas_veiculo`, `atendimento_humano`, seeds `eva_pausada` /
  `operacao_status` / `taxa_espera` / `taxa_noturna_pct`, 5 RPCs
  (disponibilidade, despacho com rodízio, responder despacho, atualizar
  status, redistribuir). Detalhes e validação em `PLANO.md` §8.
- GPS ao vivo (frontend): `src/components/MapaCorrida.tsx` (Leaflet +
  OpenStreetMap), `src/pages/Acompanhar.tsx` (`/acompanhar?id=...`),
  `src/hooks/usePosicaoMotorista.ts`, `src/lib/gps.ts`.

## Rodar local

```bash
npm install
npm run dev
```

## Deploy (Vercel)

Projeto `sennx-mobilidade`. Env vars no Vercel: `VITE_SUPABASE_URL`,
`VITE_SUPABASE_PUBLISHABLE_KEY` (ver `.env.example`).

## Antes de operar (pendências)

1. **Aplicar a migration 0002** `supabase/migrations/0002_gps_ao_vivo.sql` no
   SQL Editor do projeto Supabase `sennx-evolutia` (a 0001 já foi aplicada).
2. **Aplicar a migration 0003** `supabase/migrations/0003_tarifas_bairro.sql`
   no mesmo SQL Editor (depois da 0002).
3. **Aplicar a migration 0004** `supabase/migrations/0004_fase_final.sql`
   no mesmo SQL Editor (depois da 0003; é reaplicável).
4. **Deploy das edge functions** no mesmo projeto (via GitHub Actions ou
   Supabase CLI), incluindo as novas/alteradas da fase final:
   `mob-orchestrator`, `mob-webhook`, `mob-cron-dispatch`,
   `mob-driver-action`, `mob-dispatch`, `mob-route`, `mob-sender`,
   `mob-tracking`. Configurar os segredos no dashboard
   (Edge Functions → Secrets): `GEMINI_API_KEY`, `EVOLUTION_API_URL`,
   `EVOLUTION_API_KEY`, `MOB_APP_URL` (URL do app no Vercel). `SUPABASE_URL` e
   `SUPABASE_SERVICE_ROLE_KEY` já existem como segredos padrão do projeto.
   Depende do token Supabase que o Robson ainda vai fornecer.
5. **WhatsApp:** criar instância `sennx-mobilidade` na Evolution (mesmo
   servidor da Maria) com o número que o Robson indicar e escanear o QR.
   Sem isso, a IA não recebe nem envia mensagens.
6. **URL do app:** preencher o campo "URL do app" em Configurações no Painel
   da Central (grava `mob_config.app_url`) para o link de acompanhamento
   (`/acompanhar?id=...`) sair na mensagem de aceite do WhatsApp.
7. **Teste real de ponta a ponta** com motoristas de verdade (WhatsApp,
   botões do motorista, agendamento, rodízio, pausa da Eva, bloqueio).
8. **Vídeo explicativo** de como o app funciona (pedido do Robson).
9. **Decisões do cliente (não fixar):** preços finais e número de WhatsApp —
   o cliente (empresa) cadastra dentro do próprio acesso dele. Bairros da
   cobertura, primeiros motoristas, pagamento (direto ao motorista ou via
   central) e taxa da central seguem pendentes.

## Fase final do MVP (validada 2026-12-10, detalhes em `PLANO.md` §8)

- **Rodízio:** o despacho escolhe o motorista com menos corridas nos últimos
  30 dias, depois quem está há mais tempo sem receber; a distância por GPS
  só desempata. Motorista com corrida ativa (aceita / a caminho / cheguei /
  em andamento) não recebe outra.
- **Bloqueio por inadimplência:** decisão da Sennx Evolutia (7 dias de
  carência); o app só reflete, via `mob_config` `operacao_status`
  (ativa/bloqueada, ajuste manual em Configurações). Bloqueada, a Eva não
  atende novas corridas e despacho/redistribuição são recusados; corridas em
  andamento continuam. Sincronização automática é próximo passo.
- **Eva:** passageiros, agendamento (com lembretes 60/15 min via
  `mob-cron-dispatch`), disponibilidade real antes de confirmar, taxa noturna
  (22h–6h), pausa da Eva e assunção humana por conversa.
- **Motorista:** botões A caminho / Cheguei ao local / Viagem iniciada /
  Viagem finalizada; status 'cheguei' é real (grava `cheguei_at` e avisa o
  passageiro).
- **Central:** Dashboard alinhado ao mockup aprovado, Financeiro (receita,
  despesas, valores aos motoristas, lucro líquido), Controles (pausar Eva,
  assumir conversa), Agendamentos (com alertas de conflito).
- **Validação:** `npm run build` passa; `deno check` passa nas 9 funções;
  testes pglite 0001→0004 em banco limpo: **68/68 passaram**.
- **Guia de uso da empresa cliente:** `GUIA-USO.md`.

## Cadastro de motoristas e preços por bairro

- Na Central, aba "Cadastro de motoristas": a empresa cadastra os
  motoristas (nome, WhatsApp, carro, placa, bairro base) — já entram
  aprovados — e ativa/desativa na lista. O despacho envia a oferta da
  corrida para o WhatsApp cadastrado do motorista (origem, destino, valor
  e link para aceitar/recusar) via `mob-dispatch` + `mob-sender`.
- Em Configurações, seção "Preços por bairro": a empresa cadastra o preço
  fixo por par de bairros (adicionar, editar, ativar/desativar, excluir).
  Quando origem e destino caem numa tarifa ativa, a Eva cobra o preço
  fixo; senão, vale o cálculo por km/min. A tabela começa vazia — nenhum
  valor padrão é fixado. Detalhes e validação em `PLANO.md` §7.

## GPS ao vivo

- Motorista online compartilha a posição a cada ~12 s na página
  `/motorista?token=...` (ação `localizacao` em `mob-driver-action`,
  autenticada pelo token; sem permissão de GPS a página continua funcionando
  e o despacho volta a usar bairro).
- Despacho usa a distância real (haversine) quando o motorista tem GPS
  recente (menos de 10 min); sem GPS, usa bairro como antes.
- Passageiro acompanha em `/acompanhar?id=<uuid da corrida>` (função pública
  `mob-tracking`, só dados seguros, sem telefone) e a Central vê o mapa ao
  vivo no cartão da corrida e na aba Motoristas (Realtime + polling).
- Mapa: Leaflet + OpenStreetMap (gratuito); rota via OSRM (`mob-route` com
  `geometria:true`). Detalhes e validação em `PLANO.md` §6.

## O que NÃO fazer

- Não conectar WhatsApp real, não escanear QR e não gastar saldo sem o
  Robson indicar. Não commitar `.env`. Não mexer na Maria, no CRM da FS,
  no Sennx CRM nem no CRM Solar.
