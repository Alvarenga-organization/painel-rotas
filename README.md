# Rastro (Painel de Rotas)

Sistema para roteirizar entregas, ver os veículos no mapa em tempo real e importar a planilha do seu sistema.

**O que ele faz**
- Cadastro de veículos, com uma página para o celular de cada motorista, com login próprio e o botão "Entreguei".
- Busca de endereço: digite, aperte Enter, escolha o resultado e veja a rota pelas ruas a partir do depósito.
- Um ou vários depósitos: cada carga (veículo no dia) sai do depósito escolhido pelo painel ou pelo motorista.
- Cadastro de clientes importado de planilha .xls, .xlsx ou .csv (código, nome e endereço). Ao criar uma entrega, digite o código ou o nome e o sistema sugere o cliente, com o endereço já localizado.
- "Otimizar rotas": divide as entregas do dia entre os veículos, ordena as paradas (prioridade alta primeiro) e desenha a rota pelas ruas com horário estimado de chegada.
- Planejamento da semana: cada entrega tem o dia em que deve ser feita; distribua as entregas pelos dias e roteirize um dia de cada vez.
- Entregas do dia no celular do motorista: sequência da rota, detalhes de cada cliente e registro de "em andamento", "entregue" e "não entregue" (com motivo).
- Planejado x Realizado: quanto foi planejado, entregue, não entregue e ficou pendente, por dia e por veículo.
- Mapa de clientes: todos os clientes cadastrados no mapa, com filtros por estado, cidade e bairro.

## Testar no seu computador
1. Instale o Node.js 20 ou mais novo (nodejs.org).
2. Abra um terminal nesta pasta e rode: `npm start`
3. Abra http://localhost:3000
4. Na aba **Frota**, cadastre o depósito (ou os depósitos) e os veículos.

Para conferir o servidor sem internet: `npm test` (usa serviços de mapa simulados).

## Publicar na nuvem (para os motoristas acessarem)
Use sempre o endereço seguro (https), que os serviços de hospedagem abaixo já fornecem.

### Opção gratuita: Render + Supabase
Os dados ficam num banco Postgres gratuito (Supabase), porque o plano gratuito do Render não guarda arquivos entre reinícios.

**Banco (Supabase)**
1. Crie uma conta em supabase.com e um novo projeto (região São Paulo). Anote a senha do banco.
2. No projeto, clique em **Connect** e copie a string de conexão do **Session pooler** (começa com `postgresql://postgres.` e termina em `:5432/postgres`). Troque `[YOUR-PASSWORD]` pela senha. Se a senha tiver símbolos como `@`, `#` ou `/`, crie outra só com letras e números.
3. A tabela é criada sozinha na primeira vez que o app sobe.

**Aplicativo (Render)**
1. Crie uma conta em render.com, clique em **New → Web Service** e escolha este repositório do GitHub.
2. Build command: `npm install`. Start command: `npm start`. Plano: **Free**.
3. Em **Environment**, cadastre as variáveis da tabela abaixo (no mínimo `DATABASE_URL`, `USUARIOS_INICIAIS` e `CONTACT_EMAIL`).
4. Abra o endereço `https://...onrender.com` gerado, entre com o administrador e siga o passo 4 da seção anterior. Os motoristas entram no mesmo endereço, cada um com o próprio login.

**Levar os dados que já estão no seu computador** (PowerShell, nesta pasta):
```powershell
$env:DATABASE_URL="postgresql://..."; npm run restaurar -- arquivo data/data.json
```
Depois, no Render, clique em **Manual Deploy → Restart service** para o app carregar os dados.

**Não deixe o app rodando no computador e no Render ao mesmo tempo apontando para o mesmo banco.** O sistema não deixa uma cópia apagar a outra (a mais desatualizada recarrega do banco), mas as últimas alterações dela, de poucos segundos, se perdem.

**Backups automáticos:** com banco, o app guarda uma cópia ao iniciar e a cada 30 minutos (as 100 mais recentes). Para ver e restaurar:
```powershell
$env:DATABASE_URL="postgresql://..."; npm run restaurar          # lista os backups
$env:DATABASE_URL="postgresql://..."; npm run restaurar -- 42    # volta para o backup 42
```
Restaurar também salva o estado atual como backup, então dá para desfazer. Depois, reinicie o app no Render.

