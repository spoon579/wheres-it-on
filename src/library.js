// The list of what's on the family Plex server, sent in by server/plex-sync.py, and
// links into other services that have been looked up before. There is only one of these.
// The Plex list is stored as text in pieces, because a
// single database row has a size limit.
const PIECE = 500_000;

export class Library {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS pieces (n INTEGER PRIMARY KEY, v TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS info (k TEXT PRIMARY KEY, v INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS links (k TEXT PRIMARY KEY, at INTEGER NOT NULL, v TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS words (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  }
  titles() { return this.sql.exec('SELECT v FROM pieces ORDER BY n').toArray().map(r => r.v).join('') || '[]'; }
  async fetch(request) {
    const url = new URL(request.url), k = url.searchParams.get('k');
    if (url.pathname === '/links') {
      if (request.method === 'POST') { this.sql.exec('INSERT OR REPLACE INTO links (k, at, v) VALUES (?, ?, ?)', k, Date.now(), await request.text()); return new Response('{}'); }
      const r = this.sql.exec('SELECT at, v FROM links WHERE k = ?', k).toArray()[0];
      return new Response(r ? `{"at":${r.at},"links":${r.v}}` : '{"at":0}');
    }
    if (request.method === 'POST') {
      const text = await request.text();
      if (text !== this.titles()) {
        this.sql.exec('DELETE FROM pieces');
        for (let i = 0, n = 0; i < text.length; i += PIECE) this.sql.exec('INSERT INTO pieces (n, v) VALUES (?, ?)', n++, text.slice(i, i + PIECE));
      }
      this.sql.exec("INSERT OR REPLACE INTO words (k, v) VALUES ('server', ?)", url.searchParams.get('server') || '');
      this.sql.exec("INSERT OR REPLACE INTO info (k, v) VALUES ('at', ?)", Date.now());   // last heard from
    }
    const at = this.sql.exec("SELECT v FROM info WHERE k = 'at'").toArray()[0]?.v || 0;
    if (request.method === 'POST') return Response.json({ at });
    const server = this.sql.exec("SELECT v FROM words WHERE k = 'server'").toArray()[0]?.v || '';
    return new Response(`{"at":${at},"server":${JSON.stringify(server)},"titles":${this.titles()}}`, { headers: { 'content-type': 'application/json', etag: `"${at}"` } });
  }
}
