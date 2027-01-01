# Where's It On?

A phone web app for the family. Search for a movie or show and see which
streaming service has it, and whether it needs the VPN (and for which country).

- **Search / Browse**: no-VPN services are listed first.
- **Watchlist**: saved titles grouped by where you can watch them now.
- **Cast**: choose an actor, director or creator on a title's page to see their other work on your services.
- **Recent**: the last 42 titles opened on any of your devices, latest first.
- **Title pages**: where to watch it, which seasons each service has, and for movies
  the rest of the series in release order.
- **Services**: mark each one Have, Interested or Off, and choose the places you
  watch it from (Local, UK VPN, US VPN or any other country). A place that's
  switched off is hidden everywhere. Netflix and Prime Video can be set to a plan
  with ads, which leaves out titles that plan doesn't include.

Services and watchlists belong to the signed-in person and sync between their
devices. Changes made offline are kept and sent later. For each item, the latest
change wins.

Under "Also streaming on", a title's page always lists Australia in full. The
Services page sets which other countries appear, each showing all services or only
free ones. "Amazon Channel" and "Apple TV Channel" add-ons are never listed overseas, and in Australia only when
the same channel isn't there in its own right.

## How it runs

A Cloudflare Worker at wheres-it-on.robsofficetips.com, behind Cloudflare Access.
Each push to `main` deploys.

- `public/index.html`: the phone app
- `public/tv/`: the TV app's screens, and `core.js`, which both apps share
- `src/worker.js`: passes `/api/*` to TMDB, adding the key
- `src/access.js`: checks who is signed in
- `src/person.js`: stores one person's services and watchlist (a Durable Object)
- `src/devices.js`: connects TVs and remembers them
- `src/links.js`: finds links that open a title in another service's app
- `tv-app/`: the Android app that shows the TV screens
- `src/library.js`: stores the list of what's on Plex
- `server/plex-sync.py`: runs hourly on the home server and sends that list
- `wrangler.jsonc`: Worker name, domain and settings

These runtime secrets are set on the Worker under Settings > Runtime variables and
secrets (not the Build section):

- `TMDB_KEY`: the TMDB API key. It must never be committed here.
- `ACCESS_AUD`: the Audience (AUD) tag of the app's Access application. Without it
  the app still works, but nothing syncs.
- `STREAMING_KEY` (optional): a key from developers.movieofthenight.com. With it, the
  TV app can open many services at the exact title instead of at their home screen.

## TV app

A small Android app for Chromecast with Google TV. It shows `/tv/` from the site and adds
what a web page can't do: opening other apps, and switching the WireGuard VPN by country.
GitHub Actions builds it when `tv-app/` changes; the newest is `wheres-it-on-tv.apk` on the
**TV app, latest build** release. Changes to the screens don't need a new install.

- **Access**: a TV can't do the family login, so `/tv` needs its own Access application
  with a **Bypass** policy. Everything under `/tv/api/` checks the TV's own token instead,
  apart from asking for a code and seeing which country the TV is in.
- **Installing**: `wheres-it-on.robsofficetips.com/tv/app` downloads the newest build, so it
  can be installed with the Downloader app on the TV.
- **Connecting**: the TV shows a code, and a signed-in person types it under Services > TVs.
- **Services tab**: opens any service without choosing a title, switching the VPN if needed,
  and can switch the VPN by itself.
- **Which app is which**: the usual services are listed in `public/tv/index.html`. For any
  other, the TV asks which installed app it is, and remembers.
- **VPN**: WireGuard connections are named `uk` and `us`, and by two-letter code for other
  countries (`de`). In WireGuard, turn on "Allow remote control apps". The TV version of WireGuard has no
  settings button, so open its phone layout from a computer first:
  `adb shell am start -n com.wireguard.android/.activity.MainActivity`, then menu, Settings, Advanced.
  Android can refuse to let WireGuard start the VPN unless it was open recently ("app is in background"). To allow it:
  `adb shell dumpsys deviceidle whitelist +com.wireguard.android`

## Plex

"Redwood Plex" is the family Plex server. `server/plex-sync.py` reads its libraries
and posts the list to `/api/plex`, signing in with a Cloudflare service token. The
Access application needs a **Service Auth** policy that includes that token. The
settings are described at the top of the script. The Plex token stays on the server.

## Running locally

To run it locally, put `TMDB_KEY=...` in a file called `.dev.vars` (ignored by
git), then run `npx wrangler dev`.

## Credits

Streaming availability data is from JustWatch, through TMDB. This product uses
the TMDB API but is not endorsed or certified by TMDB. Font: Gabarito (OFL).
