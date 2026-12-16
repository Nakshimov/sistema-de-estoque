# Estoque

Sistema de controle de estoque para uso em rede local. Cadastro de produtos e
categorias, entradas e saídas com horário e responsável, saldo calculado pelas
movimentações, busca por prefixo e atualização em tempo real entre os
computadores da empresa.

Roda inteiramente no computador servidor. Não usa nuvem, assinatura, API paga
nem banco de dados externo. O único custo é o computador que já vai hospedar o
sistema.

## Requisitos

- Windows 10 ou 11.
- Node.js **22.13 ou mais recente** (recomendado: a versão LTS atual).
- Todos os computadores na mesma rede local (Wi-Fi ou cabo).
- Porta **3000** liberada no firewall do computador servidor.

Não é necessário rodar `npm install`: o projeto não tem dependências externas.

## Como iniciar

1. Instale o Node.js em <https://nodejs.org> (versão LTS).
2. Abra a pasta do projeto no Explorador de Arquivos.
3. Dê dois cliques em `iniciar-estoque.cmd`
   (ou abra o PowerShell na pasta e execute `npm start`).
4. A janela do servidor mostrará os endereços:

   ```text
   Neste computador    http://localhost:3000
   Na rede             http://192.168.1.17:3000
   ```

5. Deixe essa janela aberta enquanto o sistema estiver em uso.
6. Nos outros computadores, abra o endereço **Na rede** no navegador.
7. Entre com o seu usuário e senha. O nome do usuário logado é gravado
   automaticamente como responsável pelas movimentações registradas por ele.

Para encerrar o servidor, pressione `Ctrl+C` na janela ou feche a janela.

### Iniciar automaticamente com o Windows (recomendado)

Para o computador servidor ficar sempre disponível, sem precisar abrir a janela
a cada reinício, abra o **PowerShell como Administrador** na pasta do projeto e
execute uma vez:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1
```

O script:

- registra a tarefa agendada **Estoque**, que inicia o servidor com o Windows
  (conta SYSTEM, sem janela aberta) e o reinicia se ele cair;
- cria um inicializador (`executar-servidor-tarefa.cmd`) com as configurações
  usadas pela tarefa;
- libera a porta **3000** no firewall do Windows apenas para os perfis
  **Privado** e **Domínio** (nunca para redes públicas);
- inicia o servidor na hora, se a porta estiver livre.

Opções úteis:

```powershell
# Guardar também uma cópia de cada backup em outra pasta, pendrive ou rede
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -BackupCopyDir "D:\Backups\Estoque"

# Classificar a rede atual como Privada (rede interna da empresa)
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -RedePrivada

# Usar outra porta ou pasta de dados
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -Port 3001 -DataDir "D:\Estoque\data"

# Ver o que será feito, sem alterar nada
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -DryRun

# Remover tarefa, regra de firewall e inicializador
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -Remover
```

Depois de instalar, confira tudo com um script somente leitura:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\verificar-rede.ps1
```

Ele mostra o IP e os endereços de acesso, o perfil de rede, a regra de
firewall, a situação da tarefa agendada, o backup mais recente, a cópia externa
e o log.

O servidor grava o diagnóstico em `data\logs\estoque.log` (rotação automática:
5 arquivos de até 2 MB). Em caso de problema, é o primeiro lugar para olhar.

Para parar ou iniciar o servidor instalado como tarefa (PowerShell como
administrador):

```powershell
Stop-ScheduledTask -TaskName Estoque
Start-ScheduledTask -TaskName Estoque
```

### Acesso somente neste computador

Para tirar o sistema da rede temporariamente, mantendo o uso local:

```powershell
$env:HOST="127.0.0.1"; npm start
```

Nesse modo, apenas `http://localhost:3000` funciona; a janela do servidor
mostra **“Acesso pela rede: desativado”**. Para liberar novamente para a rede,
encerre e inicie pelo `iniciar-estoque.cmd` ou por `npm start` sem essa
variável.

## Acesso pela rede