**Aviso vermelho no painel:** aparece se o app estiver na nuvem sem `DATABASE_URL` (os dados seriam apagados ao reiniciar) ou se o banco recusar a gravação. Não trabalhe com esse aviso na tela.

**Limites do plano gratuito** (confira as regras atuais nos sites):
- O Render "dorme" após uns 15 minutos sem nenhum acesso; o primeiro acesso depois disso demora cerca de 1 minuto. Enquanto alguém usa o painel ou está com a página do motorista aberta, ele fica acordado.
- O Supabase pausa projetos gratuitos que ficam cerca de uma semana sem uso; é só reativar no painel.

### Variáveis de ambiente

| Variável | Para quê | Exemplo |
|---|---|---|
| `DATABASE_URL` | Banco Postgres onde ficam os dados. Sem ela, os dados ficam no arquivo `data/data.json` | `postgresql://postgres.xxx:senha@...pooler.supabase.com:5432/postgres` |
| `USUARIOS_INICIAIS` | Usuários criados na primeira vez que o app sobe, separados por `;`. `login:senha` é administrador; `login:senha:PLACA` é o motorista do veículo com essa placa; `login:senha:consulta` só vê. Depois disso, vale o que está na aba **Usuários** | `Master:senha-forte; Maria:outra-senha:ABC1D23` |
| `REDEFINIR_SENHA` | Só para quem esqueceu a senha: `login:senhanova`. Reinicie, entre e apague a variável | `Master:nova-senha` |
| `CONTACT_EMAIL` | Seu e-mail, exigido pelo serviço gratuito de busca de endereços | `voce@empresa.com.br` |
| `DATA_DIR` | Só sem banco: pasta do arquivo de dados, num disco persistente | `/var/data` |
| `TOMTOM_API_KEY` | Opcional e grátis (sem cartão). Chave do TomTom para localizar clientes com mais precisão que o OpenStreetMap. Veja "Mais precisão nos endereços" | `AbCdEf...` |
| `ORS_API_KEY` | Opcional e grátis (sem cartão). Chave do OpenRouteService para dividir e ordenar as entregas pelas ruas de verdade | `eyJvcmci...` |
| `TOMTOM_DAILY_LIMIT` / `ORS_DAILY_LIMIT` | Máximo de consultas por dia a cada serviço (padrão 2000 e 400). Passou disso, o sistema volta para o OpenStreetMap e para o cálculo local, sem cobrança | `2000` |
| `A3_TOKEN` | Opcional. Token da API da A3 Rastreadores, para ver os veículos pelo rastreador. Nunca coloque o token no código. Veja "Rastreador A3" | (token enviado pela A3) |
| `A3_URL` / `A3_EVERY_MS` | Opcional. Endereço da API da A3 e intervalo entre consultas (padrão 30000 = 30 s) | `30000` |
| `ESRI_API_KEY` | Opcional. Chave do ArcGIS Location Platform (Esri), com foto de satélite mais nítida que a da TomTom. Veja "Satélite" | `AAPT...` |
| `SATELITE_URL` / `SATELITE_LIMITE_DIA` | Opcional. Outro fornecedor de imagens de satélite, com `{z}`, `{x}` e `{y}` no endereço, e o máximo de imagens por dia (padrão 10000) | `https://.../{z}/{y}/{x}?token=...` |
| `GOOGLE_MAPS_KEY` | Opcional. Chave da Geocoding API do Google para localizar clientes com mais precisão | `AIza...` |
| `COUNTRY_CODES` | Limita a busca ao país (padrão `br`) | `br` |
| `TIMEZONE` | Fuso usado para saber qual é o dia de hoje (padrão `America/Sao_Paulo`) | `America/Manaus` |

Com banco, as alterações são gravadas no máximo a cada 4 segundos (`SAVE_EVERY_MS`). Sem banco e sem disco persistente, os dados são apagados a cada atualização do aplicativo.

