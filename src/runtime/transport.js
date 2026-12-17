// Flyntr transport adapter (API mode, loopback only). Decode, validate,
// cancel, reconcile versions and report errors. The view adapter supplies
// vDecode (record object -> record array), vLoaded (after a full load),
// applyRecords(list, removedIds, local) and, for tables, drafts/active.
// Generated constants: ENDPOINT, API_FIELDS [[name, kind, min, max]],
// API_AT_MOST [[field, boundField]], API_ENUMS {field: [ids]}, MAX_RECORDS,
// REV (row revision field index or -1), T (strings).
//
// Limits (all bounded): one active snapshot (recs); at most one in-flight
// read (older reads are aborted, and a late result is ignored by
// generation); at most one in-flight write per ID (writes); a tombstone
// list of deleted IDs capped at MAX_TOMB, oldest evicted first. No
// response bodies are retained after they are applied.
const READ_TIMEOUT = 10000, WRITE_TIMEOUT = 4000, MAX_TOMB = 1024;
const stateEl = $("state");
let tState = "idle", readGen = 0, readCtl = null, snapRev = -1, everLoaded = false, retryBtn = null;
const writes = new Map(); // id -> {before, f, v, expected, ctl, newer}
const tomb = new Map(); // id -> revision at deletion (insertion order = age)
const tTimeline = []; // bounded log of transport events (last 200)
const xstats = { reads: 0, readsIgnored: 0, readsAborted: 0, writes: 0, conflicts: 0, rollbacks: 0, rereads: 0, invalid: 0, netMs: 0, decodeMs: 0, applyMs: 0 };
const tPending = id => writes.has(id);
function log(ev) { tTimeline.push([Math.round(performance.now()), ev]); if (tTimeline.length > 200) tTimeline.shift(); }
function setState(s, text) {
  tState = s;
  document.documentElement.dataset.load = s;
  if (stateEl) stateEl.textContent = text ?? "";
  if (s === "failure") {
    if (!retryBtn) { retryBtn = document.createElement("button"); retryBtn.type = "button"; retryBtn.textContent = T.retry; retryBtn.addEventListener("click", () => tLoad()); }
    stateEl?.after(retryBtn);
  } else retryBtn?.remove();
}
const bad = m => { throw new Error(m); };
// Validate one record object; returns the record array.
function tCheck(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) bad("record");
  const keys = Object.keys(o);
  if (keys.length !== API_FIELDS.length) bad("fields");
  const r = new Array(API_FIELDS.length);
  for (let i = 0; i < API_FIELDS.length; i++) {
    const [name, kind, min, max] = API_FIELDS[i], v = o[name];
    if (kind === "int") { if (!Number.isSafeInteger(v) || v < min || v > max) bad(name); }
    else if (kind === "bool") { if (typeof v !== "boolean") bad(name); }
    else if (kind === "id") { if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) bad(name); }
    else if (typeof v !== "string" || !v.trim()) bad(name);
    if (kind === "enum" && !API_ENUMS[i].includes(v)) bad(name);
    r[i] = v;
  }
  for (const [f, b] of API_AT_MOST) if (r[f] > r[b]) bad(API_FIELDS[f][0]);
  return r;
}
function tSnapshot(body) {
  if (!body || typeof body !== "object" || !Number.isSafeInteger(body.revision) || !Array.isArray(body.items)) bad("snapshot");
  if (body.items.length > MAX_RECORDS) bad("too many records");
  const seen = new Set(), out = [];
  for (const o of body.items) { tCheck(o); if (seen.has(o[API_FIELDS[KEY][0]])) bad("duplicate key"); seen.add(o[API_FIELDS[KEY][0]]); out.push(o); }
  return out;
}
async function fetchJson(url, init, ms) {
  const ctl = init.signal ? null : new AbortController();
  const signal = init.signal || ctl.signal;
  const timer = setTimeout(() => (ctl || init.ctl)?.abort(new DOMException("timeout", "TimeoutError")), ms);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { ...init, signal, headers: { "content-type": "application/json" }, cache: "no-store" });
    const text = await res.text();
    const t1 = performance.now();
    xstats.netMs = t1 - t0;
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = undefined; }
    xstats.decodeMs = performance.now() - t1;
    return { status: res.status, body };
  } finally { clearTimeout(timer); }
}

