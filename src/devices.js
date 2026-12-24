// TVs connected by family members. There is only one of these.
// A TV asks for a code and shows it. Someone who is signed in types the code on their
// phone, and the TV then collects a token that works as that person. Only fingerprints
// (hashes) of the secrets are kept, so what's stored here can't be used to sign in.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';     // no look-alikes: I L O 0 1
const TEN_MINUTES = 600_000;

const random = n => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
async function hash(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function newCode() {
  let s = '';
  while (s.length < 6) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 248) s += LETTERS[b % 31]; }   // 248 = 31 x 8, so every letter is equally likely
  return s;
}

export class Devices {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS pairs (code TEXT PRIMARY KEY, secret TEXT NOT NULL, ip TEXT, expires INTEGER NOT NULL, email TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS tvs (token TEXT PRIMARY KEY, id TEXT NOT NULL, email TEXT NOT NULL, created INTEGER NOT NULL)');
  }
  tvs(email) { return this.sql.exec('SELECT id, created FROM tvs WHERE email = ? ORDER BY created', email).toArray(); }
  async fetch(request) {
    const q = await request.json(), now = Date.now(), reply = (o, status = 200) => Response.json(o, { status });
    if (q.do === 'who') {
      const r = this.sql.exec('SELECT email FROM tvs WHERE token = ?', await hash(q.token)).toArray()[0];
      return reply({ email: r?.email || null });
    }
    this.sql.exec('DELETE FROM pairs WHERE expires < ?', now);
    if (q.do === 'start') {
      // A few waiting codes per address, and a limit overall, so nobody can fill this up.
      this.sql.exec('DELETE FROM pairs WHERE ip = ? AND code NOT IN (SELECT code FROM pairs WHERE ip = ? ORDER BY expires DESC LIMIT 4)', q.ip, q.ip);
      if (this.sql.exec('SELECT count(*) AS n FROM pairs').one().n >= 200) return reply({ error: 'Too many TVs are connecting at once. Try again in a few minutes.' }, 429);
      const secret = random(32), fingerprint = await hash(secret);
      let code = newCode();
      while (this.sql.exec('SELECT 1 FROM pairs WHERE code = ?', code).toArray().length) code = newCode();
      this.sql.exec('INSERT INTO pairs (code, secret, ip, expires) VALUES (?, ?, ?, ?)', code, fingerprint, q.ip, now + TEN_MINUTES);
      return reply({ code, secret, minutes: 10 });
    }
    if (q.do === 'check') {
      const token = random(32), [fingerprint, tokenHash] = await Promise.all([hash(q.secret), hash(token)]);
      const p = this.sql.exec('SELECT code, email FROM pairs WHERE secret = ?', fingerprint).toArray()[0];
      if (!p) return reply({ status: 'expired' });
      if (!p.email) return reply({ status: 'waiting' });
      this.sql.exec('DELETE FROM pairs WHERE code = ?', p.code);
      this.sql.exec('INSERT INTO tvs (token, id, email, created) VALUES (?, ?, ?, ?)', tokenHash, random(9), p.email, now);
      return reply({ status: 'connected', token });
    }
    if (q.do === 'connect') {
      const code = String(q.code).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const p = this.sql.exec('SELECT email FROM pairs WHERE code = ?', code).toArray()[0];
      if (!p || p.email) return reply({ error: "That code isn't right, or it has expired. Check the code on the TV." }, 404);
      this.sql.exec('UPDATE pairs SET email = ? WHERE code = ?', q.email, code);
    }
    if (q.do === 'remove') this.sql.exec('DELETE FROM tvs WHERE id = ? AND email = ?', q.id, q.email);
    return reply({ tvs: this.tvs(q.email) });
  }
}
