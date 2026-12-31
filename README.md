# Estoque

Sistema de controle de estoque para uso em rede local. Cadastro de produtos e
categorias, entradas e saídas com horário e responsável, saldo calculado pelas
movimentações, busca por prefixo e atualização em tempo real entre os
computadores da empresa.

Roda inteiramente no computador servidor. Os dados de estoque ficam apenas no
banco local; a única chamada externa é a checagem diária de licença descrita
mais abaixo. Não há assinatura, API paga nem banco de dados externo.

Não é necessário rodar `npm install`: o projeto não tem dependências externas.

## Requisitos

- Windows 10 ou 11.
- Node.js **22.13 ou mais recente** (recomendado: a versão LTS atual).
- Todos os computadores na mesma rede local (Wi-Fi ou cabo).
- Porta **3000** liberada no firewall do computador servidor.

## Como instalar e rodar

### No computador servidor

1. Instale o Node.js em <https://nodejs.org> (versão LTS).
2. Baixe ou clone este repositório no servidor.
3. Dê dois cliques em `iniciar-estoque.cmd`
   (ou abra o PowerShell na pasta e execute `npm start`).
4. A janela do servidor mostrará os endereços:

   ```text
   Neste computador    http://localhost:3000
   Na rede             http://IP-DO-SERVIDOR:3000
   ```

5. Deixe essa janela aberta enquanto o sistema estiver em uso.
6. Nos outros computadores, abra o endereço **Na rede** no navegador.

No primeiro uso, quando ainda não há nenhum usuário no banco, o sistema cria
automaticamente o administrador padrão: usuário `admin` e senha `admin123`.
Troque a senha logo após o primeiro acesso. Cada computador tem o seu próprio
banco local em `data\estoque.db` (a pasta `data` não vai para o Git); para levar
usuários e dados para outro computador, use backup e restauração.

### Instalar como serviço do Windows (recomendado)

Para o servidor iniciar automaticamente com o Windows, abra o **PowerShell como
Administrador** na pasta do projeto e execute:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1
```

O script registra a tarefa agendada **Estoque**, libera a porta 3000 no firewall
e inicia o servidor.

### Instalador para clientes (.bat)

O arquivo `instalar-cliente.bat` faz tudo no computador do cliente:

1. Instala o Node.js se não estiver presente.
2. Configura o servidor como tarefa do Windows (inicia com o PC).
3. Libera a porta 3000 no firewall.
4. Verifica a rede (IP, firewall, acesso).
5. Inicia o servidor.

Execute com o botão direito e escolha **Executar como administrador**.

## Acesso pela rede

No servidor: `http://localhost:3000`  
Nos outros computadores: `http://IP-DO-SERVIDOR:3000`

Todos devem estar na mesma rede local. A internet é usada apenas para a
checagem diária de licença do fornecedor; se ela faltar, o sistema continua
funcionando com o último estado conhecido (veja abaixo).

## Licença e bloqueio remoto

O servidor verifica a licença uma vez por dia (e ao iniciar) em um Worker da
Cloudflare. A checagem envia apenas o identificador da instalação e o nome do
computador; nenhum dado de estoque sai do computador.

- **Sem internet**: mantém o último estado conhecido, sem prazo de expiração
  offline. Na primeira execução, considera-se ativo.
- **Em teste**: cada instalação nova recebe um prazo padrão de 14 dias
  (ajustável no painel e por instalação). Enquanto o prazo vale, o sistema
  funciona normalmente.
- **Teste expirado**: ao vencer o prazo sem prorrogação nem liberação, as
  páginas exibem "Sistema desativado" com a mensagem de teste encerrado e a API
  responde 503. A instalação continua checando diariamente para poder ser
  prorrogada, liberada ou removida pelo fornecedor.
- **Bloqueado**: bloqueio manual pelo painel; as páginas exibem a tela "Sistema
  desativado" e a API responde 503 com a mensagem definida pelo fornecedor. O
  servidor continua rodando para poder ser reativado na checagem seguinte.
- **Vitalício**: liberação manual pelo painel (para clientes pagantes). Depois
  que o computador recebe a confirmação de vitalício, as checagens param para
  sempre e o sistema funciona sem internet.
