// First-write lock and zero-variance attribution, on a real throw-away Postgres (migrations/008).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');

let Embedded = null;
try { Embedded = require('embedded-postgres').default; } catch (e) { /* not installed on the server (dev only) */ }

test('the first confirm wins, later ones are only recorded, and the sources add up', { skip: !Embedded && 'embedded-postgres is not installed', timeout: 180000 }, async () => {
  const { Client } = require('pg');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-')), port = 54000 + Math.floor(Math.random() * 300);
  const pg = new Embedded({ databaseDir: path.join(dir, 'db'), user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await pg.initialise(); await pg.start(); await pg.createDatabase('t');
  const open = async () => { const c = new Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/t` }); await c.connect(); return c; };
  const a = await open(), b = await open();
  try {
    await a.query(`CREATE TABLE orders_master (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), confirmation_status text NOT NULL DEFAULT 'pending', confirmed_at timestamptz, lead_locked_by text, lead_locked_at timestamptz);
      CREATE TABLE order_status_events (id serial PRIMARY KEY, order_id uuid, event_type text, actor text, created_at timestamptz DEFAULT now());
      CREATE TABLE agents (display_name text, role text, is_active boolean DEFAULT true);
      INSERT INTO agents VALUES ('Agent One','agent'), ('Aman','aman')`);
    // one order confirmed before the migration, with no history line: it must still have a source
    await a.query(`INSERT INTO orders_master (confirmation_status, confirmed_at) VALUES ('confirmed', now())`);
    await a.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '008_single_source_confirm.sql'), 'utf8'));

    const make = async () => (await a.query('INSERT INTO orders_master DEFAULT VALUES RETURNING id')).rows[0].id;
    // the same two steps every channel does: lock on the status, then write the history line
    const confirm = async (c, id, actor) => {
      const u = await c.query(`UPDATE orders_master SET confirmation_status='confirmed', confirmed_at=now() WHERE id=$1 AND confirmation_status='pending' RETURNING id`, [id]);
      if (u.rowCount) await c.query(`INSERT INTO order_status_events (order_id, event_type, actor) VALUES ($1,'confirmed',$2)`, [id, actor]);
      else await c.query('SELECT claim_confirm($1,$2)', [id, actor]);
    };
    const one = await make();
    await confirm(a, one, 'ivr_call'); await confirm(b, one, 'whatsapp'); await confirm(b, one, 'Aman');
    assert.equal((await a.query('SELECT confirmed_by FROM orders_master WHERE id=$1', [one])).rows[0].confirmed_by, 'ivr');
    assert.deepEqual((await a.query('SELECT source, outcome FROM confirm_attempts WHERE order_id=$1 ORDER BY id', [one])).rows.map(r => r.source + ' ' + r.outcome),
      ['ivr WINNER', 'whatsapp ALREADY_CONFIRMED', 'aman ALREADY_CONFIRMED']);

    // 20 orders, two channels at the same instant: exactly one winner each
    const ids = []; for (let i = 0; i < 20; i++) ids.push(await make());
    for (const id of ids) await Promise.all([confirm(a, id, 'whatsapp'), confirm(b, id, 'Agent One')]);
    const w = await a.query(`SELECT order_id, COUNT(*)::int n FROM confirm_attempts WHERE outcome='WINNER' AND order_id = ANY($1) GROUP BY 1`, [ids]);
    assert.equal(w.rowCount, 20); assert.ok(w.rows.every(r => r.n === 1));

    const sum = (await a.query(`SELECT (SELECT COUNT(*) FROM orders_master WHERE confirmation_status='confirmed')::int total,
      (SELECT COUNT(*) FROM orders_master WHERE confirmation_status='confirmed' AND confirmed_by IN ('whatsapp','ivr','call_centre','aman','other_manual'))::int by_source`)).rows[0];
    assert.equal(sum.total, 22); assert.equal(sum.by_source, 22);
  } finally { await a.end(); await b.end(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
