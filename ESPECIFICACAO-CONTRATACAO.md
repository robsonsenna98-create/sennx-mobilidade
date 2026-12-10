# PROJETO DE AUTOMAÇÃO COMPLETA — SENNX MOBILIDADE

> **NOTA DE CORREÇÃO (2026-12-10) — leia antes do restante do documento.**
> Este documento é a especificação **enviada pelo cliente** e descreve a
> **operação do cliente** (empresa de transporte com frota de 3 veículos).
> O "Robson" escrito no texto é o **papel do cliente** (dono da frota /
> operador) — na prática, quem opera a Central, cadastra os motoristas,
> define os preços e usa os controles é a **empresa cliente**, dentro do
> acesso dela. A Sennx Mobilidade é um **produto para vender** a essa
> empresa, não uma frota do Robson: a Sennx Mobilidade só faz a manutenção
> do app, e a Sennx Evolutia é a responsável financeira (bloqueio por
> inadimplência). Nada abaixo foi reescrito — a nota apenas corrige a quem
> cada papel se refere.


Especificação enviada pelo Robson em 2026-12-10 02:16. Este é o documento de referência do que ele quer vender: o cliente é uma empresa de transporte com frota de 3 veículos (Uber + particular) que contrata a Sennx Mobilidade para operar com a Eva. Correção do Robson em 2026-12-10 02:19: o projeto NÃO é para a frota dele — é para VENDER a um cliente. O "Robson" escrito na especificação é o papel do cliente (dono da frota / operador); na prática, quem opera é a EMPRESA CLIENTE dentro do acesso dela, e o Robson (Sennx Evolutia) vende o sistema e gerencia os clientes pela seção Filial Sennx Mobilidade.

## 1. Objetivo

Robson tem uma frota de 3 veículos (transporte de passageiros pelo Uber e atendimento particular) e quer terceirizar toda a operação de atendimento, organização e distribuição de corridas para a Sennx Mobilidade, operada pela IA Eva. Ele é o proprietário da operação e acompanha tudo por um painel administrativo, sem atender manualmente.

## 2. Eva — atendente virtual (WhatsApp Business)

- Responder automaticamente todas as mensagens; atender 24h.
- Identificar o que o cliente precisa.
- Perguntar endereço de embarque; solicitar a localização pelo WhatsApp.
- Perguntar endereço de destino.
- Identificar a quantidade de passageiros.
- Perguntar data e horário da viagem.
- Consultar distância e tempo estimado; calcular o preço conforme a tabela configurada.
- Apresentar o valor; confirmar se o cliente deseja contratar.
- Registrar todos os dados no sistema.
- Procurar motorista disponível; encaminhar a corrida ao motorista.
- Informar ao cliente quando a corrida for confirmada; acompanhar o andamento.
- Avisar o cliente sobre a chegada do motorista.
- Linguagem natural, profissional, educada e comercial.

## 3. Distribuição de corridas (3 veículos)

Cadastro de cada motorista: nome, telefone, veículo, modelo e placa, status de disponibilidade, localização (quando compartilhada), histórico de corridas, valores recebidos.

Regra de distribuição: cliente solicita → Eva coleta dados → sistema calcula valor → cliente confirma → Eva consulta motoristas disponíveis → encaminha ao motorista escolhido → aceita ou recusa → se recusar ou não responder no prazo, procura outro → cliente recebe confirmação → motorista atualiza o andamento.

Solicitações simultâneas: distribuir entre os motoristas disponíveis, sem enviar duas viagens incompatíveis para o mesmo motorista.

## 4. Atendimento aos motoristas (WhatsApp ou app próprio)

Motorista recebe: nome e telefone do cliente, embarque, destino, valor combinado, horário, localização compartilhada.

Botões/comandos do motorista: ACEITAR CORRIDA, RECUSAR CORRIDA, A CAMINHO, CHEGUEI AO LOCAL, VIAGEM INICIADA, VIAGEM FINALIZADA.

Todas as atualizações aparecem automaticamente no painel do Robson. Dados pessoais do cliente só para o motorista responsável.

## 5. Painel administrativo — Robson

Dashboard: total de corridas do dia, em andamento, finalizadas, canceladas, aguardando motorista, faturamento do dia e do mês, clientes atendidos.

Gestão de motoristas: cadastrar, cadastrar veículos, disponibilidade, acompanhar corridas, histórico individual, faturamento por motorista.

Gestão de corridas: todas as solicitações, origem/destino, valor, alterar motorista, cancelar, acompanhar status, histórico.

Gestão financeira: receita por corrida, por motorista, total diário/semanal/mensal, despesas dos veículos, comissão/valor pago aos motoristas, lucro líquido.