## Satélite
Com a `TOMTOM_API_KEY` cadastrada, o mapa ganha o botão **Mapa | Satélite**. O satélite mostra a imagem com os nomes dos lugares por cima, sem desenhar as ruas, e ajuda a marcar o ponto exato de um cliente. A chave precisa ter o **Map Display API** ativado no site do TomTom; sem isso, o painel avisa e volta para o mapa. As imagens passam pelo servidor, então a chave não aparece no navegador. A data e a nitidez das imagens variam por região.

**Foto mais nítida (Esri):** crie uma conta em location.arcgis.com, crie uma chave de API com permissão para **Basemaps** e cadastre em `ESRI_API_KEY`. A foto passa a vir da Esri, com os nomes da TomTom por cima. Onde a Esri não tiver imagem, ou se a chave falhar, o painel usa a foto da TomTom.

## Rastreador A3 (posição dos veículos sem depender do celular)
Cadastre o token na variável `A3_TOKEN` e reinicie o app. A cada 30 segundos o servidor consulta a A3 e liga cada posição ao veículo de **mesma placa** (com ou sem traço). Placas que não estão na Frota são ignoradas.

- **Mapa e aba Frota:** mostram onde está cada veículo, a velocidade, se está estacionado e de quando é a posição. Um aviso aparece se a A3 não responder, recusar o token ou não tiver a placa.
- **Ícone e cor no mapa:** van ou caminhão, conforme o **Tipo** no cadastro do veículo. Andando, o pino tem a cor do veículo; parado com a ignição ligada, amarelo; desligado, vermelho; sem sinal, cinza. O nome embaixo do pino e a rota mantêm sempre a cor do veículo. Vermelho, verde e amarelo nunca são cor de veículo.
- **Só o rastreador:** a página do motorista não pede mais a localização do celular. Se o rastreador ficar sem sinal, o painel mostra a última posição dele, em cinza.
- **Ponto de partida da rota:** a rota sai do depósito até o veículo deixar o depósito no dia ou ter alguma entrega iniciada ou registrada. Assim, um carro parado em casa de manhã não muda a rota.
- **"Entreguei":** para aprender a posição do cliente, usa o rastreador, só com o veículo parado e posição de até 3 minutos.
- O token fica só no servidor e nunca vai para o navegador. A API da A3 usa `http://`, sem criptografia entre o servidor e a A3; se eles oferecerem `https://`, troque em `A3_URL`.

## Usuários e login
Nada abre sem login: nem o painel, nem a página do motorista.
- **Administrador:** vê e altera tudo. **Motorista:** só as entregas do veículo dele; o link de outro veículo não abre. **Consulta:** vê o mapa, as entregas, a semana, os resultados, os clientes e a frota, mas não altera nada; o servidor recusa qualquer alteração, não é só a tela que esconde os botões.
- **O acesso vale 7 dias a partir do login**, mesmo com uso diário. Depois, é preciso entrar de novo.
- Na aba **Usuários**, o administrador cria, bloqueia e remove usuários, troca senhas e encerra os acessos de um celular perdido. Trocar a senha também tira os aparelhos que estavam dentro.
- O login não diferencia maiúsculas nem acentos; a senha diferencia. Depois de 5 senhas erradas, o login espera 1 minuto, e o tempo dobra a cada novo erro, até 15 minutos.
- As senhas não são guardadas, só um código derivado delas (scrypt). **Nunca escreva senhas no código ou neste repositório.**
- A variável antiga `ADMIN_PASSWORD` não é mais usada. Pode apagar.

## Vários depósitos
Na aba **Frota**, cadastre quantos depósitos precisar (nome e endereço, ou "Marcar no mapa"). O primeiro da lista é o **principal**; use "Tornar principal" para trocar.

