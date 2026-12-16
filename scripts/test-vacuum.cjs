'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'estoque.db'));
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const out = path.join(__dirname, '..', 'data', 'backups-test.db');
if (fs.existsSync(out)) fs.unlinkSync(out);
db.prepare("VACUUM INTO ?").run(out);
console.log('criado:', fs.statSync(out).size, 'bytes');
const t = new DatabaseSync(out);
console.log('tabelas no backup:', t.prepare("SELECT count(*) AS c FROM sqlite_master WHERE type='table'").get().c);
console.log('movements no backup:', t.prepare('SELECT COUNT(*) AS c FROM movements').get().c);
t.close();
fs.unlinkSync(out);
console.log('ok');