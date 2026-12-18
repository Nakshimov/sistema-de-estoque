# Licença remota (Cloudflare Worker + D1)

Worker que atende o servidor do cliente em `GET /status?id=...&nome=...` e
oferece o painel administrativo em `/admin`. Usa somente recursos gratuitos da
Cloudflare (Workers Free + D1 Free).

## Endpoints

- `GET /status?id=<id>&nome=<hostname>` — o servidor do cliente chama ao iniciar
  e uma vez por dia. Resposta: `{ ativo, mensagem, permanente }`.
- `GET|POST /admin` — painel do fornecedor (login por token, cookie HttpOnly).
  Também aceita `GET /admin?token=<ADMIN_TOKEN>` para entrar direto.
- `GET /health` — verificação simples.

## Regras

- Tabela `instalacoes`: `bloqueado`, `permanente`, `liberar_em`, `ultimo_contato`.
- Tabela `config`: `global_ativo` (`1`/`0`), `mensagem_bloqueio` e
  `auto_liberar_dias` (padrão **14** dias).
- Instalação nova recebe `liberar_em = agora + auto_liberar_dias`. Quando o
  prazo vence e ela não está bloqueada, o próximo `/status` devolve
  `permanente: true`; o cliente para de checar para sempre.
- Bloquear não apaga `liberar_em`: enquanto bloqueada a liberação automática
  não dispara; se for desbloqueada antes do prazo, ele continua valendo (se o
  prazo já tiver vencido, a próxima checagem libera; use "Definir prazo" para
  dar um novo prazo).
- Em instalações vitalícias o painel não oferece "Bloquear", apenas "Cancelar
  vitalício", que só tem efeito antes de o cliente receber `permanente: true`;
  depois disso não há como bloquear remotamente.

## Publicar / atualizar

Requisitos: CLI `cf` autenticada (`cf auth login`) e o banco D1 criado.

```powershell
cd cloudflare\licenca
npm install

# 1) criar o banco (se ainda não existir)
cf d1 create --name estoque-licenca-db

# 2) aplicar o schema (veja o ID com: cf d1 list)
$sql = Get-Content schema.sql -Raw
$body = @{ sql = $sql } | ConvertTo-Json -Compress
cf d1 query <DATABASE_ID> --body $body

# 3) publicar (o binding DB está em cloudflare.config.ts)
#    Para definir/trocar o segredo ADMIN_TOKEN sem colocá-lo em arquivo versionado:
'{"ADMIN_TOKEN":"<token-forte>"}' | Set-Content "$env:TEMP\estoque-secrets.json" -NoNewline
cf deploy --secrets-file "$env:TEMP\estoque-secrets.json"
Remove-Item "$env:TEMP\estoque-secrets.json"
```

O Worker é publicado em
`https://estoque-licenca.nakshimov-estoque.workers.dev` (endereço usado por
padrão em `src/licenca.js`; pode ser sobrescrito com `ESTOQUE_LICENCA_URL`).

Nunca versione o token do admin nem o deixe dentro da pasta copiada para os
computadores dos clientes. Para trocar o token, publique de novo com outro
valor em `ADMIN_TOKEN`.
