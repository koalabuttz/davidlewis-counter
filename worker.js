// Backend for davidlewis.xyz. Two unrelated jobs in one tiny Worker so the static
// site keeps exactly one backend to deploy:
//
//   GET /            (and anything else)  -> global visitor counter (KV)
//   GET /feed.xml                          -> Atom 1.0 feed of my blog posts
//   GET /rss.xml                           -> RSS 2.0 feed of the same
//
// The feeds are a *derived view* of my PDS: they read the same GreenGale
// `app.greengale.document` records the site's index.js renders in §4, and render
// each post's Markdown to full-text HTML. Deployed SEPARATELY from the static site
// (see README.md) — the site repo itself stays build-step-free, and the page
// degrades gracefully if this is down.
//
// Counter accuracy note: KV is eventually consistent, so two simultaneous loads can
// both read N and write N+1 (one undercount). Fine for a personal hit counter.

/* ─── visitor counter ─────────────────────────────────────────────────────── */

const SEED = 249; // continues from the old placeholder's last visible value
const KEY = "hits";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "cache-control": "no-store",
};

async function counter(request, env) {
  if (request.method !== "GET") {
    return new Response(null, { status: 204, headers: CORS });
  }
  const current = parseInt(await env.HITS.get(KEY), 10);
  const n = (Number.isFinite(current) ? current : SEED) + 1;
  await env.HITS.put(KEY, String(n));
  return Response.json({ n }, { headers: CORS });
}

/* ─── feeds ───────────────────────────────────────────────────────────────── */

// Hardcoded, like COUNTER_URL on the site. These MUST match index.js:239 — the
// logic is duplicated across repos on purpose (no build step to share a module).
const DID = "did:plc:xn3l7ogsxym5ixxugidum5dw"; // david.yapfest.club
const PDS = "https://yapfest.club";
const MAX_POSTS = 20;

const SITE = "https://www.davidlewis.xyz"; // canonical (apex 301s to www)
const AUTHOR = "David Godlewski";
const FEED_TITLE = "~david — notes";
const FEED_DESC = "Notes from davidlewis.xyz — Rust, systems, and homebrew on weird hardware.";
const TTL = 300; // 5 min — short enough that post edits/new posts surface quickly,
                 // long enough to shield the PDS from reader-poll churn.

// Read my public posts from the PDS and shape them for a feed. Mirrors the site's
// normalizePosts (index.js:270) but keeps the FULL publishedAt timestamp (feeds
// need the time) and carries the record's AT-URI as the stable, unique entry id.
async function fetchPosts() {
  const url =
    PDS + "/xrpc/com.atproto.repo.listRecords?repo=" +
    encodeURIComponent(DID) +
    "&collection=app.greengale.document&limit=50";
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("PDS " + res.status);
  const json = await res.json();
  return (json.records || [])
    .map((rec) => {
      const v = rec.value || {};
      return {
        id: rec.uri, // at://… — globally unique, survives title/path edits
        title: v.title || "(untitled)",
        subtitle: v.subtitle || "",
        published: v.publishedAt || "", // full RFC 3339
        permalink: (v.url || "") + (v.path || ""),
        visibility: v.visibility,
        content: v.content || "", // Markdown
      };
    })
    .filter((p) => p.visibility === "public" && /^https:\/\//.test(p.permalink) && p.published)
    .sort((a, b) => (a.published < b.published ? 1 : -1)) // newest first
    .slice(0, MAX_POSTS);
}

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (s) => esc(s).replace(/"/g, "&quot;");
const cdata = (html) => "<![CDATA[" + String(html).replace(/]]>/g, "]]]]><![CDATA[>") + "]]>";
const absolutize = (href, base) => {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
};

