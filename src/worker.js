import { whoIs } from './access.js';
export { Person } from './person.js';
export { Library } from './library.js';
export { Devices } from './devices.js';
import { linksFor } from './links.js';

// Serves the app from public/, passes /api/* on to TMDB with the key added,
// and keeps each person's watchlist and services at /api/me/sync.
// The key is a Cloudflare secret called TMDB_KEY, so it never reaches the browser.
const ALLOWED = [
  /^\/search\/multi$/, /^\/discover\/(movie|tv)$/, /^\/genre\/(movie|tv)\/list$/,
  /^\/watch\/providers\/(movie|tv|regions)$/, /^\/collection\/\d+$/, /^\/find\/\w+$/, /^\/(movie|tv|person)\/\d+$/,
  /^\/(movie|tv)\/\d+\/watch\/providers$/, /^\/tv\/\d+\/season\/\d+\/watch\/providers$/,
];
const HOURS = 6;
const problem = (status, error) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

const KEY = /^(s\/[\w-]{1,40}|[wr]\/(movie|tv)\/\d{1,10}|c\/[A-Z]{2})$/;

// Who is asking: a person signed in through Cloudflare Access, the Plex script, or a
// connected TV. TVs use /tv/, which Access lets through, so they must send their token.
const known = new Map();
async function identify(request, env, tv) {
  if (!tv) return whoIs(request, env);
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!/^[\w-]{43}$/.test(token)) return { reason: 'no-token' };
  const hit = known.get(token);
  if (hit && Date.now() - hit.at < 60_000) return { email: hit.email };
  const { email } = await devices(env, { do: 'who', token }).then(r => r.json());
  if (!email) { known.delete(token); return { reason: 'tv-not-connected' }; }
  if (known.size > 500) known.clear();
  known.set(token, { email, at: Date.now() });
  return { email };
}
const devices = (env, q) => env.DEVICES.get(env.DEVICES.idFromName('tvs')).fetch('https://devices/', { method: 'POST', body: JSON.stringify(q) });
const noStore = async r => new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// A TV asking to be connected. Open to anyone, but useless until someone in the family types the code.
async function pair(request, env, url) {
  if (request.method !== 'POST') return problem(405, 'Only POST is supported.');
  const text = await request.text();
  let q; try { q = text.length < 500 ? JSON.parse(text) : {}; } catch (e) { q = {}; }
  if (typeof q?.secret === 'string') return noStore(await devices(env, { do: 'check', secret: q.secret }));
  return noStore(await devices(env, { do: 'start', ip: request.headers.get('cf-connecting-ip') || '' }));
}

// A signed-in person listing, connecting or disconnecting their TVs.
async function tvs(request, env, url) {
  if (request.method !== 'POST') return problem(405, 'Only POST is supported.');
  if (request.headers.get('origin') !== url.origin) return problem(403, 'Wrong origin.');
  let who; try { who = await whoIs(request, env); } catch (e) { return problem(502, "Couldn't check your sign-in. Try again."); }
  if (!who.email) return problem(401, "Couldn't confirm your sign-in. Reload the page.");
  let q; try { q = JSON.parse((await request.text()).slice(0, 500)); } catch (e) { return problem(400, 'Unreadable request.'); }
  if (typeof q?.connect === 'string') return noStore(await devices(env, { do: 'connect', code: q.connect, email: who.email }));
  if (typeof q?.remove === 'string') return noStore(await devices(env, { do: 'remove', id: q.remove, email: who.email }));
  return noStore(await devices(env, { do: 'list', email: who.email }));
}

async function sync(request, env, url, tv) {
  if (request.method !== 'POST') return problem(405, 'Only POST is supported.');
  if (request.headers.get('origin') !== url.origin) return problem(403, 'Wrong origin.');
  let who;
  try { who = await identify(request, env, tv); } catch (e) { return problem(502, "Couldn't check your sign-in. Changes will sync later."); }
  if (who.reason === 'not-configured') return problem(503, "Syncing isn't set up yet: the ACCESS_AUD secret is missing in Cloudflare.");
  if (who.reason === 'wrong-audience') return problem(401, "The ACCESS_AUD secret doesn't match this app's Access application.");
  if (!who.email) return problem(401, "Couldn't confirm your sign-in (" + who.reason + '). Reload the page.');
  const text = await request.text();
  if (text.length > 1_000_000) return problem(413, 'Too many changes at once.');
  let body;
  try { body = JSON.parse(text); } catch (e) { return problem(400, 'Unreadable request.'); }
  let changes = body?.changes;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return problem(400, 'Unreadable request.');
  for (const [k, c] of Object.entries(changes)) {
    if (!KEY.test(k) || !c || !Number.isSafeInteger(c.t) || c.t < 1 || typeof c.v !== 'object' || Array.isArray(c.v) || JSON.stringify(c.v).length > 2000)
      return problem(400, "One of the changes couldn't be saved.");
  }
  // A shared device last used by someone else: don't put their list into this person's.
  if (body.user && body.user !== who.email) changes = {};
  const person = env.PERSON.get(env.PERSON.idFromName(who.email));
  const items = await (await person.fetch('https://person/', { method: 'POST', body: JSON.stringify(changes) })).json();
  // Pages opened before "Recent" existed would take these for something they had deleted.
  if (!body.recent) for (const k in items) if (k.startsWith('r/')) delete items[k];
  return Response.json({ user: who.email, items }, { headers: { 'cache-control': 'no-store' } });
}