- **Apagar arquivos do sistema**: botão do painel (sem data automática) que
  pede ao cliente, na próxima checagem, a remoção dos arquivos do programa
  (`server.js`, `src`, `public`, `scripts`, `cloudflare` e iniciadores). A pasta
  `data` (banco, backups e logs) é preservada e uma nota `LEIA-ME.txt` explica
  como reinstalar. O pedido pode ser cancelado no painel antes da entrega.
  Instalações vitalícias já confirmadas não checam mais e não recebem o pedido.
- O identificador da instalação fica dentro de `data\estoque.db` (tabela
  `meta`); o último estado fica em `data\licenca.json`.

Painel do fornecedor:
<https://estoque-licenca.nakshimov-estoque.workers.dev/admin>
(o token de acesso não é versionado; guarde-o fora da pasta distribuída aos
clientes).

Variáveis de ambiente opcionais (úteis em testes):

- `ESTOQUE_LICENCA_URL` — sobrescreve o endereço do Worker (`off` ou `0`
  desativa a checagem).
- `ESTOQUE_LICENCA_INTERVALO_SEG` — intervalo entre checagens em segundos
  (padrão `86400`, mínimo `5`).

## Usuários e permissões

O sistema tem três papéis:

- **Administrador** — gerencia tudo: produtos, categorias, usuários, backups,
  auditoria e exclusões.
- **Supervisor** — mesmo acesso do admin para produtos, categorias,
  movimentações, cancelamento, auditoria e backups (criar, baixar, excluir e
  limpar o histórico), mas **não pode** criar, editar, excluir ou alterar senha
  de outros usuários, nem restaurar backups (a restauração é exclusiva do
  administrador).
- **Funcionário** — consulta o estoque e registra entradas, saídas e ajustes de
  inventário.

O banco de dados é criado automaticamente na primeira execução em
`data\estoque.db`.

## Scripts úteis

```powershell
# Verificar rede, tarefa, firewall e backups
powershell -ExecutionPolicy Bypass -File scripts\verificar-rede.ps1

# Restaurar um backup (servidor parado)
node scripts\restaurar-backup.mjs --list
node scripts\restaurar-backup.mjs arquivo-backup.json --yes

# Criar dados de demonstração (apenas em banco vazio)
npm run seed

# Testar a API
npm run test:api
```

## Por que não tem custo

- Servidor HTTP e SQLite vêm embutidos no Node.js.
- Interface feita em HTML, CSS e JavaScript puros, sem frameworks.
- Fontes incluídas no próprio projeto, sem CDN.
- A checagem de licença usa o plano gratuito da Cloudflare (Worker + D1),
  dentro dos limites diários gratuitos.
- Os dados do estoque ficam no computador da empresa.

## Segurança

O sistema roda dentro da rede privada da empresa, com o firewall do Windows
limitado ao perfil **Privado**. O tráfego usa HTTP simples na rede local.
Não exponha a porta 3000 diretamente na internet e não faça redirecionamento de
porta no roteador. Para acesso remoto, use a VPN da empresa ou uma solução de
acesso remoto já aprovada pelo TI.

A checagem de licença sai por HTTPS e envia somente o identificador da
instalação e o nome do computador.

## Estrutura do projeto

```text
server.js                       servidor HTTP, API e eventos em tempo real
src/db.js                       banco SQLite, regras de negócio, backups e retenção
src/logger.js                   log em arquivo com rotação
src/csv.js                      exportação CSV
src/licenca.js                  checagem diária de licença remota
src/remocao.js                  remoção dos arquivos do programa (preserva data/)
cloudflare/licenca/             Worker + D1 do fornecedor (painel de bloqueio)
public/                         interface (HTML, CSS, JavaScript e fontes)
scripts/seed.js                 dados de demonstração
scripts/smoke-test.mjs          teste da API
scripts/restaurar-backup.mjs    valida e restaura um backup
scripts/instalar-servidor.ps1   autoinício + firewall (Windows)
scripts/verificar-rede.ps1      verificação de rede, tarefa, backups e log
instalar-cliente.bat            instalador completo para clientes
iniciar-estoque.cmd             atalho para iniciar manualmente no Windows
data/                           banco de dados, backups e logs (criado automaticamente)
```

## Problemas comuns

- **Outro computador não abre a página**: rode
  `scripts\verificar-rede.ps1`; veja a seção de firewall acima e confirme o IP
  e a rede.
- **Servidor não inicia ou parou sozinho**: veja `data\logs\estoque.log`.
- **“Porta em uso”**: já existe outro programa usando a porta 3000. Feche o
  outro programa ou use outra porta (`$env:PORT=3001; npm start`).
