/* Synchronous subset of Node fs, stored in the Durable Object's SQLite database.
 * Only what server/*.js uses. Lock folders and *.tmp files live in memory: one Durable Object runs one request at a time. */
'use strict';
const CHUNK = 1024 * 1024; /* SQLite rows are limited to 2 MB */
let sql = null, mem = new Map(), locks = new Set();
function init(s) {
  sql = s; mem = new Map(); locks = new Set();
  sql.exec('CREATE TABLE IF NOT EXISTS f (p TEXT PRIMARY KEY, dir INTEGER, m REAL) WITHOUT ROWID');
  sql.exec('CREATE TABLE IF NOT EXISTS c (p TEXT, i INTEGER, b BLOB, PRIMARY KEY (p, i))');
}
function err(code, p) { const e = new Error(code + ': ' + p); e.code = code; return e; }
const isTmp = function (p) { return /\.tmp$/.test(p); }, isLock = function (p) { return /\.lock$/.test(p); };
function row(p) { return sql.exec('SELECT dir, m FROM f WHERE p = ?', p).toArray()[0] || null; }
function dropFile(p) { sql.exec('DELETE FROM c WHERE p = ?', p); sql.exec('DELETE FROM f WHERE p = ?', p); }
function put(p, buf) {
  sql.exec('DELETE FROM c WHERE p = ?', p);
  for (let i = 0, o = 0; o < buf.length; i++, o += CHUNK) sql.exec('INSERT INTO c (p, i, b) VALUES (?, ?, ?)', p, i, new Uint8Array(buf.subarray(o, o + CHUNK)));
  sql.exec('INSERT OR REPLACE INTO f (p, dir, m) VALUES (?, 0, ?)', p, Date.now());
}
function readBuf(p) {
  if (isTmp(p)) { if (!mem.has(p)) throw err('ENOENT', p); return mem.get(p); }
  const r = row(p); if (!r || r.dir) throw err('ENOENT', p);
  return Buffer.concat(sql.exec('SELECT b FROM c WHERE p = ? ORDER BY i', p).toArray().map(function (x) { return Buffer.from(x.b); }));
}
const toBuf = function (d) { return Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8'); };
module.exports = {
  init: init,
  clearLocks: function () { locks.clear(); mem.clear(); },
  existsSync: function (p) { return isLock(p) ? locks.has(p) : isTmp(p) ? mem.has(p) : !!row(p); },
  readFileSync: function (p, enc) { const b = readBuf(p); return enc ? b.toString(enc) : b; },
  writeFileSync: function (p, d) { if (isTmp(p)) mem.set(p, toBuf(d)); else put(p, toBuf(d)); },
  appendFileSync: function (p, d) { /* only the last chunk is rewritten, so a growing audit log stays cheap */
    d = toBuf(d); if (!row(p)) return put(p, d);
    const l = sql.exec('SELECT i, b FROM c WHERE p = ? ORDER BY i DESC LIMIT 1', p).toArray()[0];
    let i = l ? l.i : 0, b = l ? Buffer.concat([Buffer.from(l.b), d]) : d;
    for (; b.length; i++, b = b.subarray(CHUNK)) sql.exec('INSERT OR REPLACE INTO c (p, i, b) VALUES (?, ?, ?)', p, i, new Uint8Array(b.subarray(0, CHUNK)));
    sql.exec('UPDATE f SET m = ? WHERE p = ?', Date.now(), p);
  },
  renameSync: function (a, b) { const d = readBuf(a); put(b, d); if (isTmp(a)) mem.delete(a); else dropFile(a); },
  unlinkSync: function (p) { if (isTmp(p)) { if (!mem.delete(p)) throw err('ENOENT', p); return; } if (!row(p)) throw err('ENOENT', p); dropFile(p); },
  mkdirSync: function (p, o) {
    if (isLock(p)) { if (locks.has(p)) throw err('EEXIST', p); locks.add(p); return; }
    const parts = p.split('/').filter(Boolean); let cur = '';
    if (row(p)) { if (o && o.recursive) return; throw err('EEXIST', p); }
    parts.forEach(function (x) { cur += '/' + x; if (!row(cur)) sql.exec('INSERT INTO f (p, dir, m) VALUES (?, 1, ?)', cur, Date.now()); });
  },
  rmdirSync: function (p) { if (isLock(p)) { if (!locks.delete(p)) throw err('ENOENT', p); return; } if (!row(p)) throw err('ENOENT', p); dropFile(p); },
  readdirSync: function (p) {
    if (!row(p)) throw err('ENOENT', p);
    const pre = p.replace(/\/+$/, '') + '/';
    return sql.exec('SELECT p FROM f WHERE p > ? AND p < ?', pre, pre + '\u{10FFFF}').toArray().map(function (r) { return r.p.slice(pre.length); }).filter(function (n) { return n && n.indexOf('/') < 0; });
  },
  statSync: function (p) { if (isLock(p)) { if (!locks.has(p)) throw err('ENOENT', p); return { mtimeMs: Date.now() }; } const r = row(p); if (!r) throw err('ENOENT', p); return { mtimeMs: r.m }; },
  utimesSync: function (p, a, m) { if (!row(p)) throw err('ENOENT', p); sql.exec('UPDATE f SET m = ? WHERE p = ?', +new Date(m), p); }
};
