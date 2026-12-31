'use strict';

/* Remoção remota dos arquivos do sistema (programa), preservando os dados.
   O servidor de licença pode pedir, pelo endpoint /status, que o cliente
   remova o programa (server.js, src, public etc.). Banco, backups e logs em
   data/ nunca entram na lista de remoção. Como o Windows não apaga arquivos
   em uso, um processo Node auxiliar destacado espera este processo encerrar
   e só então remove os itens permitidos. */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ARQUIVOS = [
  'server.js',
  'package.json',
  'package-lock.json',
  'README.md',
  'iniciar-estoque.cmd',
  'instalar-cliente.bat',
  'executar-servidor-tarefa.cmd',
];

const PASTAS = ['public', 'src', 'scripts', 'cloudflare'];
const NOTA = 'LEIA-ME.txt';

const TEXTO_NOTA = [
  'O sistema de estoque foi removido deste computador pelo fornecedor.',
  '',
  'Os seus dados foram preservados na pasta "data" (banco de dados, backups e histórico).',
  'Para voltar a usar o sistema, baixe a versão atual, extraia nesta mesma pasta e',
  'inicie normalmente: seus dados continuarão disponíveis.',
  '',
].join('\r\n');

function raizDoSistema() {
  return path.resolve(__dirname, '..');
}

/** Valida que a pasta é mesmo uma instalação do Estoque antes de remover algo. */
function validarRaiz(root) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new Error('Pasta do sistema inválida.');
  }
  const resolvida = path.resolve(root);
  const parsed = path.parse(resolvida);
  if (resolvida === parsed.root) {
    throw new Error('Recusado: a raiz do sistema é a raiz do disco.');
  }
  const serverPath = path.join(resolvida, 'server.js');
  const packagePath = path.join(resolvida, 'package.json');
  if (!fs.existsSync(serverPath) || !fs.existsSync(packagePath)) {
    throw new Error('Recusado: a pasta não parece ser a instalação do Estoque.');
  }
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  } catch {
    pkg = null;
  }
  if (!pkg || pkg.name !== 'estoque') {
    throw new Error('Recusado: package.json não corresponde ao Estoque.');
  }
  return resolvida;
}

function scriptFilho(root, parentPid) {
  const cfg = {
    root,
    parentPid,
    arquivos: ARQUIVOS,
    pastas: PASTAS,
    nota: NOTA,
    textoNota: TEXTO_NOTA,
  };
  return `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cfg = ${JSON.stringify(cfg)};
function vivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}
function remover(alvo) {
  try {
    fs.rmSync(alvo, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
  } catch {
    /* tenta o próximo item; o processo principal já foi encerrado */
  }
}
function executar() {
  for (const nome of cfg.pastas) remover(path.join(cfg.root, nome));
  for (const nome of cfg.arquivos) remover(path.join(cfg.root, nome));
  try {
    fs.writeFileSync(path.join(cfg.root, cfg.nota), cfg.textoNota, 'utf8');
  } catch {
    /* se não for possível escrever a nota, os dados continuam preservados */
  }
}
function esperar() {
  if (vivo(cfg.parentPid)) {
    setTimeout(esperar, 400);
    return;
  }
  setTimeout(executar, 500);
}
esperar();
`;
}

/**
 * Agenda a remoção dos arquivos do programa depois que o processo principal
 * (parentPid) encerrar. Retorna o processo auxiliar já destacado.
 */
function agendarRemocao({ root = raizDoSistema(), parentPid = process.pid, onError = null } = {}) {
  const raiz = validarRaiz(root);
  const pid = Number(parentPid);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error('Processo inválido para aguardar.');
  }
  const script = scriptFilho(raiz, pid);
  const filho = spawn(process.execPath, ['-e', script], {
    cwd: os.tmpdir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  filho.on('error', (error) => {
    if (typeof onError === 'function') onError(error);
  });
  filho.unref();
  return filho;
}

module.exports = {
  ARQUIVOS,
  PASTAS,
  NOTA,
  TEXTO_NOTA,
  raizDoSistema,
  validarRaiz,
  agendarRemocao,
};
