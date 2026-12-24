#!/usr/bin/env python3
"""Tells "Where's It On?" what is on the Plex server.

Runs on the home server from cron. It reads the movie and TV libraries from Plex,
looks each title up through the app (which adds details from TMDB), and sends the
list to the app. The Plex token is only ever sent to Plex.

Settings are read from ~/.config/wheres-it-on/plex.env:
    PLEX_TOKEN=...                 required
    CF_ACCESS_CLIENT_ID=...        required (Cloudflare service token)
    CF_ACCESS_CLIENT_SECRET=...    required
    PLEX_URL=http://localhost:32400
    PLEX_LIBRARIES=Movies,TV Shows   optional: only these libraries
    APP_URL=https://wheres-it-on.robsofficetips.com
"""
import json, os, re, sys, time
import urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

CONFIG = Path.home() / '.config/wheres-it-on/plex.env'
CACHE = Path.home() / '.cache/wheres-it-on/plex-titles.json'
DAY = 86400


def settings():
    s = {'PLEX_URL': 'http://localhost:32400', 'APP_URL': 'https://wheres-it-on.robsofficetips.com'}
    try:
        lines = CONFIG.read_text().splitlines()
    except FileNotFoundError:
        sys.exit(f'Settings file not found: {CONFIG}')
    for line in lines:
        k, eq, v = line.strip().partition('=')
        if eq and not k.startswith('#'):
            s[k.strip()] = v.strip().strip('"\'')
    missing = [k for k in ('PLEX_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET') if not s.get(k)]
    if missing:
        sys.exit(f'Missing from {CONFIG}: ' + ', '.join(missing))
    return s


