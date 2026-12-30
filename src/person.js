// One of these exists per signed-in person, each with its own small database.
// Every saved title and service is a separate row with the time it last changed.
// For each row the latest change wins, so two devices can't overwrite each other's
// other changes. Removed items stay as empty rows, so an old device can't bring them back.
const MAX_ROWS = 5000;
const RECENT = 42;                                 // recently viewed titles (r/...) expire past this many; same number as in core.js

export class Person {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS items (k TEXT PRIMARY KEY, t INTEGER NOT NULL, v TEXT)');
  }
  async fetch(request) {
    const changes = await request.json(), now = Date.now();
    let rows = this.sql.exec('SELECT count(*) AS n FROM items').one().n;
    for (const [k, c] of Object.entries(changes)) {
      const old = this.sql.exec('SELECT t FROM items WHERE k = ?', k).toArray()[0];
      const t = Math.min(c.t, now);                // a device with a fast clock can't win forever
      if (old ? old.t >= t : rows >= MAX_ROWS) continue;
      if (!old) rows++;
      this.sql.exec('INSERT OR REPLACE INTO items (k, t, v) VALUES (?, ?, ?)', k, t, c.v === null ? null : JSON.stringify(c.v));
    }
    for (const type of ['IS NOT NULL', 'IS NULL'])
      this.sql.exec(`DELETE FROM items WHERE k LIKE 'r/%' AND v ${type} AND k NOT IN (SELECT k FROM items WHERE k LIKE 'r/%' AND v ${type} ORDER BY t DESC LIMIT ${RECENT})`);
    const items = {};
    for (const r of this.sql.exec('SELECT k, v FROM items')) items[r.k] = r.v === null ? null : JSON.parse(r.v);
    return Response.json(items);
  }
}