- **Depósito padrão do veículo:** no cadastro do veículo, escolha de onde a carga dele costuma sair. Sem escolha, sai do principal.
- **Saída da carga do dia:** com mais de um depósito, a aba **Entregas** mostra o quadro **Saída das cargas**, com o depósito de cada veículo no dia em operação. Mude ali para que a carga daquele dia saia de outro depósito; os outros dias continuam com o padrão.
- **Pelo motorista:** na página dele, o campo **"Esta carga sai do depósito"** faz a mesma escolha para o dia que ele está vendo (hoje ou dias seguintes).
- A rota de cada veículo sai do depósito da carga e termina nele. Ao trocar o depósito, a rota aberta é refeita na hora.
- **Otimizar rotas:** cada entrega vai para o depósito mais perto dela, e cada depósito fica com uma parte das entregas proporcional ao número de veículos que saem dele (2 veículos na matriz e 1 na filial: cerca de 2/3 e 1/3). Com a chave do OpenRouteService, a divisão é feita pelas ruas, já considerando o depósito de cada veículo. Escolha a saída das cargas **antes** de otimizar.
- Remover um depósito: os veículos e as cargas que saíam dele passam a sair do depósito padrão do veículo ou do principal.

Os dados da versão anterior continuam valendo: o depósito único vira o depósito principal.

## Cadastrar e editar clientes
Na aba **Clientes**, use **Novo cliente** ou **Editar** na lista (com busca por código, nome ou endereço). O CEP preenche rua, bairro, cidade e UF; o painel localiza o endereço sozinho, ou você marca o ponto no mapa.
- O **código** deve ser o mesmo do ERP: é por ele que o relatório de pedidos encontra o cliente. Dois clientes não podem ter o mesmo código.
- Ao mudar o endereço, as entregas abertas do cliente vão para o novo local e a rota é refeita. As concluídas não mudam.
- Ponto marcado à mão ou confirmado nas entregas fica como está, a menos que você desmarque "Manter o ponto atual".
- Reimportar a planilha **não desfaz** o que foi editado aqui, a não ser que o endereço tenha mudado na planilha.
- Na aba **Planejar**, quem ficou fora do plano tem o atalho "Cadastrar este cliente" ou "Corrigir o cadastro".

## Clientes e planilha
Na aba **Clientes**, escolha o arquivo. O sistema reconhece sozinho as colunas Código, Cliente, Endereço, Bairro e CEP (e Cidade, UF, Telefone e Observação, se existirem), ignora colunas vazias e mostra como cada cliente vai ficar antes de importar. Só essas informações entram no sistema.

O que ele limpa:
- número de cadastro na frente do nome ("30.201.654 FULANO" vira "FULANO") e CPF/CNPJ no fim do nome;
- vírgulas e pontos soltos no endereço ("RUA X,438", "AV Y. 513"), abreviações (AV, R, PROF, DR, STA) e complementos (APT, LOJA, BLOCO, CASA);
- "S/N" e "SN" (ficam sem número, com posição aproximada da rua); em rodovias o km é descartado;
- CEP com 7 dígitos (perdeu o zero) e CEP incompleto (o estado é deduzido pelos 5 primeiros dígitos).

Como o endereço é localizado: com CEP completo, o sistema descobre cidade e estado pelo CEP (BrasilAPI, com ViaCEP de reserva). Sem CEP completo, usa o estado deduzido do CEP e procura pela rua, número e bairro, descartando resultados de outro estado. Só quando não há CEP nenhum ele usa a "Cidade e estado padrão" da aba Frota; deixe esse campo vazio se os seus clientes são de várias cidades. Cada cliente é localizado uma única vez e o resultado fica salvo.

Clientes que não forem encontrados aparecem numa lista na aba Clientes. Corrija o endereço ou clique em "Marcar no mapa". Fica salvo no cadastro.

Reimportar a planilha atualiza os clientes pelo código, sem duplicar e sem repetir a busca de quem não mudou. Marque "Já incluir todos nas entregas do dia em operação" só se quiser mandar a lista inteira para a rota.

Para montar a rota do dia, na aba **Entregas** digite o código ou o nome no campo Cliente: as sugestões aparecem, setas e Enter escolhem, e o endereço e a rota até o depósito aparecem na hora.

### Endereço digitado à mão
- Escreva rua, número e cidade; a UF no final ajuda: `Rua Sete de Setembro, 300, Palmital SP`. Vírgulas não são obrigatórias.
- Abreviações (Av, R., Pres., Dr., Cel...) e datas em número ("7 de Setembro") são entendidas.
- Com o CEP no texto (ou só o CEP), o sistema usa a rua e a cidade do CEP e não aceita resultado de outra cidade.
- A busca consulta o OpenStreetMap e o Photon (tolerante a pequenos erros de digitação). Entre cidades de mesmo nome, a mais perto do depósito vem primeiro.
- Resultado marcado **"confira a cidade"**: nada foi achado na cidade digitada; pode ser uma rua de mesmo nome em outro lugar.
- Rua que não existe no mapa gratuito: use **"Não achou? Marcar o ponto no mapa"** e clique no local.

