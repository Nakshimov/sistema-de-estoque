CREATE TABLE IF NOT EXISTS instalacoes (
  id            TEXT PRIMARY KEY,
  nome          TEXT NOT NULL DEFAULT '',
  bloqueado     INTEGER NOT NULL DEFAULT 0,
  mensagem      TEXT NOT NULL DEFAULT '',
  permanente    INTEGER NOT NULL DEFAULT 0,
  liberar_em    INTEGER,
  ultimo_contato INTEGER,
  criado_em     INTEGER NOT NULL,
  atualizado_em INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS config (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

INSERT OR IGNORE INTO config (chave, valor) VALUES ('global_ativo', '1');
INSERT OR IGNORE INTO config (chave, valor) VALUES ('auto_liberar_dias', '14');
INSERT OR IGNORE INTO config (chave, valor) VALUES ('mensagem_bloqueio', 'Sistema desativado. Entre em contato com o fornecedor.');
