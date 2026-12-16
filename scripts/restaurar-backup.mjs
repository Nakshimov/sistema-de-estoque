'use strict';

/* Restaura um backup do estoque (formato JSON legível ou SQLite antigo).
   Uso:
     node scripts/restaurar-backup.mjs --list
     node scripts/restaurar-backup.mjs manual-20261216-083453.json --yes
     node scripts/restaurar-backup.mjs "D:\backups\weekly-20261216-090000.json" --data-dir "C:\estoque\data" --yes
     node scripts/restaurar-backup.mjs antigo.db --yes
*/

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output, env, argv } from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const BACKUP_FILE_RE = /^(manual|auto|weekly)-\d{8}-\d{6}\.(json|db)$/;

function printHelp() {
  console.log(`
  Restaurar backup do Estoque

  Uso:
    node scripts/restaurar-backup.mjs --list [--data-dir <pasta>]
    node scripts/restaurar-backup.mjs <arquivo-ou-nome> [--yes] [--force] [--data-dir <pasta>]

  Opcoes:
    --list             Lista os backups disponiveis em data/backups
    --yes, -y          Restaura sem pedir confirmacao
    --force            Nao verifica se ha servidor rodando na porta (use com cuidado)
    --data-dir <pasta> Pasta de dados (padrao: ESTOQUE_DATA_DIR ou data do projeto)

  Formatos aceitos:
    - .json  Backups novos, legiveis (podem ser abertos em qualquer editor de texto)
    - .db    Backups SQLite antigos

  O nome do backup pode ser apenas o arquivo (ex.: weekly-20261216-090000.json)
  ou um caminho completo, inclusive de uma copia externa em pendrive/rede.
  Antes de substituir os dados, o script valida o backup e guarda uma copia do
  estado atual em data/estoque-antes-restauracao-<data-hora>.json.
`);
}

function parseArgs(args) {
  const parsed = { _: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--yes' || arg === '-y') parsed.yes = true;
    else if (arg === '--force') parsed.force = true;
    else if (arg === '--list') parsed.list = true;
    else if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg === '--data-dir') {
      parsed.dataDir = args[index + 1];
      index += 1;
      if (!parsed.dataDir) throw new Error('Informe a pasta depois de --data-dir.');
    } else if (arg.startsWith('--data-dir=')) {
      parsed.dataDir = arg.slice('--data-dir='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Opcao desconhecida: ${arg}`);
    } else {
      parsed._.push(arg);
    }
  }
  return parsed;
}

async function somethingIsListening(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/me`, {
      signal: AbortSignal.timeout(1200),
    });
    await response.body?.cancel?.().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function listFiles(backupsDir) {
  if (!fs.existsSync(backupsDir)) {
    console.log(`Nenhuma pasta de backups em ${backupsDir}`);
    return;
  }
  const files = fs.readdirSync(backupsDir)
    .filter((name) => BACKUP_FILE_RE.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(backupsDir, name));
      return { name, size: stat.size, modified: stat.mtime };
    })
    .sort((a, b) => b.modified - a.modified);
  if (!files.length) {
    console.log(`Nenhum backup encontrado em ${backupsDir}`);
    return;
  }
  console.log(`\n  Backups em ${backupsDir}\n`);
  for (const file of files) {
    const type = file.name.endsWith('.json') ? 'JSON' : 'SQLite (antigo)';
    console.log(`  ${file.name}  ${(file.size / 1024).toFixed(1)} KB  ${file.modified.toLocaleString('pt-BR')}  [${type}]`);
  }
  console.log('');
}

async function main() {
  let args;
  try {
    args = parseArgs(argv.slice(2));
  } catch (error) {
    console.error(`\n  ERRO: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    printHelp();
    return;
  }

  const dataDir = path.resolve(args.dataDir || env.ESTOQUE_DATA_DIR || path.join(ROOT, 'data'));
  const backupsDir = path.join(dataDir, 'backups');

  if (args.list) {
    listFiles(backupsDir);
    return;
  }

  const sourceArg = args._[0];
  if (!sourceArg) {
    console.error('\n  ERRO: informe o arquivo de backup. Use --list para ver os disponiveis.\n');
    printHelp();
    process.exitCode = 2;
    return;
  }

  const candidates = [path.resolve(sourceArg), path.join(backupsDir, sourceArg)];
  const sourcePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!sourcePath) {
    throw new Error(`Backup nao encontrado: ${sourceArg}`);
  }

  const port = Number(env.PORT || 3000);
  if (!args.force && await somethingIsListening(port)) {
    throw new Error(
      `Pare o servidor antes de restaurar (ha algo escutando na porta ${port}). `
      + 'Feche a janela do servidor ou pare a Tarefa Agendada "Estoque" e tente novamente.'
    );
  }

  const target = path.join(dataDir, 'estoque.db');
  const backupResolved = path.resolve(sourcePath);
  const targetResolved = path.resolve(target);
  if (backupResolved.toLowerCase() === targetResolved.toLowerCase()) {
    throw new Error('O arquivo escolhido ja e o banco em uso.');
  }
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const hadDatabase = fs.existsSync(target);

  // O mesmo modulo usado pelo servidor valida e restaura (JSON novo ou .db antigo).
  env.ESTOQUE_DATA_DIR = dataDir;
  const store = require(path.join(ROOT, 'src', 'db.js'));
  try {
    const info = store.inspectBackupFile(sourcePath);
    const type = info.format === 'sqlite' ? 'SQLite (backup antigo)' : 'JSON (formato novo)';
    console.log('');
    console.log(`  Backup selecionado: ${path.basename(sourcePath)}`);
    console.log(`  Formato: ${type}`);
    console.log(`  Criado em: ${new Date(info.createdAt).toLocaleString('pt-BR')}`);
    console.log(`  Conteudo: ${info.counts.users} usuario(s), ${info.counts.categories} categoria(s), `
      + `${info.counts.products} produto(s), ${info.counts.movements} movimentacao(oes)`);

    if (!args.yes) {
      if (!input.isTTY) {
        throw new Error('Confirmacao necessaria em terminal interativo. Use --yes para restaurar sem perguntar.');
      }
      const rl = readline.createInterface({ input, output });
      const answer = await rl.question(
        '\n  Isto substitui TODOS os dados atuais pelos do backup. Digite SIM para confirmar: '
      );
      rl.close();
      if (!['sim', 's', 'yes', 'y'].includes(answer.trim().toLowerCase())) {
        console.log('Restauracao cancelada.');
        return;
      }
    }

    const result = store.restoreBackupFile(sourcePath, { safety: hadDatabase });
    console.log('');
    console.log('  Backup restaurado com sucesso.');
    console.log(`  Origem              ${sourcePath}`);
    console.log(`  Banco atual         ${target}`);
    console.log(`  Restaurado          ${result.restored.users} usuario(s), ${result.restored.categories} categoria(s), `
      + `${result.restored.products} produto(s), ${result.restored.movements} movimentacao(oes)`);
    if (result.safetyBackup) {
      console.log(`  Copia do anterior   ${result.safetyBackup.path}`);
    }
    console.log('');
    console.log('  Inicie o servidor novamente (iniciar-estoque.cmd ou Tarefa Agendada "Estoque").');
    console.log('  Todas as sessoes foram encerradas; sera necessario fazer login de novo.');
    console.log('');
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error(`\n  ERRO: ${error.message}\n`);
  process.exitCode = 1;
});
