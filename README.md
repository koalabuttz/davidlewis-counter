# davidlewis-counter

The visitor-count backend for [davidlewis.xyz](https://davidlewis.xyz). A ~20-line
Cloudflare Worker that keeps the global count in one KV key. It's deliberately a
separate repo: the website is a no-build, no-dependency static site, so its
deploy tooling lives out here instead of muddying that.

The site reads the count with one `fetch` (the `COUNTER_URL` block in the website
repo's `index.js`) and falls back to a static number if this worker is unset or
down — so the site never depends on it.

Live: `https://davidlewis-counter.koalabuttz.workers.dev/`

## One-time deploy

Needs a free Cloudflare account. From this directory:

```sh
npx wrangler login                          # opens a browser once
npx wrangler kv namespace create HITS       # paste the printed id into wrangler.toml
npx wrangler deploy                          # prints the live URL
```

## Wire it to the site

Paste the deployed URL into `COUNTER_URL` in the website repo's `index.js`:

```js
const COUNTER_URL = "https://davidlewis-counter.koalabuttz.workers.dev/";
```

Set it to `""` to disable the request and fall back to the static number.

## Optional: own subdomain

If davidlewis.xyz's DNS is on Cloudflare, uncomment the `[[routes]]` block in
`wrangler.toml` to serve at `counter.davidlewis.xyz`. Otherwise use the
`workers.dev` URL.

## Seeding & accuracy

- The worker seeds an empty count to 249, so the first visit shows `0000250`.
  Set it manually with
  `npx wrangler kv key put --remote --namespace-id=<id> hits 249`.
- Free tier: 100k reads + 1k writes/day. KV is eventually consistent, so
  simultaneous loads can occasionally share a number — fine for a hit counter.
