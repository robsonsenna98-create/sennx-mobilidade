# Sennx Mobilidade — Guia de Uso

Guia para a **empresa cliente** que contratou a Sennx Mobilidade: como usar o
painel da Central, como a Eva atende os passageiros no WhatsApp e como os
motoristas usam o app. Linguagem simples, sem termos técnicos.

> **Quem opera o sistema é a empresa cliente.** A Sennx Mobilidade cuida da
> manutenção do aplicativo; a Sennx Evolutia é a responsável financeira do
> contrato. Este guia é para quem opera a central no dia a dia.

---

## 1. O que é a Sennx Mobilidade

É uma central de corridas própria: o passageiro chama no WhatsApp, a
atendente virtual **Eva** conversa, calcula o preço, confirma a corrida e
despacha ao motorista. A empresa acompanha tudo num painel na internet
(Painel da Central) e os motoristas recebem as corridas no WhatsApp deles.

Não é o Uber e não se integra ao Uber: é um sistema independente, da empresa.

---

## 2. Painel da Central — visão geral

O painel é o site de administração da empresa. Ao entrar, você vê as abas:

| Aba | Para que serve |
|---|---|
| **Dashboard** | Resumo do dia: corridas, receita, motoristas online, corridas recentes, preços por bairro e mapa ao vivo |
| **Corridas ao vivo** | Todas as corridas em andamento, com status e mapa |
| **Motoristas online** | Quem está online agora e onde está cada um |
| **Cadastro de motoristas** | Cadastrar, listar, ativar e desativar motoristas |
| **Histórico** | Corridas passadas, com busca |
| **Aprovação de motoristas** | Motoristas que se cadastraram sozinhos e aguardam aprovação |
| **Agendamentos** | Corridas marcadas para outro dia/hora, com alertas de conflito |
| **Financeiro** | Receita, despesas, valores a pagar aos motoristas e lucro |
| **Controles** | Pausar/retomar a Eva, conversas do WhatsApp e assumir atendimento |
| **Configurações** | Preços, bairros, URL do app, status da operação |
| **Resumo do dia** | Fechamento rápido do dia |

### 2.1 Dashboard

O Dashboard mostra, de uma só vez:

- **Corridas hoje** — quantas corridas foram feitas hoje.
- **Receita hoje** — quanto as corridas de hoje somaram.
- **Motoristas online** — quantos motoristas estão online e de quantos
  cadastrados.
- **Corridas recentes** — as últimas corridas, com passageiro, origem,
  destino, valor e status (Solicitada, Aceita, Concluída…).
- **Motoristas** — tabela com nome, WhatsApp, veículo/placa e status
  (Online/Offline).
- **Preços por bairro** — as tarifas fixas cadastradas (origem → destino →
  preço fixo).
- **Mapa ao vivo** — onde estão os motoristas online e a rota da corrida em
  andamento.

### 2.2 Corridas — acompanhar, cancelar e redistribuir

Em **Corridas ao vivo** e no **Histórico** você vê cada corrida com origem,
destino, valor, passageiro, motorista e status. Os status seguem esta ordem:

```
Solicitada → Despachada → Aceita → A caminho → Chegou ao local
→ Em andamento → Concluída
```

Outros status possíveis: **Agendada** (marcada para depois), **Sem
motorista** (nenhum motorista livre no momento) e **Cancelada**.

Você pode, numa corrida:

- **Cancelar** — informe o motivo; o passageiro é avisado.
- **Redistribuir** — trocar o motorista: escolha um motorista específico
  (ele recebe a corrida direto) ou deixe o sistema escolher o próximo
  motorista livre. Não dá para redistribuir corrida concluída ou cancelada.
- **Ver no mapa** — nas corridas aceitas/em andamento, mostra a posição ao
  vivo do motorista.

### 2.3 Motoristas — cadastrar, aprovar, bloquear

**Cadastrar pela central** (aba Cadastro de motoristas): preencha nome,
telefone/WhatsApp, modelo e cor do veículo, placa, bairro base e, se quiser,
CPF/CNH. Quem é cadastrado pela central **já entra aprovado** e já pode
receber corridas. Na mesma lista dá para **ativar** (aprovado) ou
**desativar** (bloqueado) um motorista.

**Cadastro feito pelo próprio motorista:** ele se cadastra na página pública
de cadastro e cai em **Aprovação de motoristas**, onde você aprova ou recusa.

**Bloquear motorista:** na lista, desative o motorista. Ele para de receber
corridas imediatamente, mas as corridas que ele já aceitou continuam com ele.