// ----------------------------------------------------------------- reads
async function tLoad() {
  const gen = ++readGen;
  if (readCtl) { readCtl.abort(); xstats.readsAborted++; }
  const ctl = readCtl = new AbortController();
  xstats.reads++;
  setState(everLoaded ? "refreshing" : "loading", everLoaded ? T.refreshing : T.loading);
  log("read " + gen);
  let res;
  try { res = await fetchJson(ENDPOINT, { signal: ctl.signal, ctl }, READ_TIMEOUT); }
  catch (e) {
    if (gen !== readGen) { xstats.readsIgnored++; return; }
    readCtl = null;
    return readFailed(e.name === "TimeoutError" || e.message === "timeout" ? "timeout" : "network");
  }
  // Ignore late results independently of cancellation.
  if (gen !== readGen) { xstats.readsIgnored++; log("ignore " + gen); return; }
  readCtl = null;
  if (res.status !== 200 || res.body === undefined) return readFailed("http " + res.status);
  let items;
  try { items = tSnapshot(res.body); } catch (e) { xstats.invalid++; return readFailed("invalid " + e.message, T.invalidData); }
  if (res.body.revision < snapRev) { xstats.readsIgnored++; log("older snapshot " + res.body.revision); return setState(M ? "ready" : "empty", M ? "" : T.empty); }
  const t0 = performance.now();
  applySnapshot(items, res.body.revision);
  xstats.applyMs = performance.now() - t0;
  setState(M ? "ready" : "empty", M ? "" : T.empty);
  log("applied " + gen + " rev " + res.body.revision);
}
function readFailed(why, text) {
  log("read failed " + why);
  // Keep the last good data and say it is stale.
  setState("failure", everLoaded ? (text || T.failed) + " · " + T.stale : text || T.failedEmpty);
}
function applySnapshot(items, rev) {
  snapRev = rev;
  if (!everLoaded) {
    everLoaded = true;
    cLoad(items.map(o => vDecode(o)));
    rGrow();
    vLoaded();
    rRefresh("top");
    return;
  }
  const rk = REV, list = [], present = new Set();
  for (const o of items) {
    const r = vDecode(o), id = r[KEY];
    present.add(id);
    const tr = tomb.get(id);
    if (tr !== undefined) { if (rk >= 0 && r[rk] > tr) tomb.delete(id); else continue; } // no silent resurrection
    const s = slotOf.get(id), cur = s === undefined || !alive[s] ? null : recs[s];
    const p = writes.get(id);
    if (p) { if (rk < 0 || r[rk] > p.expected) p.newer = r; continue; } // reconciled when the write settles
    if (cur && rk >= 0 && r[rk] < cur[rk]) continue; // never overwrite a newer row revision
    if (cur && sameRec(cur, r)) continue;
    list.push(r);
  }
  const removed = [];
  for (let s = 0; s < N; s++) if (alive[s] && !present.has(recs[s][KEY]) && !writes.has(recs[s][KEY])) removed.push(recs[s][KEY]);
  for (const id of removed) bury(id, rk >= 0 ? recs[slotOf.get(id)][rk] : 0);
  if (list.length || removed.length) applyRecords(list, removed, false);
}
function sameRec(a, b) { for (let i = 0; i < API_FIELDS.length; i++) if (a[i] !== b[i]) return false; return true; }
function bury(id, rev) { tomb.delete(id); tomb.set(id, rev); if (tomb.size > MAX_TOMB) tomb.delete(tomb.keys().next().value); }

