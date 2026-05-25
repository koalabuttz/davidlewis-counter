# davidlewis-backend

The tiny backend for [davidlewis.xyz](https://davidlewis.xyz) — one Cloudflare
Worker doing two unrelated jobs. It's deliberately a separate repo: the website is
a no-build, no-dependency static site, so its deploy tooling lives out here instead
of muddying that.

```
GET /            (and anything else)   → global visitor counter (one KV key)
GET /feed.xml                          → Atom 1.0 feed of my blog posts
GET /rss.xml                           → RSS 2.0 feed of the same
```

The page degrades gracefully without any of it.

## Visitor counter

`GET /` does a read-increment-write on one KV key and returns `{ "n": <count> }`,
CORS-open. The site reads it with one `fetch` (the `COUNTER_URL` block in the
website repo's `index.js`) and falls back to a static number if this worker is unset
or down. Served from the default `workers.dev` URL:
`https://davidlewis-backend.koalabuttz.workers.dev/`.

## Feeds

`/feed.xml` (Atom) and `/rss.xml` (RSS 2.0) are a **derived view** of my PDS: they
read the same public GreenGale `app.greengale.document` records the site's `index.js`
renders in §4 (unauthenticated `com.atproto.repo.listRecords`), newest 20, and
render each post's Markdown to **full-text HTML**. No content is stored here — the
PDS stays the single source of truth. Edge-cached for an hour (`s-maxage=3600`); on
a PDS outage the worker serves the last cached copy, else returns `502`.

Each entry uses the record's AT-URI as its stable, globally-unique id/guid, the full
`publishedAt` timestamp, the post `subtitle` as the summary, and the GreenGale
permalink as the link.

**Markdown renderer.** Hand-rolled, dependency-free, a deliberately small
CommonMark+GFM subset: headings, paragraphs, bold/italic, `~~strikethrough~~`,
inline + fenced code, `-`/`1.` lists, blockquotes, `---` rules, links, images.
Unsupported constructs (tables, nested lists, raw inline HTML) degrade to escaped
plain text. Three invariants keep it safe in real readers: all text is
HTML-escaped (raw HTML never passes through), every URL is resolved absolute against
the post permalink, and output is CDATA-wrapped. Widen the subset only as real posts
need it — a mangled render is worse than a plain one.

These are served at `davidlewis.xyz/feed.xml` + `/rss.xml` via the `[[routes]]` in
`wrangler.toml`: davidlewis.xyz is proxied through Cloudflare, so those two zone
routes intercept just those paths at the edge while every other path falls through
to the GitHub Pages origin.

## One-time deploy

Needs a free Cloudflare account, with davidlewis.xyz's DNS on Cloudflare (required
for the feed routes). From this directory:

```sh
npx wrangler login                          # opens a browser once
npx wrangler kv namespace create HITS       # paste the printed id into wrangler.toml
npx wrangler deploy                          # deploys + creates the feed routes
```

Verify after deploy:

```sh
curl -sI https://www.davidlewis.xyz/feed.xml   # 200, application/atom+xml
curl -sI https://www.davidlewis.xyz/rss.xml    # 200, application/rss+xml
curl -s  https://davidlewis-backend.koalabuttz.workers.dev/   # {"n": …}
```

The site repo's deploy workflow purges the Cloudflare cache on each Pages build,
which also clears the feed cache.

## Local testing without deploying

The feed pipeline is plain JS (`fetch` + `URL`), so you can exercise it in Node
without workerd or a login — load the functions, strip the router, and run them
against the live PDS. See the website repo's notes; in short:

```sh
npx wrangler dev          # serves on localhost:8787; / counter, /feed.xml, /rss.xml
```

## Seeding & accuracy

- The worker seeds an empty count to 249, so the first visit shows `0000250`.
  Set it manually with
  `npx wrangler kv key put --remote --namespace-id=<id> hits 249`.
- Free tier: 100k reads + 1k writes/day. KV is eventually consistent, so
  simultaneous loads can occasionally share a number — fine for a hit counter.
