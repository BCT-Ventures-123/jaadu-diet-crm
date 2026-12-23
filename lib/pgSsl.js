// Does a Postgres connection need TLS?
//
// Railway's database was remote: every query crossed the internet, so SSL in
// production was right. On the Google Cloud VM, Postgres runs on the same
// machine and the app reaches it over a Unix socket, where SSL is meaningless -
// the server refuses outright with "The server does not support SSL connections".
//
// So the question was never "is this production", it is "does this connection
// leave the machine". A remote database still gets SSL exactly as before.
function sslFor(url, env) {
  const e = env || process.env;
  if (e.NODE_ENV !== 'production') return false;
  const u = String(url === undefined ? e.DATABASE_URL : url || '');
  const local =
    u.startsWith('postgres:///') ||                      // socket, no host at all
    u.startsWith('postgresql:///') ||
    /[?&]host=(%2[Ff]|\/)/.test(u) ||                    // explicit socket directory
    /@(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(u);  // loopback TCP
  return local ? false : { rejectUnauthorized: false };
}

module.exports = { sslFor };