O script `instalar-servidor.ps1` já cria a regra de firewall necessária. Se
preferir criar a regra manualmente, use no **PowerShell como Administrador**:

```powershell
New-NetFirewallRule -DisplayName "Estoque (TCP 3000)" `
  -Direction Inbound -Protocol TCP -LocalPort 3000 `
  -Action Allow -Profile Private,Domain
```

Se os outros computadores ainda não conseguirem acessar:

- Rode `scripts\verificar-rede.ps1` e confira os pontos de atenção.
- Confirme o IP do servidor com `ipconfig` (campo `IPv4`), ou prefira usar o
  nome do computador (`http://NOME-DO-SERVIDOR:3000`).
- Verifique se a rede do Windows está como **Privada**:
  `Get-NetConnectionProfile`. Em redes classificadas como **Públicas**, o
  Windows bloqueia conexões de entrada por padrão. A alteração para rede
  privada deve ser feita pelo responsável de TI da empresa (ou com
  `instalar-servidor.ps1 -RedePrivada`).
- Confirme que todos estão na mesma rede e que não há isolamento de clientes
  no roteador (comum em Wi-Fi de visitantes).
- Para o IP não mudar com o tempo, reserve-o no roteador (DHCP) ou use o nome
  do computador.

## Como usar

- **Painel**: visão geral do estoque, itens para repor e movimento dos últimos
  14 dias.
- **Produtos**: cadastro com nome, código de barras, categoria, unidade e
  estoque mínimo. A busca encontra por nome ou código.
- **Produtos**: cadastro com nome, código de barras, categoria, unidade e
  estoque mínimo. A busca encontra por nome ou código. Unidades como `kg`, `g`,
  `L`, `ml` e `m` aceitam quantidades com até 3 casas decimais; as demais são
  inteiras.
- **Movimentações**: registre entrada, saída ou ajuste de inventário. Para o
  ajuste, informe a quantidade contada (o sistema calcula a diferença) e um
  motivo; o estoque é corrigido para a quantidade contada. Entrada e saída
  informam a quantidade e o responsável é o usuário logado.
- **Categorias**: crie, edite e exclua categorias com uma cor de identificação
  (administrador).
- **Auditoria**: registros de login, logout, cadastros, movimentações, ajustes,
  cancelamentos e backups, com data, hora, usuário e detalhes (somente
  administrador).
- **Exportação CSV**: produtos, movimentações, relatório de reposição e lista
  de contagem podem ser exportados em CSV compatível com Excel (BOM UTF-8,
  separador `;`). Também é possível imprimir a lista de contagem e o relatório
  de reposição.

Regras importantes:

- O saldo é sempre calculado pela base de saldo e pelas movimentações ativas
  (não canceladas); não existe um campo de estoque digitado à mão.
- Uma saída maior que o saldo disponível é bloqueada.
- Cancelar uma movimentação recalcula o saldo; o registro continua no histórico
  como cancelado, com motivo, autor e data. O cancelamento é bloqueado se o
  saldo ficar negativo e só o administrador pode fazê-lo.
- Excluir um produto apaga também o histórico dele. Excluir uma categoria
  mantém os produtos e o histórico, apenas deixa os produtos sem categoria.
- **Administrador** cadastra/edita/exclui produtos e categorias, cancela
  movimentações, gerencia usuários, backups e acessa a auditoria.
  **Funcionário** consulta o estoque, registra entradas, saídas e ajustes de
  inventário.
- Todas as telas e a API exigem login. As telas abertas se atualizam sozinhas
  quando alguém registra uma alteração em outro computador; se a sessão expirar
  ou a senha for alterada, o sistema volta para a tela de login.

## Pacote C — ajuste de inventário, reposição e auditoria

### Ajuste de inventário (contagem)

Qualquer usuário logado pode fazer um ajuste de estoque: informe a quantidade
contada e o motivo. Se a quantidade contada diferir do saldo atual, o sistema
cria uma movimentação do tipo **ajuste** com o delta (positivo ou negativo),
registra a quantidade contada e o motivo, e atualiza o saldo para a quantidade
contada. Se não houver diferença, nenhuma movimentação é criada (apenas um
registro de auditoria). O funcionário pode ajustar; apenas o administrador pode
cancelar ajustes já lançados.