### 2.4 Preços por bairro

Em **Configurações → Preços por bairro** você cadastra o preço fixo de um
trajeto: bairro de origem, bairro de destino e o preço. Quando um passageiro
pedir uma corrida nesse trajeto, a Eva cobra **o preço fixo** em vez de
calcular por km/minuto — e avisa o passageiro que é o preço fechado do
trajeto.

- Um par de bairros só tem uma tarifa: para mudar o valor, edite a tarifa.
- Dá para **ativar/desativar** uma tarifa sem apagar: tarifa desativada não
  vale e o preço volta a ser calculado por km/minuto.
- A tabela começa **vazia**: nenhum preço é fixado pelo sistema. A empresa
  cadastra os pares e os valores.

Os preços por km/minuto, preço base, valor mínimo, taxa de espera e taxa
noturna também são configurados em **Configurações**. Os valores que vêm no
sistema são só uma sugestão inicial: **a empresa define os preços dela**.

### 2.5 Financeiro

A aba **Financeiro** mostra:

- **Receita** — hoje, últimos 7 dias e mês (soma das corridas concluídas).
- **Lucro líquido do mês** — receita do mês − despesas do mês − valores a
  pagar aos motoristas.
- **Receita por motorista (mês)** — quanto cada motorista faturou e quanto
  a empresa tem a pagar a ele.
- **Receita por corrida** — lista das corridas concluídas com valor e
  motorista.
- **Despesas dos veículos** — registre combustível, manutenção e outras
  despesas por motorista (categoria, descrição, valor e data). As despesas
  entram no cálculo do lucro líquido.

> O pagamento da corrida é feito pelo passageiro via Pix. O acerto com o
> motorista (quanto e quando repassar) é combinado pela empresa — o sistema
> registra os valores, não faz o repasse sozinho.

### 2.6 Controles — pausar a Eva e assumir conversas

Em **Controles** você:

- **Pausa/retoma a Eva:** com a Eva pausada, ela não responde novas
  mensagens e o operador assume as conversas. Com ela ativa, ela atende
  sozinha no WhatsApp.
- **Vê as conversas do WhatsApp:** todas as conversas com passageiros,
  com a última mensagem de cada uma.
- **Assume uma conversa:** marque a conversa como "com o operador" — a Eva
  para de responder naquela conversa e você (ou sua equipe) responde. Para
  devolver à Eva, desmarque.
- **Bloqueia/desbloqueia motorista** e **redistribui corridas** por aqui
  também.

### 2.7 Agendamentos

Em **Agendamentos** você vê as corridas marcadas para outro dia/hora, com
data, horário, passageiro, origem, destino e valor. O painel avisa quando há
**conflito de horários** (duas corridas agendadas muito próximas para o
mesmo motorista).

Como funciona por trás: a corrida agendada fica guardada e o sistema só
despacha o motorista perto do horário (cerca de 30 minutos antes). O
passageiro e o motorista recebem **lembretes** cerca de 60 e 15 minutos
antes da corrida.

### 2.8 Configurações — status da operação

Em **Configurações** fica o **status da operação**: **Ativa** ou
**Bloqueada por inadimplência**. Leia o item 5 deste guia antes de mexer
aqui.

Também ficam em Configurações: os preços (base, por km, por minuto, mínimo,
taxa de espera, taxa noturna), os bairros de cobertura, o número de WhatsApp
da central e a URL do app (necessária para o passageiro acompanhar a corrida
no mapa).

---

## 3. Como a Eva atende no WhatsApp

A Eva é a atendente virtual que conversa com o passageiro no WhatsApp da
central, 24h por dia.

### 3.1 Passo a passo do passageiro — corrida para agora

1. O passageiro manda "Oi" no WhatsApp da central.
2. A Eva cumprimenta e pergunta o **endereço de embarque** (ele pode digitar
   o endereço ou enviar a localização pelo WhatsApp).
3. Ela pergunta o **destino**.
4. Ela pergunta **quantas pessoas** vão na corrida.
5. Ela calcula a distância, o tempo estimado e o **preço**, e apresenta o
   valor ao passageiro.
6. O passageiro **confirma** (ou não). Nada é cobrado nem despachado sem a
   confirmação dele.
7. Antes de confirmar, a Eva verifica se há **motorista livre de verdade**.
   Se não houver, ela avisa e oferece agendar para outro horário — ela
   nunca promete um motorista que não existe.
