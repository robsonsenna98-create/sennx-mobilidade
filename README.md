# Sennx Mobilidade — Central de Corridas (Marataízes/ES)

App próprio de corridas, no estilo da Maria: o passageiro chama no WhatsApp,
a IA coleta origem e destino, calcula preço e despacha ao motorista mais
próximo, que aceita por link. A atendente é a **Eva**, a mesma agente do
Sennx Evolutia (tom consultivo e cordial) — neste projeto ela só atende
corridas e não vende o sistema Sennx. Projeto da empresa **Sennx Evolutia**.

- Plano: `PLANO.md`
- Contrato técnico: `CONTRACT.md`
- Banco: Supabase **Sennx Evolutia** (`urzzftfxqboglltupeuf`) — tabelas `mob_*`
  (migrations em `supabase/migrations/0001_mobilidade.sql` — aplicada —,
  `supabase/migrations/0002_gps_ao_vivo.sql` — escrita, **não aplicada** — e
  `supabase/migrations/0003_tarifas_bairro.sql` — escrita, **não aplicada**).
  Não foi criado terceiro projeto Supabase.

## Estrutura

- `src/` — app web (Vite + React + TS + Tailwind): Painel da Central (`/`),
  página do motorista (`/motorista?token=...`), cadastro (`/motorista/cadastro`).
  Na Central: aba "Cadastro de motoristas" (cadastrar/listar/ativar/desativar)
  e, em Configurações, seção "Preços por bairro".
- `supabase/functions/` — edge functions Deno: `mob-webhook`, `mob-orchestrator`,
  `mob-route`, `mob-dispatch`, `mob-sender`, `mob-driver-action`, `mob-cron-dispatch`,
  `mob-tracking` (nova, pública — acompanhamento do passageiro).
- `supabase/migrations/0001_mobilidade.sql` — tabelas, RLS e RPCs.
- `supabase/migrations/0002_gps_ao_vivo.sql` — GPS ao vivo: haversine,
  despacho por distância real, link de acompanhamento, Realtime.
- `supabase/migrations/0003_tarifas_bairro.sql` — preços fixos por bairro:
  tabela `mob_tarifas_bairro`, usada pelo `mob-orchestrator` (preço fixo vale
  quando origem e destino caem numa tarifa ativa).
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
3. **Deploy das edge functions** no mesmo projeto (via GitHub Actions ou
   Supabase CLI), incluindo as novas/alteradas do GPS: `mob-tracking`,
   `mob-driver-action`, `mob-route` — e o `mob-orchestrator` (alterado para
   o preço fixo por bairro). Configurar os segredos no dashboard
   (Edge Functions → Secrets): `GEMINI_API_KEY`, `EVOLUTION_API_URL`,
   `EVOLUTION_API_KEY`, `MOB_APP_URL` (URL do app no Vercel). `SUPABASE_URL` e
   `SUPABASE_SERVICE_ROLE_KEY` já existem como segredos padrão do projeto.
3. **WhatsApp:** criar instância `sennx-mobilidade` na Evolution (mesmo
   servidor da Maria) com o número que o Robson indicar e escanear o QR.
   Sem isso, a IA não recebe nem envia mensagens.
4. **URL do app:** preencher o campo "URL do app" em Configurações no Painel
   da Central (grava `mob_config.app_url`) para o link de acompanhamento
   (`/acompanhar?id=...`) sair na mensagem de aceite do WhatsApp.
5. **Decisões do Robson:** preços finais e número de WhatsApp **não fixar** —
   o cliente (empresa) cadastra dentro do próprio acesso dele. Bairros da
   cobertura, primeiros motoristas, pagamento (direto ao motorista ou via
   central) e taxa da central seguem pendentes.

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