### Relatório de reposição

No Painel, o painel **“Precisa repor”** lista todos os produtos abaixo do
estoque mínimo, mostrando quanto falta de cada um. Dois botões no painel:

- **CSV** — baixa o relatório de reposição (`estoque-reposicao-<data>.csv`),
  compatível com Excel.
- **Imprimir** — gera uma versão para impressão com todos os itens abaixo do
  mínimo, incluindo estoque atual, mínimo e quantidade a repor.

Na tela Produtos, o botão **Lista de contagem** (e o item do Painel) gera um
documento para impressão com todos os produtos, estoque atual e colunas em
branco para anotar a quantidade contada.

### Cancelamento de movimentações

Somente o administrador pode cancelar uma movimentação (entrada, saída ou
ajuste). O cancelamento:

- mantém o registro no histórico, marcado como cancelado;
- pede um motivo obrigatório e registra autor e data do cancelamento;
- recalcula o saldo do produto (desfaz o efeito da movimentação);
- é bloqueado se deixar o estoque negativo;
- aparece na tela de Movimentações com filtro “Canceladas” e na exportação CSV
  com a coluna “Situação”.

### Auditoria

A tela **Auditoria** (apenas administrador) mostra todos os registros do
sistema em ordem cronológica: login, falha de login, logout, criação/edição/
exclusão de usuários, categorias e produtos, entradas, saídas, ajustes,
cancelamentos, alterações de senha e criação/restauração/exclusão de backups.
Cada registro mostra data e hora, usuário, ação (com selo de cor) e detalhes.
Tem busca por texto, filtro por ação e carregamento paginado.

## Dados e backup

Tudo fica em `data\estoque.db` (e nos arquivos auxiliares `estoque.db-wal` e
`estoque.db-shm` enquanto o servidor está rodando).

### Backup pela tela

Logado como **administrador**, abra o menu **Backup**:

- **Fazer backup agora** — gera na hora uma cópia completa (usuários,
  categorias, produtos com estoque e histórico de movimentações) em
  `data\backups\manual-<data-hora>.json`.
- **Baixar** — cada backup da lista pode ser baixado pelo navegador.
- **Restaurar este backup** — cada backup da lista pode ser aplicado direto
  pelo sistema, sem parar o servidor.
- **Restaurar de arquivo** — envia um backup guardado em outro lugar
  (pendrive, outra pasta, cópia externa), em JSON novo ou `.db` antigo.
- **Verificar e limpar agora** — roda a limpeza de retenção na hora.
- A tela também mostra a situação do backup semanal automático, do último
  backup e da cópia externa.

Os backups novos são arquivos **JSON legíveis**: podem ser abertos em qualquer
editor de texto para conferir usuários, categorias, produtos (com o saldo base)
e movimentações. Eles contêm os hashes das senhas dos usuários; guarde-os com o
mesmo cuidado do banco. Backups antigos em `.db` continuam aparecendo na lista
(como "SQLite") e podem ser baixados ou restaurados normalmente.

### Backup semanal automático

O servidor gera automaticamente **um backup por semana** (a cada 7 dias), sem
precisar de ninguém logado. A verificação acontece ao iniciar o servidor e de
hora em hora; os arquivos ficam em `data\backups\weekly-<data-hora>.json`.

- São mantidos os backups automáticos das **últimas 12 semanas**
  (`weekly-*` e `auto-*` em `.json`; arquivos `.db` automáticos antigos também
  entram na limpeza). Backups manuais não são apagados automaticamente.
- Para desligar o backup semanal, defina `ESTOQUE_BACKUP_WEEKLY=0` no
  ambiente do servidor. Para mudar quantas semanas guardar, use
  `ESTOQUE_BACKUP_KEEP_WEEKS` (padrão `12`; `0` desliga a limpeza).