// What's on the family Plex server: anyone signed in can read it, only the server's script can write it.
async function plex(request, env, tv) {
  let who;
  try { who = await identify(request, env, tv); } catch (e) { return problem(502, "Couldn't check the sign-in."); }
  if (who.reason === 'not-configured') return problem(503, 'The ACCESS_AUD secret is missing in Cloudflare.');
  if (who.reason) return problem(401, "Couldn't confirm the sign-in (" + who.reason + ').');
  const library = env.LIBRARY.get(env.LIBRARY.idFromName('plex'));
  if (request.method === 'GET') {
    const r = await library.fetch('https://library/'), etag = r.headers.get('etag');
    const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-cache', etag };
    if ((request.headers.get('if-none-match') || '').includes(etag)) return new Response(null, { status: 304, headers });
    return new Response(await r.text(), { headers });
  }
  if (request.method !== 'POST') return problem(405, 'Only GET and POST are supported.');
  if (!who.service) return problem(403, 'Only the Plex server can update this.');
  const text = await request.text();
  if (text.length > 20_000_000) return problem(413, 'The list is too long.');
  let titles, server = '';
  try { titles = JSON.parse(text); if (!Array.isArray(titles)) { server = /^\w{1,64}$/.test(titles.server) ? titles.server : ''; titles = titles.titles; } } catch (e) { return problem(400, 'Unreadable list.'); }
  const ok = t => t && /^(movie|tv)$/.test(t.type) && Number.isInteger(t.id) && typeof t.title === 'string' && Array.isArray(t.genres) && (t.type === 'movie' || Array.isArray(t.seasons));
  if (!Array.isArray(titles) || !titles.length || !titles.every(ok)) return problem(400, 'The list is empty or not in the expected form.');
  return Response.json(await (await library.fetch('https://library/?server=' + server, { method: 'POST', body: JSON.stringify(titles) })).json());
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), tv = url.pathname.startsWith('/tv/api/');
    if (!tv && !url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const path = url.pathname.slice(tv ? 7 : 4);
    if (tv && path === '/pair') return pair(request, env, url);
    // Which country the TV appears to be in, so it can tell whether the VPN is on.
    if (tv && path === '/where') return Response.json({ country: request.cf?.country || '' }, { headers: { 'cache-control': 'no-store' } });
    if (path === '/me/sync') return sync(request, env, url, tv);
    if (path === '/plex') return plex(request, env, tv);
    if (!tv && path === '/me/tvs') return tvs(request, env, url);
    if (request.method !== 'GET') return problem(405, 'Only GET is supported.');
    if (tv && !(await identify(request, env, tv)).email) return problem(401, "This TV isn't connected.");
    if (tv && path === '/links') return linksFor(url, env, problem);
    if (!ALLOWED.some(r => r.test(path))) return problem(404, 'Not found.');
    const key = (env.TMDB_KEY || '').trim();
    if (!key) return problem(503, 'The TMDB_KEY secret has not been set in Cloudflare.');

    url.searchParams.delete('api_key');
    url.searchParams.sort();
    const cacheKey = new Request(url.origin + '/api' + path + url.search);
    const forBrowser = r => new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=600' } });
    const hit = await caches.default.match(cacheKey);
    if (hit) return forBrowser(hit);

    const target = new URL('https://api.themoviedb.org/3' + path + url.search);
    const headers = { accept: 'application/json' };
    if (key.length > 40) headers.authorization = 'Bearer ' + key;   // "read access token"
    else target.searchParams.set('api_key', key);                   // "API key"
    let r;
    try { r = await fetch(target, { headers }); } catch (e) { return problem(502, "Couldn't reach TMDB. Try again shortly."); }
    if (r.status === 401) return problem(502, 'TMDB rejected the TMDB_KEY secret. Check it in Cloudflare.');
    if (!r.ok) return problem(r.status, 'TMDB returned an error (' + r.status + '). Try again shortly.');
    const body = await r.text();
    ctx.waitUntil(caches.default.put(cacheKey, new Response(body, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=' + HOURS * 3600 } })));
    return forBrowser(new Response(body));
  },
};
