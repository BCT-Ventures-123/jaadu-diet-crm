// The five sources an order can be credited to (migrations/008). The database decides the winner; this only reports late tries.
const SOURCES = ['whatsapp', 'ivr', 'call_centre', 'aman', 'other_manual'];

// A confirm that arrived after the order was already confirmed: record it. Never breaks the caller.
async function lateConfirm(db, orderId, actor) {
  try { await db('SELECT claim_confirm($1, $2)', [orderId, actor]); }
  catch (e) { console.error('[confirm] could not record a late confirm:', e.message); }
}

module.exports = { SOURCES, lateConfirm };
