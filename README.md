# Where's It On?

A phone web app for the family. Search for a movie or show and see which
streaming service has it, and whether it needs the VPN (and for which country).

- **Search / Browse**: no-VPN services are listed first.
- **Watchlist**: saved titles grouped by where you can watch them now.
- **Services**: mark each one Have, Interested or Off, or add any service in any country.

Services and watchlists belong to the signed-in person and sync between their
devices. Changes made offline are kept and sent later. For each item, the latest
change wins.

## How it runs

A Cloudflare Worker at wheres-it-on.robsofficetips.com, behind Cloudflare Access.
Each push to `main` deploys.

- `public/`: the app (one HTML page)
- `src/worker.js`: passes `/api/*` to TMDB, adding the key
- `src/access.js`: checks who is signed in
- `src/person.js`: stores one person's services and watchlist (a Durable Object)
- `wrangler.jsonc`: Worker name, domain and settings

Two runtime secrets are set on the Worker under Settings > Runtime variables and
secrets (not the Build section):

- `TMDB_KEY`: the TMDB API key. It must never be committed here.
- `ACCESS_AUD`: the Audience (AUD) tag of the app's Access application. Without it
  the app still works, but nothing syncs.

To run it locally, put `TMDB_KEY=...` in a file called `.dev.vars` (ignored by
git), then run `npx wrangler dev`.

## Credits

Streaming availability data is from JustWatch, through TMDB. This product uses
the TMDB API but is not endorsed or certified by TMDB. Font: Gabarito (OFL).