class StayPut(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: the keys must not be sent on to another address."""
    def redirect_request(self, *a, **k):
        return None


opener = urllib.request.build_opener(StayPut)


def call(url, headers, body=None):
    headers = {'Accept': 'application/json', 'User-Agent': 'wheres-it-on-plex/1.0', **headers}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    with opener.open(urllib.request.Request(url, data=body, headers=headers), timeout=60) as r:
        return json.loads(r.read())


class Plex:
    def __init__(self, s):
        self.url, self.token = s['PLEX_URL'].rstrip('/'), s['PLEX_TOKEN']

    def get(self, path, **params):
        q = '?' + urllib.parse.urlencode(params) if params else ''
        return call(self.url + path + q, {'X-Plex-Token': self.token})['MediaContainer']

    def everything(self, section, kind):
        """Every item of one kind in a library: 1 = movies, 2 = shows, 3 = seasons."""
        start, size = 0, 300
        while True:
            page = self.get(f'/library/sections/{section}/all', type=kind, includeGuids=1,
                            **{'X-Plex-Container-Start': start, 'X-Plex-Container-Size': size})
            items = page.get('Metadata', [])
            yield from items
            start += size
            if len(items) < size or start >= page.get('totalSize', start + 1):
                return


class App:
    def __init__(self, s):
        self.url = s['APP_URL'].rstrip('/')
        self.headers = {'CF-Access-Client-Id': s['CF_ACCESS_CLIENT_ID'], 'CF-Access-Client-Secret': s['CF_ACCESS_CLIENT_SECRET']}

    def call(self, path, body=None):
        for wait in (2, 5, 15, None):
            try:
                return call(self.url + '/api' + path, self.headers, body)
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307, 401, 403):
                    sys.exit(f'The app refused the service token ({e.code}). Check the token, and that the Access '
                             'application has a "Service Auth" policy that includes it.')
                if e.code == 404:
                    return None
                if wait is None or e.code not in (429, 500, 502, 503, 504):
                    raise
            except (urllib.error.URLError, TimeoutError):
                if wait is None:
                    raise
            time.sleep(wait)


def external_ids(item):
    """IDs from the current Plex agents, or from the older ones that put them in the guid."""
    ids = {}
    for g in [x.get('id', '') for x in item.get('Guid', [])] + [item.get('guid', '')]:
        m = re.match(r'(?:com\.plexapp\.agents\.)?(tmdb|themoviedb|imdb|tvdb|thetvdb)://(\w+)', g)
        if m:
            ids.setdefault({'themoviedb': 'tmdb', 'thetvdb': 'tvdb'}.get(m[1], m[1]), m[2])
    return ids


def tmdb_id(app, kind, ids, cache):
    if ids.get('tmdb', '').isdigit():
        return int(ids['tmdb'])
    for source in ('imdb', 'tvdb'):
        if source not in ids:
            continue
        key = f'find/{source}/{ids[source]}/{kind}'
        if key not in cache:
            r = app.call(f'/find/{ids[source]}?external_source={source}_id') or {}
            hits = r.get(f'{kind}_results') or []
            if not hits:
                continue                      # not cached, so it is tried again next time
            cache[key] = hits[0]['id']
        return cache[key]
    return None


def details(app, kind, tid, cache):
    key, now = f'{kind}/{tid}', time.time()
    old = cache.get(key)
    if old and now - old['at'] < (7 + tid % 7) * DAY:     # refreshed every week or two, not all at once
        return old['d']
    d = app.call(f'/{kind}/{tid}?language=en-AU')
    if d is None:                                         # removed from TMDB
        return None
    out = {'type': kind, 'id': tid, 'title': d.get('title') or d.get('name') or '',
           'date': d.get('release_date') or d.get('first_air_date') or '', 'poster': d.get('poster_path') or '',
           'popularity': d.get('popularity') or 0, 'vote': d.get('vote_average') or 0, 'votes': d.get('vote_count') or 0,
           'genres': [g['id'] for g in d.get('genres', [])]}
    cache[key] = {'at': now, 'd': out}
    return out


def main():
    s = settings()
    plex, app = Plex(s), App(s)
    only = [x.strip().lower() for x in s.get('PLEX_LIBRARIES', '').split(',') if x.strip()]
    try:
        cache = json.loads(CACHE.read_text())
    except (FileNotFoundError, ValueError):
        cache = {}

    wanted, keys, unmatched = {}, {}, []      # (kind, tmdb id) -> set of season numbers, and Plex key
    try:
        server = plex.get('/identity').get('machineIdentifier', '')
        sections = [d for d in plex.get('/library/sections').get('Directory', [])
                    if d['type'] in ('movie', 'show') and (not only or d['title'].lower() in only)]
        found = []
        for sec in sections:
            kind = 'movie' if sec['type'] == 'movie' else 'tv'
            items = list(plex.everything(sec['key'], 1 if kind == 'movie' else 2))
            seasons = {}
            if kind == 'tv':
                for x in plex.everything(sec['key'], 3):
                    if x.get('index', 0) > 0:
                        seasons.setdefault(str(x.get('parentRatingKey')), set()).add(x['index'])
            print(f"{sec['title']}: {len(items)} titles")
            found += [(kind, i, seasons.get(str(i.get('ratingKey')), set())) for i in items]
    except urllib.error.HTTPError as e:
        sys.exit(f'Plex refused the request ({e.code}). Check PLEX_TOKEN.' if e.code == 401 else f'Plex returned an error ({e.code}).')
    except (urllib.error.URLError, TimeoutError) as e:
        sys.exit(f"Couldn't reach Plex at {s['PLEX_URL']}: {getattr(e, 'reason', e)}")
    if not found:
        sys.exit('No movies or shows found in Plex, so nothing was sent.')

    try:
        with ThreadPoolExecutor(6) as pool:
            ids = list(pool.map(lambda f: tmdb_id(app, f[0], external_ids(f[1]), cache), found))
            for (kind, item, seasons), tid in zip(found, ids):
                if tid:
                    wanted.setdefault((kind, tid), set()).update(seasons)
                    keys.setdefault((kind, tid), str(item.get('ratingKey', '')))
                else:
                    unmatched.append(f"{item.get('title')} ({item.get('year', 'no year')})")
            looked_up = list(pool.map(lambda k: details(app, *k, cache), wanted))
    finally:                                  # keep progress, even if interrupted
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        tmp = CACHE.with_suffix('.tmp')
        tmp.write_text(json.dumps(cache))
        tmp.replace(CACHE)

    titles = []
    for (kind, tid), d in sorted(zip(wanted, looked_up), key=lambda x: x[0]):
        if d:
            t = {**d, 'key': keys[kind, tid]}         # Plex's own number for it, so the TV app can open it
            titles.append({**t, 'seasons': sorted(wanted[kind, tid])} if kind == 'tv' else t)
    app.call('/plex', json.dumps({'server': server, 'titles': titles}, separators=(',', ':')).encode())
    print(f"{time.strftime('%Y-%m-%d %H:%M')} sent {len(titles)} titles" + (f', {len(unmatched)} not recognised:' if unmatched else ''))
    for u in unmatched:
        print('  ' + u)


if __name__ == '__main__':
    main()
