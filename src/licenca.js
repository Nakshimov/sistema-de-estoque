'use strict';

/* Licença remota: o servidor pergunta periodicamente ao Worker da Cloudflare
   se esta instalação está ativa. Se a resposta for "ativo: false", o acesso
   ao sistema é suspenso (os dados não são alterados). Quando o Worker marca a
   instalação como vitalícia ("permanente: true"), as checagens param e o
   sistema segue funcionando para sempre, sem internet.

   Sem internet (ou se o Worker não responder), mantém o último estado salvo
   em data/licenca.json; não existe prazo de expiração offline. */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const store = require('./db');
const log = require('./logger');

const URL_PADRAO = 'https://estoque-licenca.nakshimov-estoque.workers.dev/status';
const INTERVALO_PADRAO_SEG = 24 * 60 * 60; // 1 dia (mais uma checagem ao iniciar)
const INTERVALO_MINIMO_SEG = 5;
const MENSAGEM_PADRAO = 'Sistema desativado. Entre em contato com o fornecedor.';
const META_ID = store.LICENCA_META_KEY || 'licenca_instalacao_id';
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
let verificando = false;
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
    return Math.floor(segundos) * 1000;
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
  if (!id) {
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
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(estado, null, 2), 'utf8');
  } catch (error) {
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
  try {
    const salvo = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (salvo && salvo.id === estado.id) {
      estado.bloqueado = salvo.bloqueado === true;
      estado.mensagem = typeof salvo.mensagem === 'string' ? salvo.mensagem : '';
      estado.permanente = salvo.permanente === true;
      estado.ultimaVerificacao = salvo.ultimaVerificacao || null;
      estado.ultimoSucesso = salvo.ultimoSucesso || null;
    }
  } catch {
    /* primeira execução ou arquivo inválido: começa liberado */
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
    clearInterval(temporizador);
    temporizador = null;
  }
}

async function verificar() {
  if (verificando || estado.permanente) return;
  const base = urlServidor();
  if (!base) return;
  verificando = true;
  try {
    const url = new URL(base);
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

    const agora = new Date().toISOString();
    const estavaBloqueado = estado.bloqueado;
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
      notificar();
    }

    if (estado.permanente && !eraPermanente) {
      log.info('[licenca] licença vitalícia confirmada; checagens remotas encerradas.');
      pararTimer();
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
    log.info(`[licenca] ID da instalação: ${estado.id} · checagem remota desativada`);
    return;
  }

  log.info(`[licenca] ID da instalação: ${estado.id}`);
  if (estado.bloqueado) {
    log.warn(`[licenca] instalação bloqueada (estado salvo): ${estado.mensagem || MENSAGEM_PADRAO}`);
  }
  verificar();
  temporizador = setInterval(verificar, intervaloMs());
  temporizador.unref();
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
