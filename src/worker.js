// Serves the app from public/, and passes /api/* on to TMDB with the key added.
// The key is a Cloudflare secret called TMDB_KEY, so it never reaches the browser.
const ALLOWED = [
  /^\/search\/multi$/, /^\/discover\/(movie|tv)$/, /^\/genre\/(movie|tv)\/list$/,
  /^\/watch\/providers\/(movie|tv|regions)$/, /^\/(movie|tv)\/\d+$/,
  /^\/(movie|tv)\/\d+\/watch\/providers$/, /^\/tv\/\d+\/season\/\d+\/watch\/providers$/,
];
const HOURS = 6;
const problem = (status, error) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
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
