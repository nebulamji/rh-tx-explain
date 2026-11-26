// Serves this checkout's worker on http://127.0.0.1:PORT (default 8788) with an in-memory KV and live upstreams, so
// evals/airport-eval.mjs can score a branch before it ships: EVAL_BASE=http://127.0.0.1:8788 node evals/airport-eval.mjs
import http from 'node:http';
const {default: worker} = await import(new URL('../worker.mjs', import.meta.url));
import fs from 'node:fs';
// [vars] from wrangler.toml, as production has them (secrets stay out: paid paths answer 402 or fail closed).
const toml = fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'), vars = {};
const sec = toml.split(/^\[vars\]\s*$/m)[1]?.split(/^\[/m)[0] || '';
for (const ln of sec.split('\n')) { const m = ln.match(/^\s*([A-Z0-9_]+)\s*=\s*"([^"]*)"/); if (m) vars[m[1]] = m[2]; }
const m = new Map(), env = {...vars, USAGE: {get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }}};
const port = Number(process.env.PORT || 8788);
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await worker.fetch(new Request(`http://127.0.0.1:${port}${req.url}`, {method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body}), env, {waitUntil: () => {}});
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log('serving on', port));
