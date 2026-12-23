# Where's it on?

A phone web app for the family. Search for a movie or show and see which
streaming service has it, and whether it needs the VPN (and for which country).

- **Search / Browse**: no-VPN services are listed first.
- **Watchlist**: saved titles grouped by where you can watch them now.
- **Services**: mark each one Have, Interested or Off, or add any service in any country.

Services and watchlists are stored in each person's own browser.

## How it runs

A Cloudflare Worker at where-its-on.robsofficetips.com, behind Cloudflare Access.
Each push to `main` deploys.

- `public/`: the app (one HTML page)
- `src/worker.js`: passes `/api/*` to TMDB, adding the key
- `wrangler.jsonc`: Worker name, domain and settings

The TMDB key is a Cloudflare secret, `TMDB_KEY`, set on the Worker under
Settings > Variables and Secrets. It must never be committed here.

To run it locally, put `TMDB_KEY=...` in a file called `.dev.vars` (ignored by
git), then run `npx wrangler dev`.

## Credits

Streaming availability data is from JustWatch, through TMDB. This product uses
the TMDB API but is not endorsed or certified by TMDB. Font: Gabarito (OFL).
