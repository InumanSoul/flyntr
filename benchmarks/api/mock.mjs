// Deterministic local inventory API (loopback only, synthetic data).
//   GET   /v1/products        -> {revision, items}
//   GET   /v1/products/{id}   -> item (404 if missing)
//   PATCH /v1/products/{id}   {expectedRevision, onHand?, unitPrice?}
//         -> 200 item | 409 {current} | 422 {error} | 404
// The store is resettable and seeded. A scripted scheduler decides each
// response: ok, delay(ms), hold(tag) until released, drop (apply, then
// never answer: a lost acknowledgement; the client times out), reset (apply,
// then destroy the socket; Chrome may transparently re-send the request on a
// reused connection, which is recorded), malformed, http(status),
// or never (no answer; the client times out). Every request is recorded in
// a replayable timeline with network wait, server time and outcome.
const MAX = { onHand: 100000, unitPrice: 1000000 };

export function createMock(data) {
  let store, revision, clock, script, holds, timeline, seq;
  function reset(d = data) {
    store = new Map(d.items.map(it => [it.id, { ...it }]));
    revision = 1; clock = 0; script = []; holds = new Map(); timeline = []; seq = 0;
  }
  reset();
  const now = () => { clock++; return new Date(Date.UTC(2026, 11, 1, 0, clock)).toISOString().replace(".000", ""); };
  const kindOf = (method, path) => method + " " + (path === "/v1/products" ? "list" : "item");
  // Next scripted action for this request kind (first match wins, consumed).
  function take(kind, id) {
    const i = script.findIndex(s => s.kind === kind && (!s.id || s.id === id));
    return i < 0 ? { action: "ok" } : script.splice(i, 1)[0];
  }
  function send(res, status, body, raw) {
    if (res.destroyed) return;
    const text = raw ?? JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  }
  function respond(rec, req, res, path, body) {
    const m = path.match(/^\/v1\/products(?:\/([A-Za-z0-9_-]+))?$/);
    if (!m) return [404, { error: "route" }];
    const id = m[1];
    if (req.method === "GET" && !id) return [200, { revision, items: [...store.values()] }];
    if (req.method === "GET") return store.has(id) ? [200, store.get(id)] : [404, { error: "missing" }];
    if (req.method !== "PATCH" || !id) return [405, { error: "method" }];
    if (!store.has(id)) return [404, { error: "missing" }];
    let b;
    try { b = JSON.parse(body); } catch { return [422, { error: "json" }]; }
    if (!b || typeof b !== "object" || Array.isArray(b) || !Number.isSafeInteger(b.expectedRevision)) return [422, { error: "expectedRevision" }];
    const keys = Object.keys(b).filter(k => k !== "expectedRevision");
    if (!keys.length || keys.some(k => !(k in MAX))) return [422, { error: "fields" }];
    const cur = store.get(id);
    for (const k of keys) if (!Number.isSafeInteger(b[k]) || b[k] < 0 || b[k] > MAX[k]) return [422, { error: k }];
    if ((b.onHand ?? cur.onHand) < cur.reserved) return [422, { error: "onHand below reserved" }];
    if (b.expectedRevision !== cur.revision) return [409, { current: cur }];
    const next = { ...cur, revision: cur.revision + 1, updated: now() };
    for (const k of keys) next[k] = b[k];
    store.set(id, next);
    revision++;
    rec.committed = true;
    return [200, next];
  }
  async function handle(req, res, path) {
    const t0 = performance.now();
    let body = "";
    for await (const c of req) body += c;
    const id = path.split("/")[3];
    const kind = kindOf(req.method, path.split("/").length > 3 ? "/x" : path);
    const step = take(kind, id);
    const rec = { seq: ++seq, t: Math.round(t0), kind, id: id || null, action: step.action, tag: step.tag || null, status: null, committed: false };
    timeline.push(rec);
    if (step.action === "hold") await new Promise(r => holds.set(step.tag, r));
    if (step.action === "delay") await new Promise(r => setTimeout(r, step.ms));
    if (step.action === "never") return;
    if (step.action === "http") { rec.status = step.status; return send(res, step.status, { error: "scripted" }); }
    // The snapshot is taken when the (possibly delayed) response is produced.
    const [status, out] = respond(rec, req, res, path, body);
    rec.status = status;
    rec.serverMs = +(performance.now() - t0).toFixed(1);
    if (step.action === "drop") { rec.status = "dropped"; return; } // applied, never answered
    if (step.action === "reset") { rec.status = "reset"; res.socket?.destroy(); return; }
    if (step.action === "malformed") return send(res, 200, null, step.body ?? "{\"revision\":");
    send(res, status, out);
  }
  return {
    handle, reset,
    schedule: steps => { script.push(...steps); },
    release: tag => { const r = holds.get(tag); holds.delete(tag); r?.(); return !!r; },
    mutate: (id, patch) => { const cur = store.get(id); store.set(id, { ...cur, ...patch, revision: cur.revision + 1, updated: now() }); revision++; return store.get(id); },
    remove: id => { store.delete(id); revision++; },
    item: id => store.get(id),
    timeline: () => timeline.map(x => ({ ...x })),
    pendingScript: () => script.length,
  };
}