## Planejamento por dia
Cada entrega tem a **data em que deve ser feita**. No alto do mapa fica o **Dia em operação** (◀ ▶ e "Hoje"): o mapa, a lista, os indicadores e o **"Otimizar rotas"** consideram só as entregas desse dia. As rotas de cada dia ficam guardadas separadas, então dá para montar as rotas de amanhã sem mexer nas de hoje.

- **Nova entrega:** o campo **Dia da entrega** já vem com o dia em operação; escolha outro dia se quiser.
- **Aba Semana:** mostra as entregas de segunda a domingo, com o total planejado, entregue, não entregue e pendente de cada dia. Mude o dia de uma entrega pela data ao lado dela, ou marque várias e use **Mover**. Só entregas ainda não concluídas mudam de dia; ao mudar, saem da rota do dia antigo. "Abrir este dia no mapa" leva ao dia para roteirizar.
- **Fechar o dia** (aba Entregas):
  - **Enviar não entregues para o dia seguinte:** as entregas pendentes ficam registradas neste dia como "não entregue (Reagendada)", e uma cópia de cada entrega não feita vai para o dia seguinte, no mesmo veículo. De um dia que já passou, vai para hoje.
  - **Excluir pendentes do dia:** apaga só o que ainda está pendente.
- **Entregas concluídas não mudam:** entregues e não entregues fazem parte do histórico do Planejado x Realizado; o sistema não deixa mudar o dia, o veículo ou o endereço delas.
- Se ficarem entregas abertas em dias que já passaram, aparece um aviso no alto do mapa com o link para o dia.

Entregas criadas antes desta versão entraram no dia em que o sistema foi atualizado (as já entregues, no dia da entrega).

## Planejar a semana pelo relatório de pedidos (PDF)
Aba **Planejar**:
1. Escolha o PDF do relatório **"Pedidos de Venda"** do ERP, "Não faturados" ou "Geral" (um ou mais). No Geral, vem marcada a opção **Planejar só os não faturados**. O painel lê número, data, código do cliente, caixas, venda e CMV de cada pedido, soma os itens e confere com o total impresso no fim do relatório. O arquivo é lido no seu navegador e não é guardado.
2. Confira vans, dias, caixas por viagem (padrão 420), viagens por van por dia (padrão 2) e a jornada, e aperte **Gerar proposta**.
3. Cada carga mostra van, dia, viagem, clientes na ordem da rota, caixas, ocupação, espaço livre, km, tempo e a avaliação. Use **Mover…** para trocar um cliente de carga; as contas são refeitas.
4. **Enviar para o painel** cria as entregas, com a rota e a lista do motorista separadas por viagem.

Como as cargas são montadas:
- Primeiro, o menor número de viagens que comporta as caixas (melhor ocupação); depois, a combinação que roda menos. Os pedidos do mesmo cliente vão juntos, e os mais antigos saem antes. Pedido maior que a van é dividido.
- Duas viagens no mesmo dia só quando cabem na jornada: estrada com 30% de trânsito, minutos por parada, 10 min a cada 100 caixas e 30 min para carregar entre as viagens.
- Selo da carga. **Boa ocupação:** 80% ou mais. **Ocupação ou jornada:** de 60% a 80%, ou o dia da van passa da jornada. **Ajustar carga:** abaixo de 60%, acima da capacidade ou mais viagens que o máximo.
- Ficam **fora do plano**, com o motivo: cliente que não está no cadastro, sem localização ou longe demais do depósito (padrão 200 km em linha reta).
- Pedido que já virou entrega não é planejado de novo. Para refazer, marque **Replanejar pedidos que já estão no painel e ainda não saíram**.
- "Otimizar rotas" não mexe nos veículos com cargas planejadas.