## 6. Mapa inteligente

Google Maps ou outro serviço compatível: localização dos veículos, distância embarque–destino, tempo estimado, distância até o cliente, melhor rota, endereços.

## 7. Configuração de preços

Preço mínimo, preço por km, taxa de espera, taxa noturna, preços por região, preços especiais, tabela de viagens agendadas. A Eva consulta essas configurações. Deixar claro que o orçamento depende das regras comerciais cadastradas.

## 8. Agendamentos

Corridas para datas futuras. Eva registra data/horário, confirma dados, verifica disponibilidade futura, reserva o motorista após confirmação, envia lembretes a cliente e motorista, alerta Robson sobre conflitos de horários.

## 9. Automação e controle

Central terceirizada automática, com controle do Robson: pausar a Eva, assumir uma conversa, alterar preços, bloquear motoristas, redistribuir corridas, cancelar solicitações, visualizar todas as conversas, consultar relatórios.

A IA não confirma corrida sem disponibilidade real de motorista. Se houver problema, encaminha o atendimento para o Robson.

## 10. Segurança e responsabilidade

Proteção dos dados dos clientes, acesso administrativo com senha, controle de permissões, histórico de alterações, registro de todas as corridas, backup dos dados, integração oficial com WhatsApp Business, LGPD.

## 11. Modelo de prestação de serviço

Sennx Mobilidade presta: atendimento automatizado, Eva, gerenciamento de solicitações, distribuição, integração com motoristas, painel, relatórios, suporte técnico, manutenção e monitoramento. Robson administra a frota, os motoristas e as decisões comerciais.

## 12. Entrega final

Sistema funcional, integrado e pronto para operar, começando com 3 veículos: (1) sistema web administrativo, (2) Eva integrada ao WhatsApp, (3) integração com os 3 motoristas, (4) distribuição automática, (5) mapas e rotas, (6) controle financeiro, (7) histórico de clientes e viagens, (8) testes de atendimento simultâneo, (9) documentação técnica, (10) treinamento para uso do painel.

## Modelo de operação (Robson, 2026-12-10 02:22)

- App funcional: a empresa cliente entra, coloca todos os dados dela, cria o que é dela e depois cadastra os motoristas.
- RODÍZIO: a Eva despacha as corridas para os motoristas em rodízio (revezamento justo — quem está há mais tempo sem corrida / com menos corridas recebe primeiro; distância por GPS só desempata).
- A Sennx Mobilidade só é responsável pela MANUTENÇÃO do app.
- A responsável financeira é a Sennx Evolutia: quando o cliente não paga, a Sennx Evolutia BLOQUEIA o acesso dele à Sennx Mobilidade (a regra dos 7 dias de carência já existe no artefato; o app Mobilidade executa o bloqueio: Eva para de atender e o despacho para).
- Até haver sincronização automática entre a base do artefato Sennx e o Supabase da Mobilidade, o bloqueio é aplicado no Sennx Evolutia e refletido no status da empresa no app — sincronização automática é próximo passo, não existe ainda.

## Observações de implementação (Bossa)

- O que já existe no MVP: Eva no WhatsApp (Evolution QR), coleta origem/destino, preço por km/min ou tarifa fixa por bairro, confirmação, despacho com aceite/recusa e próximo motorista, GPS ao vivo, painel da Central, cadastro de motoristas, tabela de preços por bairro, filial Sennx Mobilidade no Sennx Evolutia, app no ar.
- Gaps a fechar: botões de andamento do motorista (a caminho/cheguei/iniciada/finalizada), quantidade de passageiros, data/hora e agendamento com lembretes, checagem de disponibilidade ANTES de confirmar, trava de concorrência (motorista com corrida ativa não recebe outra), financeiro completo (receita por motorista, despesas, comissão, lucro), controles do admin (pausar Eva, assumir conversa, redistribuir), documentação e treinamento.
- Ponto de atenção: a especificação pede integração OFICIAL com WhatsApp Business. O que está construído usa Evolution QR (não oficial, como a Maria) porque a verificação Meta falhou antes. A via oficial exige verificação do negócio no Meta e número WhatsApp Business — decidir com o Robson se fica o QR agora e a oficial depois.
- Pendências do CLIENTE (não do Robson) para operar: dados dos motoristas, número de WhatsApp da operação, preços/tabela — o cliente cadastra tudo dentro do próprio acesso dele quando comprar. O que o Robson precisa para vender: o sistema funcionando de ponta a ponta para demonstração + o vídeo explicativo. Token Supabase para deploy das funções (cartão seguro enviado 2026-12-10 02:15) ainda pendente.
