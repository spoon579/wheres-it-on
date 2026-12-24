// Finds a link that opens a title inside each service's own app, for the TV app.
// The links come from the Streaming Availability API (movieofthenight.com). It has a free
// plan with a limited number of lookups, so each title is only looked up when someone goes to
// watch it, and the answer is kept. Without the STREAMING_KEY secret, apps still open, just
// not at the title.
const KEEP = 14 * 86_400_000;
const SERVICES = { netflix: 'netflix', prime: 'prime', disney: 'disney', stan: 'stan', iplayer: 'iplayer', hbo: 'hbo', apple: 'apple', sbs: 'sbs', iview: 'iview' };

export async function linksFor(url, env, problem) {
  const type = url.searchParams.get('type'), id = url.searchParams.get('id');
  if (!/^(movie|tv)$/.test(type) || !/^\d{1,10}$/.test(id)) return problem(400, 'Which title?');
  const reply = (links, note) => Response.json({ links, note }, { headers: { 'cache-control': 'no-store' } });
  const store = env.LIBRARY.get(env.LIBRARY.idFromName('plex')), at = 'https://library/links?k=' + type + '/' + id;
  const kept = await (await store.fetch(at)).json();
  if (kept.links && Date.now() - kept.at < KEEP) return reply(kept.links);
  const key = (env.STREAMING_KEY || '').trim();
  if (!key) return reply(kept.links || {}, 'no-key');
  let r;
  try { r = await fetch(`https://api.movieofthenight.com/v4/shows/${type}/${id}?series_granularity=show`, { headers: { 'X-API-Key': key, accept: 'application/json' } }); }
  catch (e) { return reply(kept.links || {}, 'unreachable'); }
  if (r.status !== 404 && !r.ok) return reply(kept.links || {}, 'refused-' + r.status);
  const links = {};                                    // { AU: { stan: 'https://...' } }
  if (r.ok) {
    const show = await r.json();
    for (const [c, options] of Object.entries(show.streamingOptions || {})) for (const o of options || []) {
      if (!['subscription', 'free'].includes(o.type) || !/^https:\/\//.test(o.link || '')) continue;
      const name = Object.keys(SERVICES).find(k => SERVICES[k] === o.service?.id) || o.service?.id;
      if (name) ((links[c.toUpperCase()] ||= {})[name] ||= o.link);
    }
  }
  await store.fetch(at, { method: 'POST', body: JSON.stringify(links) });
  return reply(links);
}
