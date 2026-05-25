// Tiny global visitor counter for davidlewis.xyz.
//
// One KV key, read-increment-write, CORS-open GET. Deployed SEPARATELY from the
// static site (see README.md) — the site repo itself stays build-step-free; this
// is the one bit of backend, and the page degrades gracefully without it.
//
// Accuracy note: KV is eventually consistent, so two simultaneous loads can both
// read N and write N+1 (one undercount). For a personal hit counter that's fine —
// they were never precise. Use Durable Objects if you ever want exactness.

const SEED = 249; // continues from the old placeholder's last visible value
const KEY = "hits";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "cache-control": "no-store",
};

export default {
  async fetch(request, env) {
    if (request.method !== "GET") {
      return new Response(null, { status: 204, headers: CORS });
    }
    const current = parseInt(await env.HITS.get(KEY), 10);
    const n = (Number.isFinite(current) ? current : SEED) + 1;
    await env.HITS.put(KEY, String(n));
    return Response.json({ n }, { headers: CORS });
  },
};
