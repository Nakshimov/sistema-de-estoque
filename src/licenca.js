'use strict';

/* Licença remota: o servidor pergunta periodicamente ao Worker da Cloudflare
   se esta instalação está ativa. Se a resposta for "ativo: false" (bloqueio
   manual ou período de teste vencido), o acesso ao sistema é suspenso, mas os
   dados não são alterados. Quando o Worker marca a instalação como vitalícia
   ("permanente: true"), as checagens param e o sistema segue funcionando para
   sempre, sem internet.

   Quando o Worker responde "remover: true" (botão do fornecedor no painel),
   o servidor agenda a remoção dos arquivos do programa (preservando data/ com
   banco, backups e logs) e encerra; um processo Node auxiliar apaga os
   arquivos depois que este processo termina.

   Sem internet (ou se o Worker não responder), mantém o último estado salvo
   em data/licenca.json (gravação atômica); não existe prazo de expiração
   offline. O endereço pode ser sobrescrito por ESTOQUE_LICENCA_URL; se for a
   raiz do Worker, "/status" é acrescentado automaticamente. */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const store = require('./db');
const log = require('./logger');
const remocao = require('./remocao');

const URL_PADRAO = 'https://estoque-licenca.nakshimov-estoque.workers.dev/status';
const INTERVALO_PADRAO_SEG = 24 * 60 * 60; // 1 dia (mais uma checagem ao iniciar)
const INTERVALO_MINIMO_SEG = 5;
const INTERVALO_MAXIMO_SEG = 3650 * 24 * 60 * 60; // alinhado ao máximo do painel
const MAX_TIMEOUT_MS = 2 ** 31 - 1; // limite seguro de setTimeout no Node
const MENSAGEM_PADRAO = 'Sistema desativado. Entre em contato com o fornecedor.';
const META_ID = store.LICENCA_META_KEY || 'licenca_instalacao_id';
const ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;
const DATA_DIR = path.dirname(store.DB_PATH);
const STATE_FILE = path.join(DATA_DIR, 'licenca.json');

const estado = {
  id: '',
  bloqueado: false,
  mensagem: '',
  permanente: false,
  ultimaVerificacao: null,
  ultimoSucesso: null,
};

let temporizador = null;
let proximaChecagem = 0;
let verificando = false;
let removendo = false;
let iniciado = false;
const ouvintes = [];

function urlServidor() {
  const valor = process.env.ESTOQUE_LICENCA_URL;
  if (valor !== undefined) {
    const texto = String(valor).trim();
    if (!texto || texto.toLowerCase() === 'off' || texto === '0') return '';
    return texto;
  }
  return URL_PADRAO;
}

function intervaloMs() {
  const segundos = Number(process.env.ESTOQUE_LICENCA_INTERVALO_SEG);
  if (Number.isFinite(segundos) && segundos >= INTERVALO_MINIMO_SEG) {
    return Math.floor(Math.min(segundos, INTERVALO_MAXIMO_SEG)) * 1000;
  }
  return INTERVALO_PADRAO_SEG * 1000;
}

function estadoAtual() {
  return { ...estado };
}

function idInstalacao() {
  if (estado.id) return estado.id;
  let id = '';
  try {
    id = store.metaGet(META_ID) || '';
  } catch {
    id = '';
  }
  if (!ID_RE.test(id)) {
    id = crypto.randomBytes(6).toString('hex');
    try {
      store.metaSet(META_ID, id);
    } catch (error) {
      log.error('[licenca] falha ao salvar o ID da instalação:', error.message);
    }
  }
  estado.id = id;
  return id;
}

function salvar() {
  const tempPath = `${STATE_FILE}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(tempPath, `${JSON.stringify(estado, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(tempPath, STATE_FILE);
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      fs.rmSync(STATE_FILE, { force: true });
      fs.renameSync(tempPath, STATE_FILE);
    }
  } catch (error) {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* ignora */ }
    log.error('[licenca] falha ao gravar estado da licença:', error.message);
  }
}

function carregar() {
  estado.id = idInstalacao();
  estado.bloqueado = false;
  estado.mensagem = '';
  estado.permanente = false;
  estado.ultimaVerificacao = null;
  estado.ultimoSucesso = null;
  let texto = null;
  try {
    texto = fs.readFileSync(STATE_FILE, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      log.warn(`[licenca] não foi possível ler o estado salvo (${error.message}); usando o padrão.`);
    }
  }
  if (texto) {
    try {
      const salvo = JSON.parse(texto);
      if (salvo && salvo.id === estado.id) {
        estado.bloqueado = salvo.bloqueado === true;
        estado.mensagem = typeof salvo.mensagem === 'string' ? salvo.mensagem : '';
        estado.permanente = salvo.permanente === true;
        estado.ultimaVerificacao = typeof salvo.ultimaVerificacao === 'string' ? salvo.ultimaVerificacao : null;
        estado.ultimoSucesso = typeof salvo.ultimoSucesso === 'string' ? salvo.ultimoSucesso : null;
      }
    } catch {
      log.warn('[licenca] estado salvo inválido; usando o padrão (ativo).');
    }
  }
  if (estado.permanente) estado.bloqueado = false;
}

function notificar() {
  const snapshot = estadoAtual();
  for (const ouvinte of ouvintes) {
    try {
      ouvinte(snapshot);
    } catch {
      /* nunca deixa um ouvinte derrubar a checagem */
    }
  }
}