// ---------------------------------------------------------------- writes
// Optimistic: the row and dependent totals change once, now. The prior
// committed version is kept until the server answers.
function tPatch(s, f, v) {
  const id = recs[s][KEY];
  if (writes.has(id)) return false;
  const before = recs[s].slice(0, DERIVED_AT), next = before.slice();
  next[f] = v;
  const ctl = new AbortController();
  const p = { before, f, v, expected: REV >= 0 ? before[REV] : 0, ctl, newer: null };
  writes.set(id, p);
  xstats.writes++;
  applyRecords([next], [], true);
  log("patch " + id + " " + API_FIELDS[f][0] + "=" + v);
  const body = { expectedRevision: p.expected };
  body[API_FIELDS[f][0]] = v;
  fetchJson(ENDPOINT + "/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(body), signal: ctl.signal, ctl }, WRITE_TIMEOUT)
    .then(res => settle(id, p, res), e => uncertain(id, p, e));
  return true;
}
function settle(id, p, res) {
  if (writes.get(id) !== p) return;
  if (res.status === 200) {
    let r;
    try { r = vDecode(res.body); tCheck(res.body); } catch { xstats.invalid++; return uncertain(id, p, new Error("invalid")); }
    writes.delete(id);
    log("ok " + id);
    return applyRecords([newest(r, p.newer)], [], false);
  }
  if (res.status === 409 && res.body && res.body.current) {
    xstats.conflicts++;
    let cur;
    try { tCheck(res.body.current); cur = vDecode(res.body.current); } catch { return uncertain(id, p, new Error("invalid")); }
    writes.delete(id);
    // A 409 whose current record already holds exactly our value one revision
    // after the expected one is our own write seen twice (an ack lost on a
    // reset connection that the browser's network stack re-sent): committed.
    if (REV >= 0 && cur[REV] === p.expected + 1 && cur[p.f] === p.v) {
      log("committed (409 echo) " + id);
      return applyRecords([cur], [], false);
    }
    log("conflict " + id);
    applyRecords([cur], [], false);
    // Keep the user's input, show the server value, require an explicit retry.
    if (!active || active.id === id) {
      drafts.set(id, { f: p.f, text: String(p.v), err: T.conflict.replace("{v}", group3(cur[p.f])) });
      active = { id, f: p.f };
      rRebind(slotOf.get(id));
    }
    return;
  }
  if (res.status === 404) { writes.delete(id); log("gone " + id); bury(id, p.expected); say(T.deleted); return applyRecords([], [id], false); }
  // 422, 500 and other definite failures: roll back this mutation only.
  rollback(id, p, T.saveFailed);
}
function rollback(id, p, text) {
  writes.delete(id);
  xstats.rollbacks++;
  log("rollback " + id);
  applyRecords([p.newer || p.before], [], false);
  say(text);
}
// Timeout, dropped response or network error: the write may have
// committed. Re-read the record before deciding; never re-send the PATCH.
async function uncertain(id, p, e) {
  if (writes.get(id) !== p) return;
  xstats.rereads++;
  log("uncertain " + id + " " + (e && e.name));
  let res;
  try { res = await fetchJson(ENDPOINT + "/" + encodeURIComponent(id), {}, READ_TIMEOUT); } catch { return rollback(id, p, T.saveFailed); }
  if (writes.get(id) !== p) return;
  if (res.status === 404) { writes.delete(id); bury(id, p.expected); say(T.deleted); return applyRecords([], [id], false); }
  let r;
  try { tCheck(res.body); r = vDecode(res.body); } catch { return rollback(id, p, T.saveFailed); }
  writes.delete(id);
  const committed = REV >= 0 ? r[REV] > p.expected && r[p.f] === p.v : r[p.f] === p.v;
  log((committed ? "committed " : "not applied ") + id);
  applyRecords([r], [], false);
  if (!committed) say(T.saveFailed);
}
function newest(a, b) { return !b || (REV >= 0 && a[REV] >= b[REV]) ? a : b; }
function tStart() {
  const btn = $("refresh");
  btn?.addEventListener("click", () => tLoad());
  addEventListener("pagehide", tDispose);
  tLoad();
}
function tDispose() {
  readGen++;
  readCtl?.abort();
  for (const p of writes.values()) p.ctl.abort();
  writes.clear();
}