### Viabilidade: a van deve sair? o pedido compensa?
Preencha **3. Custos da viagem** na aba Planejar (consumo de cada veículo, combustível, desgaste, pedágio, impostos e lucro mínimo). Os valores ficam guardados e só o administrador os vê. A conta usa só o custo operacional:
- **Margem** = venda − CMV − impostos e comissão. **Custo** = km × (combustível ÷ consumo + desgaste) + equipe + pedágio. A equipe é a soma da diária e do salário por dia dos **funcionários** ligados à van; os motoristas informados na Frota entram no cadastro sozinhos, com os valores vazios. Se a van faz mais de uma viagem no dia, as viagens dividem o custo da equipe.
- **Van:** *viável* quando o lucro chega ao mínimo (10% da venda, se você não mudar); *atenção* quando dá lucro abaixo disso; *inviável* quando dá prejuízo ou passa da capacidade. Mostra também o mínimo de caixas para a viagem se pagar.
- **Pedido:** paga o próprio desvio e a parte dele no custo de a van sair, dividido pelas caixas. *Atenção* também quando paga o desvio, mas não a parte dele: só vale junto de outros. *Inviável* quando não paga nem o desvio, ou está sozinho e não paga a saída.
- Quando uma saída não é viável, o painel sugere juntar com outra carga se couber na van e na jornada e se o lucro total aumentar.
- Sem combustível, consumo, venda ou CMV, aparece "Sem cálculo". O que mais estiver vazio conta como zero, e a carga avisa "Conta incompleta" com o que falta.

## Entregas do dia (página do motorista)
Ao entrar com o login dele, o motorista abre a página **Entregas do dia**, feita para o celular:
- **Dia:** mostra hoje; com ◀ ▶ o motorista confere os dias seguintes (e pode montar a rota deles) ou os anteriores.
- **Resumo:** quantas entregas foram entregues, não entregues e estão pendentes.
- **Próxima entrega:** cliente, endereço, telefone (toque para ligar), observações, Waze e Google Maps.
- **Situação de cada entrega:** "Iniciar esta entrega" (em andamento), **Entreguei** ou **Não entreguei**. "Não entreguei" pede o motivo (cliente ausente, estabelecimento fechado, endereço não encontrado, recusado, sem tempo, problema com o veículo ou outro, este com observação obrigatória). "Desfazer registro" corrige um toque errado. Os registros só ficam liberados a partir do dia da entrega.
- **Sequência de entregas:** a ordem da rota; toque numa entrega para ver os detalhes.
- **Enviar não entregues para amanhã:** faz o mesmo que o botão do painel, só para o veículo dele.

## Planejado x Realizado
Aba **Resultados**: escolha o período (dia em operação, semana ou últimos 30 dias, ou as datas que quiser, até 3 meses). Mostra:
- Planejadas, entregues, não entregues, pendentes e o **% realizado** (entregues ÷ planejadas);
- Gráfico por dia: verde = entregues, cinza = pendentes, listrado = não entregues. Cada barra tem o tamanho do total planejado no dia. Os números estão à direita e também em "Ver em tabela";
- Tabela por veículo e lista dos motivos de não entrega.

"Planejado" é tudo que estava marcado para o dia. Uma entrega mudada de dia antes de ser feita conta só no dia novo. Uma entrega enviada para o dia seguinte conta como "não entregue (Reagendada)" no dia original e como planejada no dia seguinte.

## Mapa de clientes
Aba **Mapa de clientes**: o mapa passa a mostrar todos os clientes cadastrados que têm localização, usando o mesmo endereço e a mesma posição do cadastro. Filtre por estado, cidade e bairro, busque por código, nome ou endereço, ou veja só os que estão nas entregas do dia em operação (pontos maiores, em azul). Clique no ponto para ver nome, endereço, telefone e observação, e use "Incluir nas entregas" para colocar o cliente no dia em operação. Os veículos também aparecem, ao vivo; desmarque **Mostrar os veículos** para escondê-los. Clientes ainda não localizados não aparecem; corrija-os na aba Clientes.

