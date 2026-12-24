// Works out who is signed in, from the token Cloudflare Access adds to each request.
// The token is verified here (signature, issuer, audience, expiry), never just trusted.
//   ACCESS_TEAM_DOMAIN  set in wrangler.jsonc
//   ACCESS_AUD          the Access application's Audience (AUD) tag, set in Cloudflare
let cache = { url: '', keys: null, at: 0 };

function bytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const json = s => JSON.parse(new TextDecoder().decode(bytes(s)));

async function signingKeys(team, refresh) {
  const url = `https://${team}/cdn-cgi/access/certs`;
  if (!refresh && cache.keys && cache.url === url && Date.now() - cache.at < 3600_000) return cache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error('certs ' + res.status);
  cache = { url, keys: (await res.json()).keys || [], at: Date.now() };
  return cache.keys;
}

// Returns { email } for a person, { service } for a script with a service token, or { reason }.
export async function whoIs(request, env) {
  const team = String(env.ACCESS_TEAM_DOMAIN || '').trim();
  const wanted = String(env.ACCESS_AUD || '').split(/[\s,]+/).filter(Boolean);
  if (!team || !wanted.length) return { reason: 'not-configured' };
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const parts = token.split('.');
  if (parts.length !== 3) return { reason: 'no-token' };
  let header, claims, sig;
  try { header = json(parts[0]); claims = json(parts[1]); sig = bytes(parts[2]); } catch { return { reason: 'unreadable-token' }; }
  const now = Date.now() / 1000;
  if (header.alg !== 'RS256') return { reason: 'wrong-algorithm' };
  if (claims.iss !== `https://${team}`) return { reason: 'wrong-issuer' };
  if (![].concat(claims.aud).some(a => wanted.includes(a))) return { reason: 'wrong-audience' };
  if (!(claims.exp > now - 30)) return { reason: 'expired' };
  if (claims.nbf && claims.nbf > now + 30) return { reason: 'not-yet-valid' };
  if (!claims.email && !claims.common_name) return { reason: 'no-email' };
  for (const refresh of [false, true]) {          // keys rotate, so look again once if unknown
    const jwk = (await signingKeys(team, refresh)).find(k => k.kid === header.kid);
    if (!jwk) continue;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(parts[0] + '.' + parts[1]));
    if (!ok) return { reason: 'bad-signature' };
    return claims.email ? { email: String(claims.email).trim().toLowerCase() } : { service: String(claims.common_name) };
  }
  return { reason: 'unknown-key' };
}
