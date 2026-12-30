// One rule for every calling and messaging queue: a phone on the manual blacklist (Admin > Do-not-call) is never offered. Do-not-call flags are checked by each queue already.
const digits = (c) => `RIGHT(REGEXP_REPLACE(COALESCE(${c}, ''), '[^0-9]', '', 'g'), 10)`;
const notBlacklisted = (alias = 'o') => `NOT EXISTS (SELECT 1 FROM risk_customers_blacklist bl WHERE ${digits('bl.phone')} = ${digits(alias + '.customer_phone')})`;
module.exports = { notBlacklisted };