## Rota montada pelo motorista
Na página dele, o motorista pode:
- **Montar a rota:** buscar clientes do cadastro pelo código ou nome, ou informar nome e endereço de um cliente sem cadastro. Ele só pode tirar da rota as paradas que ele mesmo incluiu.
- **Mudar a ordem** das visitas com ↑ e ↓.
- **Otimizar a rota:** o botão "Otimizar minha rota" calcula a ordem mais curta das paradas pendentes, a partir de onde o veículo está, pelo rastreador, ou do depósito, terminando no depósito. Paradas com prioridade alta vêm antes. Paradas sem endereço localizado ficam no fim.

A rota é traçada pelas ruas e aparece na hora no mapa do painel, marcada como "Rota montada pelo motorista". **"Otimizar rotas" do painel não mexe nela** enquanto houver paradas pendentes que ele incluiu, reordenou ou otimizou; os outros veículos são otimizados normalmente.

**Incluir uma entrega na rota de um veículo pelo painel:** no formulário de entrega, escolha o **Veículo**. A entrega entra no fim das paradas pendentes dele, inclusive na rota montada pelo motorista, e aparece na hora no celular. O motorista não pode retirar essa parada. Para mudar a entrega de veículo ou tirá-la da rota, clique no lápis (✎) da entrega e troque o veículo.

## Mais precisão nos endereços e nas rotas (opcional e grátis): TomTom e OpenRouteService
Os dois são gratuitos para o volume de uma distribuidora e **não pedem cartão**. Com a cota do dia esgotada, o serviço só para de responder (não cobra) e o sistema volta sozinho para o OpenStreetMap e para o cálculo local.

**TomTom (localizar clientes)**
1. Crie uma conta em developer.tomtom.com (Register) e confirme o e-mail.
2. No Dashboard, em **Keys**, copie a chave que já vem criada.
3. Cadastre a chave na variável `TOMTOM_API_KEY` e reinicie o app.

Só o número exato da casa conta como posição certa. Quando o TomTom acha só a rua, o cliente fica com **posição aproximada** (ponto amarelo no Mapa de clientes) para você conferir. Resultado em outra cidade, estado ou região de CEP é descartado, e aí o OpenStreetMap tenta. Para os clientes que já estavam cadastrados, use o botão **Relocalizar com o TomTom**, na aba Clientes. Ele busca de novo quem foi localizado pelo OpenStreetMap ou não foi achado, e só troca a posição quando o TomTom encontra algo melhor: o número exato, ou um ponto melhor quando a posição atual também era aproximada. Pontos marcados à mão ou confirmados nas entregas não mudam. Se a cota do dia acabar, clique de novo no dia seguinte e ele continua de onde parou.

**OpenRouteService (otimizar rotas)**
1. Crie uma conta em openrouteservice.org (Sign up) e confirme o e-mail.
2. No Dashboard, em **Request a token**, escolha **Standard**, dê um nome e crie.
3. Cadastre a chave na variável `ORS_API_KEY` e reinicie o app.

O "Otimizar rotas" passa a dividir as entregas entre os veículos e ordenar as paradas pelas ruas de verdade, e não mais pela distância em linha reta. Cada veículo continua levando a sua parte (por exemplo, 10 e 10 com 20 entregas). Veículo com parada de prioridade alta é reordenado para atendê-la antes. Se o serviço não responder, o resumo avisa e o cálculo local é usado.

## Posição certa dos clientes: conferir e aprender nas entregas
Nenhum serviço de mapa acerta todos os números de casa. O sistema guarda a posição de cada cliente e melhora com o uso:
- **Conferir:** na aba **Mapa de clientes**, marque "Só os com posição aproximada". Clique no ponto amarelo e use **Corrigir posição**: depois clique no local exato. Ponto marcado à mão nunca é trocado pelo sistema.
- **Aprender nas entregas:** quando o motorista toca **Entreguei**, o sistema anota onde o veículo está parado, pelo rastreador. Quando duas entregas ao mesmo cliente, em dias diferentes, caem no mesmo ponto (até 40 m), essa vira a posição do cliente ("Posição confirmada pelo GPS do motorista"). Não conta: veículo andando, posição enviada há mais de 3 minutos, toque feito no depósito ou a mais de 3 km do ponto atual do cliente.