- **Cópia externa**: para guardar cada backup também fora do computador
  servidor (outra pasta, HD externo, pendrive ou pasta de rede), informe o
  caminho em `ESTOQUE_BACKUP_COPY_DIR`. O caminho pode ser configurado pelo
  instalador:

  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -BackupCopyDir "D:\Backups\Estoque"
  ```

  Se a cópia falhar (pasta indisponível, permissão etc.), o backup local é
  mantido e o erro aparece no log e na tela Backup. A cópia externa é uma
  cópia simples do arquivo; para uma proteção contra ransomware, prefira um
  destino que não fique permanentemente montado com permissão de escrita
  (por exemplo, copiar periodicamente para um pendrive ou unidade de rede
  somente escrita).

### Restaurar um backup

**Pela tela do sistema (recomendado):** entre como administrador, abra
**Backup** e use:

- **Restaurar este backup** na linha do backup desejado; ou
- **Restaurar de arquivo** para enviar um backup guardado no computador
  (inclusive em pendrive ou pasta de rede). O sistema aceita os backups novos
  `.json` e também os `.db` antigos.

O sistema pede confirmação, valida o arquivo, guarda antes uma cópia do estado
atual em `data\estoque-antes-restauracao-<data-hora>.json`, substitui todos os
dados (usuários, categorias, produtos, saldo e histórico) pelos do backup e
encerra todas as sessões. Todas as abas voltam para a tela de login e é preciso
entrar com a senha que existia no backup restaurado. Se algo estiver errado, a
cópia `data\estoque-antes-restauracao-*.json` pode ser restaurada pela opção
**Restaurar de arquivo** ou pelo script abaixo.

**Com o servidor parado (script):** pare o servidor
(`Stop-ScheduledTask -TaskName Estoque` ou `Ctrl+C` na janela, conforme o modo
de execução). Depois, na pasta do projeto:

```powershell
node scripts\restaurar-backup.mjs --list
node scripts\restaurar-backup.mjs weekly-20261216-090000.json
node scripts\restaurar-backup.mjs "D:\Backups\Estoque\weekly-20261216-090000.json"
node scripts\restaurar-backup.mjs manual-20261215-090000.db
```

O script valida o arquivo (JSON novo ou SQLite antigo), guarda uma cópia do
estado atual em `data\estoque-antes-restauracao-<data-hora>.json` e aplica o
backup em `data\estoque.db` de forma transacional. Também aceita `--yes` para
não pedir confirmação, `--force` para ignorar a checagem da porta e
`--data-dir <pasta>` para restaurar em outra pasta de dados. Depois reinicie o
servidor (`Start-ScheduledTask -TaskName Estoque` ou `iniciar-estoque.cmd`).

### Retenção do histórico (4 meses)

O histórico guarda as movimentações dos últimos **4 meses**. Quando algum
registro ultrapassa esse limite, o sistema:

1. cria automaticamente um backup em `data\backups\auto-<data-hora>.json`
   (com os dados completos, incluindo os que serão removidos);
2. incorpora o efeito líquido dessas movimentações na base de saldo de cada
   produto (`stock_base`), para que o estoque atual não mude;
3. remove do histórico apenas as movimentações mais antigas que os 4 meses.

A verificação roda ao iniciar o servidor e a cada 6 horas. Nada se perde: os
registros removidos ficam preservados no arquivo `auto-*.json` correspondente.
A tela Backup mostra quantos registros estão acima do limite e a data da
última verificação.

### Backup manual pelo sistema de arquivos

1. Pare o servidor.
2. Copie a pasta `data` inteira (ou apenas o arquivo de backup desejado) para
   um pendrive, outro computador ou uma pasta de rede.
3. Inicie o servidor novamente.

Os arquivos de backup ficam em `data\backups` e podem ser copiados a qualquer
momento (inclusive com o servidor rodando). Recomenda-se guardar mais de uma
cópia em lugares diferentes (por exemplo,
backup semanal com cópia externa configurada). O caminho do banco pode ser
trocado com a variável de ambiente `ESTOQUE_DATA_DIR` (por exemplo, para uma
pasta em um HD externo), e a porta com `PORT`; o instalador aceita
`-DataDir` e `-Port` e ajusta a tarefa e a regra de firewall para esses
valores.

## Dados de demonstração

O banco novo começa vazio. Para carregar uma demonstração com 16 produtos,
5 categorias e cerca de duas semanas de movimentações:

```powershell
npm run seed
```

O comando só funciona com o banco vazio. Para voltar a um banco limpo, pare o
servidor, apague os arquivos `data\estoque.db*` e inicie de novo. **Não use os
dados de demonstração como estoque real.**

## Teste rápido da API

Com o servidor rodando:

```powershell
npm run test:api
```

O teste cria registros temporários, valida as regras principais, cria um backup
manual e testa a restauração desse backup (o que encerra todas as sessões e
devolve o banco ao estado do backup criado no início do teste). Por isso, não
rode contra o banco de produção enquanto o sistema estiver em uso.

## Por que não tem custo

- Servidor HTTP e SQLite vêm embutidos no Node.js.
- Interface feita em HTML, CSS e JavaScript puros, sem frameworks.
- Fontes incluídas no próprio projeto, sem CDN.
- Nenhuma chamada para serviços externos, nenhuma chave de API e nenhum
  cadastro em nuvem.
- Os dados ficam no computador da empresa.

## Segurança

O sistema tem tela de login com três papéis:

- **Administrador** — gerencia tudo: produtos, categorias, usuários, backups,
  auditoria e exclusões. Pode criar supervisores e funcionários.
- **Supervisor** — tem as mesmas permissões do administrador para produtos,
  categorias, movimentações, cancelamento, auditoria e backups, mas **não pode**
  criar, editar, excluir ou alterar a senha de outros usuários.
- **Funcionário** — consulta o estoque e registra entradas, saídas e ajustes de
  inventário.

Trocar a senha encerra as outras sessões daquele usuário.

Ele foi feito para rodar dentro da rede privada da empresa, com o firewall do
Windows limitado ao perfil **Privado**. O tráfego usa HTTP simples na rede
local; se a rede Wi-Fi for compartilhada com visitantes, separe o estoque em
uma rede interna/VLAN. Não exponha a porta 3000 diretamente na internet e não
faça redirecionamento de porta no roteador. Para acesso remoto, use a VPN da
empresa ou uma solução de acesso remoto já aprovada pelo TI.

## Estrutura do projeto

```text
server.js                       servidor HTTP, API e eventos em tempo real
src/db.js                       banco SQLite, regras de negócio, backups e retenção
src/logger.js                   log em arquivo com rotação
public/                         interface (HTML, CSS, JavaScript e fontes)
scripts/seed.js                 dados de demonstração
scripts/smoke-test.mjs          teste da API
scripts/restaurar-backup.mjs    valida e restaura um backup
scripts/instalar-servidor.ps1   autoinício + firewall + cópia externa (Windows)
scripts/verificar-rede.ps1      verificação de rede, tarefa, backups e log
data/                           banco de dados, backups e logs (criado automaticamente)
iniciar-estoque.cmd             atalho para iniciar manualmente no Windows
```

## Problemas comuns

- **Outro computador não abre a página**: rode `scripts\verificar-rede.ps1`;
  veja a seção de firewall acima e confirme o IP e a rede.
- **Servidor não inicia ou parou sozinho**: veja `data\logs\estoque.log` e a
  situação da tarefa com `Get-ScheduledTaskInfo -TaskName Estoque`. A tarefa
  tenta reiniciar sozinha a cada minuto.
- **“Porta em uso”**: já existe outro programa usando a porta 3000 (ou o
  servidor manual está aberto enquanto a tarefa agendada também tenta subir).
  Feche o outro programa/servidor manual ou use outra porta
  (`$env:PORT=3001; npm start` ou reinstale com `-Port 3001`).
- **Aviso `ExperimentalWarning: SQLite`**: é apenas um aviso do Node.js em
  algumas versões; o sistema funciona normalmente.
- **Node.js antigo**: se aparecer erro ao carregar `node:sqlite`, instale a
  versão LTS atual do Node.js.