// A deliberately small CommonMark+GFM subset — just what my posts use. Three rules
// keep it safe in real readers: escape all text (never pass through raw HTML),
// resolve every URL to absolute against the post permalink, and CDATA-wrap output.
// Anything unsupported (tables, nested lists, raw HTML) degrades to plain text.
function inline(text, base) {
  const stash = [];
  const hold = (html) => "\u0000" + (stash.push(html) - 1) + "\u0000";

  text = text
    // code spans first — their contents get no further processing
    .replace(/`([^`]+)`/g, (_, c) => hold("<code>" + esc(c) + "</code>"))
    // images before links (both stashed so emphasis can't reach inside)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) =>
      hold(`<img src="${attr(absolutize(src, base))}" alt="${attr(alt)}">`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) =>
      hold(`<a href="${attr(absolutize(href, base))}">${esc(label)}</a>`));

  text = esc(text) // escape whatever inline markup is left
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/(^|[^\w])_([^_]+)_(?![\w])/g, "$1<em>$2</em>"); // skip snake_case

  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[+i]);
}

function renderMarkdown(md, base) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let listType = null; // "ul" | "ol" | null

  const flushPara = () => {
    if (para.length) {
      out.push("<p>" + inline(para.join(" "), base) + "</p>");
      para = [];
    }
  };
  const closeList = () => {
    if (listType) {
      out.push(listType === "ul" ? "</ul>" : "</ol>");
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (/^\s*```/.test(line)) { // fenced code block
      flushPara();
      closeList();
      const buf = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) buf.push(lines[i]);
      out.push("<pre><code>" + esc(buf.join("\n")) + "</code></pre>");
      continue;
    }
    if (/^\s*$/.test(line)) { // blank
      flushPara();
      closeList();
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/); // ATX heading (demote # -> h2)
    if (h) {
      flushPara();
      closeList();
      const lvl = Math.min(h[1].length + 1, 6);
      out.push(`<h${lvl}>` + inline(h[2].trim(), base) + `</h${lvl}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { // horizontal rule
      flushPara();
      closeList();
      out.push("<hr>");
      continue;
    }
    if (/^\s*>/.test(line)) { // blockquote — collect, render recursively
      flushPara();
      closeList();
      const buf = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      i--;
      out.push("<blockquote>" + renderMarkdown(buf.join("\n"), base) + "</blockquote>");
      continue;
    }
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ul || ol) { // list item (a marker-type change closes + reopens the list)
      flushPara();
      const want = ul ? "ul" : "ol";
      if (listType && listType !== want) closeList();
      if (!listType) {
        out.push(want === "ul" ? "<ul>" : "<ol>");
        listType = want;
      }
      out.push("<li>" + inline((ul ? ul[1] : ol[1]).trim(), base) + "</li>");
      continue;
    }
    closeList(); // any plain line ends an open list
    para.push(line.trim());
  }

  flushPara();
  closeList();
  return out.join("\n");
}

function buildAtom(posts) {
  const updated = posts.length ? posts[0].published : new Date().toISOString();
  const entries = posts
    .map(
      (p) => `  <entry>
    <title>${esc(p.title)}</title>
    <link rel="alternate" href="${attr(p.permalink)}"/>
    <id>${esc(p.id)}</id>
    <published>${esc(p.published)}</published>
    <updated>${esc(p.published)}</updated>
    <summary>${esc(p.subtitle)}</summary>
    <content type="html">${cdata(renderMarkdown(p.content, p.permalink))}</content>
  </entry>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${esc(FEED_TITLE)}</title>
  <subtitle>${esc(FEED_DESC)}</subtitle>
  <link rel="alternate" href="${attr(SITE)}"/>
  <link rel="self" href="${attr(SITE + "/feed.xml")}"/>
  <id>${esc(SITE + "/feed.xml")}</id>
  <updated>${esc(updated)}</updated>
  <author><name>${esc(AUTHOR)}</name></author>
${entries}
</feed>
`;
}

function buildRss(posts) {
  const built = (posts.length ? new Date(posts[0].published) : new Date()).toUTCString();
  const items = posts
    .map(
      (p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${esc(p.permalink)}</link>
      <guid isPermaLink="false">${esc(p.id)}</guid>
      <pubDate>${esc(new Date(p.published).toUTCString())}</pubDate>
      <description>${esc(p.subtitle)}</description>
      <content:encoded>${cdata(renderMarkdown(p.content, p.permalink))}</content:encoded>
    </item>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${esc(FEED_TITLE)}</title>
    <link>${esc(SITE)}</link>
    <description>${esc(FEED_DESC)}</description>
    <atom:link rel="self" type="application/rss+xml" href="${attr(SITE + "/rss.xml")}"/>
    <lastBuildDate>${esc(built)}</lastBuildDate>
${items}
  </channel>
</rss>
`;
}

// Read-through edge cache so reader polls don't hammer the PDS. On a PDS failure,
// fall back to a stale cached copy if we have one, else 502 (readers retry later).
async function serveFeed(request, ctx, kind) {
  const cache = caches.default;
  const hit = await cache.match(request);
  if (hit) return hit;

  let posts;
  try {
    posts = await fetchPosts();
  } catch {
    return new Response("feed temporarily unavailable\n", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const body = kind === "atom" ? buildAtom(posts) : buildRss(posts);
  const type = kind === "atom" ? "application/atom+xml" : "application/rss+xml";
  const res = new Response(body, {
    headers: {
      "content-type": type + "; charset=utf-8",
      "cache-control": `public, max-age=${TTL}, s-maxage=${TTL}`,
    },
  });
  ctx.waitUntil(cache.put(request, res.clone()));
  return res;
}

/* ─── router ──────────────────────────────────────────────────────────────── */

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/feed.xml") return serveFeed(request, ctx, "atom");
    if (pathname === "/rss.xml") return serveFeed(request, ctx, "rss");
    return counter(request, env);
  },
};