## Mais precisão nos endereços (opcional): Google
Se você tiver as duas chaves (Google e TomTom), o Google é usado. A busca gratuita (OpenStreetMap) erra ou não conhece algumas ruas e números do Brasil. Para melhorar muito a precisão, crie uma chave da API "Geocoding" no Google Cloud e informe na variável `GOOGLE_MAPS_KEY`. O sistema passa a usar o Google para localizar os clientes (com CEP e número) e continua guardando o resultado para não pagar duas vezes. Confira o preço e a cota gratuita atuais no site do Google antes de ativar; a conta exige cartão.

## Limites desta versão
- A busca de endereços e as rotas usam serviços gratuitos do OpenStreetMap. Eles pedem uso moderado (1 busca por segundo, sem busca automática enquanto digita) e não são indicados para volume alto. Localizar 100 clientes leva cerca de 4 minutos (uma única vez, depois fica salvo). Para volume maior ou mais precisão, troque por um serviço pago editando as funções `nominatim` e `osrmRoute` em `server.js`, ou hospede os seus.
- A precisão de endereços com número varia por cidade. Quando o número não é achado, o sistema marca a entrega como "Posição aproximada".
- Sem `ORS_API_KEY`, a ordem das paradas é calculada com distância estimada em linha reta; as distâncias e horários exibidos nas rotas vêm do cálculo pelas ruas. Com a chave, a divisão e a ordem também são pelas ruas.
- "Otimizar minha rota", no celular do motorista, continua usando o cálculo local.
- Todos os dados ficam num único registro (arquivo ou banco). Serve bem para uma empresa; para várias empresas ou muito volume, o próximo passo seria separar em tabelas.
- O histórico de entregas não é apagado automaticamente, então o registro cresce com o tempo. Com cerca de 100 entregas por dia isso dá alguns megabytes por ano, sem problema. Para anos de histórico com volume alto, o próximo passo seria guardar as entregas numa tabela própria. O traçado das rotas fica guardado só por 2 dias.
- O painel recebe em tempo real as entregas dos últimos 14 dias em diante; semanas mais antigas são buscadas ao abrir a semana na aba Semana, e o Planejado x Realizado consulta qualquer período.

## Manter o painel acordado (Render gratuito)

No Render, o servidor chama o próprio endereço (`RENDER_EXTERNAL_URL/healthz`) a cada 10 minutos para não "dormir". Não precisa configurar nada: o Render já preenche `RENDER_EXTERNAL_URL`. Para desligar, crie `MANTER_ACORDADO=0`. Ligado 24 h, o serviço usa cerca de 744 das 750 horas gratuitas do mês, então não deixe outro serviço gratuito na mesma conta.

## Histórico dos veículos

A página **Histórico dos veículos** (botão no topo do painel) mostra o trajeto gravado de cada veículo num dia: rota animada, velocidades com alerta acima do limite, paradas (com tempo de motor ligado) e o **projetado x realizado**.

- Cada posição nova do rastreador A3 é gravada (tabela `painel_posicoes` no Postgres; sem banco, arquivos em `DATA_DIR/historico`). Não dá para ver dias antes da gravação começar, porque a A3 não fornece histórico.
- O projetado é a rota do painel no momento em que o veículo sai do depósito (tabela `painel_planos`).
- `HISTORICO_DIAS` (padrão 90) define por quantos dias os pontos ficam guardados.
- O limite de velocidade do alerta é escolhido na própria página (padrão 80 km/h).

## Alertas no WhatsApp

Página **Alertas no WhatsApp** (só administrador): conecta um número lendo um QR code, como no WhatsApp Web, e envia alertas para uma lista de até 10 pessoas.

- Alertas: velocidade acima do limite (no máximo um por veículo a cada 15 min), parada fora do plano (longe do depósito e dos clientes do dia), veículo que não saiu do depósito até o horário escolhido (segunda a sábado) e horário de silêncio.
- Usa a biblioteca **Baileys**, que **não é oficial**: o WhatsApp pode bloquear o número. Use um chip só para os alertas.
- A sessão fica no Postgres (tabela `painel_whatsapp`), então o QR code só precisa ser lido de novo se o número for desconectado.
- Envio em fila: uma mensagem a cada 4 a 6 s e no máximo 40 por hora.
