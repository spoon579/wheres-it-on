import { whoIs } from './access.js';
export { Person } from './person.js';
export { Library } from './library.js';

// Serves the app from public/, passes /api/* on to TMDB with the key added,
// and keeps each person's watchlist and services at /api/me/sync.
// The key is a Cloudflare secret called TMDB_KEY, so it never reaches the browser.
const ALLOWED = [
  /^\/search\/multi$/, /^\/discover\/(movie|tv)$/, /^\/genre\/(movie|tv)\/list$/,
  /^\/watch\/providers\/(movie|tv|regions)$/, /^\/collection\/\d+$/, /^\/find\/\w+$/, /^\/(movie|tv)\/\d+$/,
  /^\/(movie|tv)\/\d+\/watch\/providers$/, /^\/tv\/\d+\/season\/\d+\/watch\/providers$/,
];
const HOURS = 6;
const problem = (status, error) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

const KEY = /^(s\/[\w-]{1,40}|w\/(movie|tv)\/\d{1,10}|c\/[A-Z]{2})$/;

async function sync(request, env, url) {
  if (request.method !== 'POST') return problem(405, 'Only POST is supported.');
  if (request.headers.get('origin') !== url.origin) return problem(403, 'Wrong origin.');
  let who;
  try { who = await whoIs(request, env); } catch (e) { return problem(502, "Couldn't check your sign-in. Changes will sync later."); }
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
  return Response.json({ user: who.email, items }, { headers: { 'cache-control': 'no-store' } });
}

// What's on the family Plex server: anyone signed in can read it, only the server's script can write it.
async function plex(request, env) {
  let who;
  try { who = await whoIs(request, env); } catch (e) { return problem(502, "Couldn't check the sign-in."); }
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
  let titles;
  try { titles = JSON.parse(text); } catch (e) { return problem(400, 'Unreadable list.'); }
  const ok = t => t && /^(movie|tv)$/.test(t.type) && Number.isInteger(t.id) && typeof t.title === 'string' && Array.isArray(t.genres) && (t.type === 'movie' || Array.isArray(t.seasons));
  if (!Array.isArray(titles) || !titles.length || !titles.every(ok)) return problem(400, 'The list is empty or not in the expected form.');
  return Response.json(await (await library.fetch('https://library/', { method: 'POST', body: JSON.stringify(titles) })).json());
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname === '/api/me/sync') return sync(request, env, url);
    if (url.pathname === '/api/plex') return plex(request, env);
    if (request.method !== 'GET') return problem(405, 'Only GET is supported.');
    const path = url.pathname.slice(4);
    if (!ALLOWED.some(r => r.test(path))) return problem(404, 'Not found.');
    const key = (env.TMDB_KEY || '').trim();
    if (!key) return problem(503, 'The TMDB_KEY secret has not been set in Cloudflare.');

    url.searchParams.delete('api_key');
    url.searchParams.sort();
    const cacheKey = new Request(url.origin + url.pathname + url.search);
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
