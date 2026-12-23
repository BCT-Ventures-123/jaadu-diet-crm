// lib/pgSsl.js - SSL is about whether the connection leaves the machine, not
// about NODE_ENV. Got this wrong on the first boot in Google Cloud: Postgres
// refused the handshake with "The server does not support SSL connections"
// because the app reaches it over a Unix socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sslFor } = require('../lib/pgSsl');

const PROD = { NODE_ENV: 'production' };

test('pgSsl: a local database needs no SSL, even in production', () => {
  assert.equal(sslFor('postgres:///jaadu?host=/var/run/postgresql', PROD), false);
  assert.equal(sslFor('postgresql:///jaadu?host=/var/run/postgresql', PROD), false);
  assert.equal(sslFor('postgres:///jaadu?host=%2Fvar%2Frun%2Fpostgresql', PROD), false);
  assert.equal(sslFor('postgres://u:p@localhost:5432/jaadu', PROD), false);
  assert.equal(sslFor('postgres://u:p@127.0.0.1:5432/jaadu', PROD), false);
});

test('pgSsl: a remote database still gets SSL, exactly as on Railway', () => {
  assert.deepEqual(sslFor('postgres://u:p@containers-us-west.railway.app:7432/railway', PROD), { rejectUnauthorized: false });
  assert.deepEqual(sslFor('postgres://u:p@34.93.54.128:5432/jaadu', PROD), { rejectUnauthorized: false });
  // a host that merely CONTAINS localhost is not local
  assert.deepEqual(sslFor('postgres://u:p@localhost.example.com:5432/db', PROD), { rejectUnauthorized: false });
});

test('pgSsl: outside production nothing uses SSL', () => {
  assert.equal(sslFor('postgres://u:p@remote.example.com/db', {}), false);
  assert.equal(sslFor('postgres://u:p@remote.example.com/db', { NODE_ENV: 'test' }), false);
});

test('pgSsl: falls back to DATABASE_URL, and an empty one is not treated as local', () => {
  assert.equal(sslFor(undefined, { NODE_ENV: 'production', DATABASE_URL: 'postgres:///jaadu?host=/var/run/postgresql' }), false);
  assert.deepEqual(sslFor(undefined, { NODE_ENV: 'production', DATABASE_URL: 'postgres://u:p@db.example.com/x' }), { rejectUnauthorized: false });
});

test('guard: nothing still decides SSL from NODE_ENV alone', () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = ['server.js', 'cron_jobs.js', 'migrate.js', 'setup_db.js']
    .concat(fs.readdirSync(path.join(root, 'scripts')).filter(f => f.endsWith('.js')).map(f => 'scripts/' + f));
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/NODE_ENV === .production. \? \{ rejectUnauthorized/.test(src),
      f + ' still forces SSL from NODE_ENV: it will fail against a local socket');
  }
});