function pararTimer() {
  if (temporizador) {
    clearTimeout(temporizador);
    temporizador = null;
  }
}

/* setTimeout em etapas: intervalos maiores que ~24,8 dias estourariam o
   limite de 32 bits do Node (e disparariam a cada 1 ms). */
function agendarPasso() {
  if (estado.permanente) return;
  const restante = Math.max(0, proximaChecagem - Date.now());
  const passo = Math.min(restante, MAX_TIMEOUT_MS);
  temporizador = setTimeout(() => {
    temporizador = null;
    if (estado.permanente) return;
    if (Date.now() < proximaChecagem) {
      agendarPasso();
      return;
    }
    verificar().finally(() => {
      if (!estado.permanente) agendar();
    });
  }, passo);
  temporizador.unref();
}

function agendar(intervalo = intervaloMs()) {
  pararTimer();
  if (estado.permanente) return;
  proximaChecagem = Date.now() + intervalo;
  agendarPasso();
}

async function verificar() {
  if (verificando || estado.permanente || removendo) return;
  const base = urlServidor();
  if (!base) return;
  verificando = true;
  try {
    if (!estado.id) idInstalacao();
    const url = new URL(base);
    if (url.pathname === '/' || url.pathname === '') url.pathname = '/status';
    url.searchParams.set('id', estado.id);
    url.searchParams.set('nome', os.hostname());
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': `estoque-licenca/${estado.id}`,
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const dados = await response.json();
    if (!dados || typeof dados.ativo !== 'boolean') {
      throw new Error('resposta inválida do servidor de licença');
    }

    if (dados.remover === true) {
      removendo = true;
      try {
        remocao.agendarRemocao({
          onError: (error) => log.error('[licenca] falha no processo de remoção:', error.message),
        });
        log.warn('[licenca] remoção dos arquivos do sistema solicitada pelo fornecedor; os dados serão mantidos. Encerrando o servidor.');
        setTimeout(() => process.exit(0), 800);
      } catch (error) {
        removendo = false;
        log.error('[licenca] não foi possível agendar a remoção dos arquivos do sistema:', error.message);
      }
      return;
    }

    const agora = new Date().toISOString();
    const estavaBloqueado = estado.bloqueado;
    const mensagemAnterior = estado.mensagem;
    const eraPermanente = estado.permanente;

    estado.bloqueado = dados.ativo === false;
    estado.mensagem = estado.bloqueado
      ? (typeof dados.mensagem === 'string' && dados.mensagem.trim() ? dados.mensagem.trim() : MENSAGEM_PADRAO)
      : '';
    estado.permanente = dados.ativo === true && dados.permanente === true;
    estado.ultimaVerificacao = agora;
    estado.ultimoSucesso = agora;
    salvar();

    if (estado.bloqueado !== estavaBloqueado) {
      if (estado.bloqueado) {
        log.warn(`[licenca] instalação bloqueada remotamente: ${estado.mensagem}`);
      } else {
        log.info('[licenca] instalação liberada remotamente.');
      }
    }

    if (estado.permanente && !eraPermanente) {
      log.info('[licenca] licença vitalícia confirmada; checagens remotas encerradas.');
      pararTimer();
    }

    if (
      estado.bloqueado !== estavaBloqueado
      || estado.mensagem !== mensagemAnterior
      || estado.permanente !== eraPermanente
    ) {
      notificar();
    }
  } catch (error) {
    log.warn(`[licenca] não foi possível verificar a licença (${error.message}); mantendo o último estado.`);
  } finally {
    verificando = false;
  }
}

function iniciar() {
  if (iniciado) return;
  iniciado = true;
  carregar();
  const base = urlServidor();

  if (estado.permanente) {
    log.info(`[licenca] ID da instalação: ${estado.id} · licença vitalícia (sem checagens remotas)`);
    return;
  }
  if (!base) {
    // Com a checagem remota desativada, um bloqueio salvo de uma verificação
    // anterior não pode deixar o sistema travado para sempre.
    const estavaBloqueado = estado.bloqueado;
    estado.bloqueado = false;
    estado.mensagem = '';
    log.info(`[licenca] ID da instalação: ${estado.id} · checagem remota desativada`);
    if (estavaBloqueado) {
      log.warn('[licenca] bloqueio salvo ignorado porque a checagem remota está desativada.');
      notificar();
    }
    return;
  }

  log.info(`[licenca] ID da instalação: ${estado.id}`);
  if (estado.bloqueado) {
    log.warn(`[licenca] instalação bloqueada (estado salvo): ${estado.mensagem || MENSAGEM_PADRAO}`);
  }
  verificar().finally(() => {
    if (!estado.permanente) agendar();
  });
}

function aoMudar(ouvinte) {
  if (typeof ouvinte === 'function') ouvintes.push(ouvinte);
}

function estaBloqueado() {
  return estado.bloqueado === true && !estado.permanente;
}

function mensagem() {
  return estado.mensagem || MENSAGEM_PADRAO;
}

function ehPermanente() {
  return estado.permanente === true;
}

module.exports = {
  iniciar,
  aoMudar,
  verificar,
  estadoAtual,
  idInstalacao,
  estaBloqueado,
  mensagem,
  ehPermanente,
};