8. Confirmado, o sistema despacha a corrida ao motorista (veja o item 4) e
   a Eva informa ao passageiro: **nome do motorista, carro, placa, tempo de
   chegada e preço fechado**.
9. Quando o motorista chega ao embarque, o passageiro é avisado.
10. No fim, o passageiro paga via Pix e pode acompanhar a corrida no mapa
    pelo link que recebe.

### 3.2 Agendamento — corrida para outro dia/hora

1. O passageiro diz a **data e o horário** desejados (por exemplo, "amanhã
   às 8h").
2. A Eva coleta origem, destino e quantidade de passageiros, calcula o
   preço (já incluindo a taxa noturna, se o horário for entre 22h e 6h) e
   apresenta o valor.
3. Ela verifica se há motorista livre **naquele horário** antes de
   confirmar. Se houver conflito (motorista já comprometido perto daquele
   horário), ela avisa e sugere outro horário.
4. Confirmado, a corrida fica **agendada**. O motorista só é chamado perto
   do horário.
5. Passageiro e motorista recebem lembretes cerca de **60 e 15 minutos
   antes**.

### 3.3 Taxa noturna

Entre **22h e 6h** vale a **taxa noturna**: um acréscimo percentual sobre o
preço, definido pela empresa em Configurações. A Eva já inclui a taxa no
preço apresentado e avisa o passageiro quando o valor inclui a taxa noturna.

### 3.4 O que acontece quando não há motorista

- **Corrida para agora:** a Eva avisa o passageiro que não há motorista
  livre no momento e oferece agendar para outro horário ou tentar mais
  tarde. A corrida fica registrada como **sem motorista** e o sistema tenta
  de novo automaticamente por um tempo.
- **Motorista recusa ou não responde:** a corrida vai automaticamente para
  o próximo motorista livre, sem o passageiro precisar fazer nada.
- **Corrida agendada:** se na hora do despacho não houver motorista livre,
  a corrida fica como sem motorista, o sistema retenta e a central vê o
  caso no painel para agir (redistribuir ou falar com o passageiro).

### 3.5 Quando a Eva não responde

- **Eva pausada** (em Controles): ela não responde e o operador assume.
- **Conversa assumida por um humano**: só aquela conversa fica com o
  operador; as outras continuam com a Eva.
- **Operação bloqueada** (item 5): ela não atende novas corridas — exceto
  passageiros que já têm uma corrida em andamento, que continuam sendo
  atendidos normalmente (por exemplo, para consultar o status).

---

## 4. Como o motorista usa o app

O motorista recebe tudo no **WhatsApp dele** e usa a página do motorista
(link que chega na mensagem) para agir.

### 4.1 Ficar online/offline

Na página do motorista há o botão para ficar **online** (recebe corridas)
ou **offline** (não recebe). Só motoristas **aprovados e online** recebem
ofertas. Para receber corridas, o celular precisa permitir a localização:
a página envia a posição de tempos em tempos para o sistema saber onde ele
está. Sem permissão de GPS, a página continua funcionando e o despacho usa
o bairro base cadastrado.

### 4.2 Receber e aceitar uma corrida

Quando chega uma corrida, o motorista recebe no WhatsApp: nome e telefone
do passageiro, embarque, destino, valor combinado, horário e o link para
aceitar ou recusar. Na página do motorista ele toca em:

- **Aceitar** — a corrida é dele; o passageiro é avisado com nome, carro,
  placa e tempo de chegada. Se ele tinha outras ofertas pendentes, elas
  expiram automaticamente (ele ficou ocupado).
- **Recusar** — a corrida vai para o próximo motorista livre.

> **Um motorista com corrida em andamento não recebe outra corrida.** O
> sistema só despacha para motoristas livres. Se duas corridas chegarem ao
> mesmo tempo, elas vão para dois motoristas diferentes.

### 4.3 Botões durante a corrida

Depois de aceitar, o motorista atualiza o andamento tocando nos botões, na
ordem:

| Botão | Quando usar | O que acontece |
|---|---|---|
| **A caminho** | Saiu para buscar o passageiro | Status vira "a caminho"; a central e o passageiro acompanham |
| **Cheguei ao local** | Chegou no embarque | Status vira "chegou ao local"; o passageiro é avisado que o motorista chegou |
| **Viagem iniciada** | Passageiro embarcou e a viagem começou | Status vira "em andamento" |
| **Viagem finalizada** | Chegou ao destino | A corrida é concluída, o valor é registrado e entra no financeiro |

Os botões só aparecem quando fazem sentido (por exemplo, "Cheguei ao
local" só aparece depois de "A caminho"). Se o motorista tentar pular uma
etapa, o sistema recusa e explica.

### 4.4 Rodízio — como as corridas são distribuídas

As corridas **não** vão sempre para o motorista mais próximo. A
distribuição é por **rodízio** (revezamento justo), nesta ordem:

1. **Quem tem menos corridas nos últimos 30 dias recebe primeiro.**
2. Em empate, **quem está há mais tempo sem receber uma corrida** recebe
   primeiro (quem nunca recebeu vem antes de todos).
3. Só como **desempate**, vale a distância: o motorista com GPS recente
   mais perto do embarque; sem GPS, vale o bairro base.

Na prática: o trabalho é dividido de forma equilibrada entre os
motoristas, e a distância só decide quando o rodízio empata.

---

## 5. Bloqueio por inadimplência — como funciona

O contrato da empresa cliente é com a **Sennx Evolutia**, que é a
responsável financeira. Se a empresa cliente não pagar, a Sennx Evolutia
**bloqueia o acesso dela** à Sennx Mobilidade, com **7 dias de carência**
após o vencimento (a contagem e a decisão do bloqueio são feitas na
Sennx Evolutia).

O aplicativo da Mobilidade **só executa e reflete** esse bloqueio, pelo
**status da operação** em Configurações:

- **Operação ativa** — tudo funciona normalmente.
- **Operação bloqueada** — a Eva para de atender **novas** corridas (avisa o
  passageiro que a central está temporariamente indisponível) e nenhum
  despacho ou redistribuição acontece. Passageiros que já têm uma corrida
  em andamento continuam sendo atendidos até o fim da corrida.

**Como o bloqueio chega ao aplicativo hoje:** a Sennx Evolutia decide o
bloqueio e o status é ajustado **manualmente** em Configurações no Painel
da Central (campo "Status da operação"). A **sincronização automática**
entre a base da Sennx Evolutia e o aplicativo da Mobilidade é um próximo
passo e **ainda não existe**: hoje, alguém precisa refletir a decisão no
painel.

---

## 6. O que a empresa cliente precisa fornecer quando comprar

Quando uma empresa contrata a Sennx Mobilidade, ela mesma cadastra tudo
dentro do acesso dela. Nada de frota real vem pronto no sistema:

1. **Motoristas** — cadastrar cada motorista (nome, WhatsApp, veículo,
   placa, bairro base) na aba Cadastro de motoristas, ou aprovar os
   cadastros feitos pelos próprios motoristas.
2. **Número de WhatsApp da operação** — o número que vai atender os
   passageiros (a Eva) e enviar as ofertas aos motoristas. É conectado por
   QR code na Evolution (mesmo servidor usado pela central).
3. **Tabela de preços** — preço base, valor por km, valor por minuto,
   valor mínimo, taxa de espera, taxa noturna e as tarifas fixas por bairro
   (origem → destino → preço). A tabela começa vazia: nenhum valor é fixado
   pelo sistema.
4. **Bairros de cobertura** — em quais bairros/regiões a central atende.
5. **URL do app** — em Configurações, para o passageiro receber o link de
   acompanhamento da corrida no mapa.

Também é decisão da empresa: pagamento (passageiro paga direto ao
motorista ou via central), taxa da central por corrida (se houver),
documentos exigidos no cadastro do motorista e horário de funcionamento.

---

## 7. Limites honestos

- **WhatsApp por QR, não oficial (ainda):** a Eva atende por QR code
  (Evolution API), não pela API oficial do WhatsApp Business. Há risco de
  bloqueio do número, como em qualquer conexão por QR. A integração oficial
  exige verificação do negócio no Meta e número WhatsApp Business — é um
  próximo passo.
- **Sem sincronização automática do bloqueio:** o status da operação é
  ajustado manualmente no painel (item 5).
- **Rota e preço por estimativa:** o cálculo de distância/tempo usa
  serviços gratuitos (OSRM/OpenStreetMap). Funciona para o dia a dia, com
  precisão menor que Google Maps e sem trânsito em tempo real.
- **Sem motoristas, não há corrida:** o sistema só funciona com motoristas
  cadastrados, aprovados e online.
- **Transporte de passageiros por aplicativo tem regras municipais:** vale
  verificar com a prefeitura se é preciso cadastro ou autorização antes de
  operar.

---

*Sennx Mobilidade — central de corridas própria. Documento da fase final do
MVP, 2026-12-10.*
