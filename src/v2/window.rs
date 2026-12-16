//! C (windowed) and D (packed) runtime. One windowing implementation; the
//! only difference between C and D is the record representation behind
//! the accessor functions (`key`, `title`, `display`, `groupOf`, `unit`,
//! `sold`). Menu strings arrive only through the inert JSON payload.

use std::fmt::Write as _;

use super::emit::{Presentation, ScrollRoot};
use super::plan::{Element, Fragment, IrV2};
use crate::diagnostics::Diagnostic;
use crate::lower::strings;

fn js_str(s: &str) -> String {
    serde_json::to_string(s).expect("string serializes")
}

/// Payload field positions, mirroring `explain::payload`.
struct Fields {
    group: Option<usize>,
    unit: Option<usize>,
    sold: Option<usize>,
}

fn fields(ir: &IrV2) -> Fields {
    let k = &ir.kept;
    let mut next = 3;
    let mut take = |on: bool| {
        on.then(|| {
            next += 1;
            next - 1
        })
    };
    Fields {
        group: take(k.element(Element::RowGroup)),
        unit: take(k.element(Element::RowPurchase)),
        sold: take(k.element(Element::SoldOutLabel)),
    }
}

const DECODE_OBJECTS: &str = "// C: plain JS records.\n\
const recs = raw.map(r => ({ key: r[0], title: r[1], display: r[2]GROUP_FIELDUNIT_FIELDSOLD_FIELD }));\n\
raw = null;\n\
const N = recs.length;\n\
const key = i => recs[i].key, title = i => recs[i].title, display = i => recs[i].display;\n\
GROUP_ACCESSUNIT_ACCESSSOLD_ACCESS";

const DECODE_COLUMNS: &str = "// D: strings plus typed columns; parsed rows are dropped after packing.\n\
const N = raw.length, NONE = 0xFFFFFFFF;\n\
const keys = new Array(N), titles = new Array(N), displays = new Array(N);\n\
GROUP_COLSUNIT_COLSSOLD_COLS\
for (let i = 0; i < N; i++) {\n\
  const r = raw[i];\n\
  keys[i] = r[0]; titles[i] = r[1]; displays[i] = r[2];\n\
GROUP_PACKUNIT_PACKSOLD_PACK}\n\
raw = null;\n\
const key = i => keys[i], title = i => titles[i], display = i => displays[i];\n\
GROUP_ACCESSUNIT_ACCESSSOLD_ACCESS";

/// # Errors
/// Never in practice; kept fallible for parity with the full emitter.
// A linear template: splitting it would scatter one runtime across helpers.
#[allow(clippy::too_many_lines, clippy::many_single_char_names)]
pub fn emit_window_js(ir: &IrV2) -> Result<String, Diagnostic> {
    emit_window_js_with(ir, Presentation::V2)
}

/// The fixed-stride runtime for any presentation (C1 in Phase 3). With
/// `Presentation::V2` the output is byte-identical to Phase 2.
///
/// # Errors
/// See [`emit_window_js`].
#[allow(clippy::too_many_lines, clippy::many_single_char_names)]
pub fn emit_window_js_with(ir: &IrV2, pr: Presentation) -> Result<String, Diagnostic> {
    let doc = pr.root == ScrollRoot::Document;
    let s = strings(ir.document.lang);
    let f = fields(ir);
    let has = |x| ir.fragments.contains(&x);
    let packed = has(Fragment::Columns);
    let search = has(Fragment::FilterByName);
    let cats = has(Fragment::FilterByGroup);
    let cart = has(Fragment::Adjust);
    let filtering = search || cats;
    let sold = f.sold.is_some();
    let overscan = ir.geometry.map_or(super::WINDOW_OVERSCAN, |g| g.overscan);
    let stride = ir.geometry.map_or(super::WINDOW_STRIDE_PX, |g| g.stride_px);

    let mut js = String::from("\"use strict\";\n");
    let _ = writeln!(js, "const OVERSCAN = {overscan}, STRIDE0 = {stride};");
    if cart {
        let _ = writeln!(
            js,
            "const LIMIT = {}, CART = {}, PREFIX = {}, REMOVE = {}, ADD = {};",
            ir.limit.expect("cart implies limit"),
            js_str(&format!("{} · ", s.cart)),
            js_str(s.currency_prefix),
            js_str(&format!("{} ", s.remove)),
            js_str(&format!("{} ", s.add)),
        );
    }
    if sold {
        let _ = writeln!(js, "const SOLD = {};", js_str(s.sold_out));
    }
    let _ = writeln!(js, "const RESULTS = {};", js_str(" resultados"));
    js.push_str("const $ = id => document.getElementById(id);\n");
    let mut decl = vec![
        if pr.section {
            "list = $(\"list\")"
        } else {
            "list = $(\"rows\")"
        },
        "ul = $(\"rows\")",
        "live = $(\"count\")",
    ];
    if search {
        decl.push("q = $(\"q\")");
    }
    if cats {
        decl.push("group = $(\"group\")");
    }
    if filtering || ir.rows.is_empty() {
        decl.push("empty = $(\"empty\")");
    }
    if cart {
        decl.push("summary = $(\"summary\")");
    }
    let _ = writeln!(js, "const {};", decl.join(", "));
    js.push_str(
        "const dataNode = $(\"data\");\nlet raw = JSON.parse(dataNode.textContent);\ndataNode.remove();\n",
    );

    // Record representation (the only C/D difference).
    let template = if packed {
        DECODE_COLUMNS
    } else {
        DECODE_OBJECTS
    };
    let g = f.group.map(|i| i.to_string());
    let u = f.unit.map(|i| i.to_string());
    let so = f.sold.map(|i| i.to_string());
    let rep = |t: &str, k: &str, v: String| t.replace(k, &v);
    let mut d = template.to_owned();
    d = rep(
        &d,
        "GROUP_FIELD",
        g.as_ref()
            .map_or(String::new(), |i| format!(", group: r[{i}]")),
    );
    d = rep(
        &d,
        "UNIT_FIELD",
        u.as_ref()
            .map_or(String::new(), |i| format!(", unit: r[{i}]")),
    );
    d = rep(
        &d,
        "SOLD_FIELD",
        so.as_ref()
            .map_or(String::new(), |i| format!(", sold: r[{i}]")),
    );
    d = rep(
        &d,
        "GROUP_COLS",
        g.as_ref().map_or(String::new(), |_| {
            "const gi = new Uint16Array(N), groups = [], gmap = new Map();\n".into()
        }),
    );
    d = rep(
        &d,
        "UNIT_COLS",
        u.as_ref().map_or(String::new(), |_| {
            "const units = new Uint32Array(N);\n".into()
        }),
    );
    d = rep(
        &d,
        "SOLD_COLS",
        so.as_ref().map_or(String::new(), |_| {
            "const soldOut = new Uint8Array(N);\n".into()
        }),
    );
    d = rep(&d, "GROUP_PACK", g.as_ref().map_or(String::new(), |i| format!("  let k = gmap.get(r[{i}]);\n  if (k === undefined) {{ k = groups.length; groups.push(r[{i}]); gmap.set(r[{i}], k); }}\n  gi[i] = k;\n")));
    d = rep(
        &d,
        "UNIT_PACK",
        u.as_ref().map_or(String::new(), |i| {
            format!("  units[i] = r[{i}] === null ? NONE : r[{i}];\n")
        }),
    );
    d = rep(
        &d,
        "SOLD_PACK",
        so.as_ref()
            .map_or(String::new(), |i| format!("  soldOut[i] = r[{i}];\n")),
    );
    let access = |on: bool, c: &str, p: &str| {
        if on {
            if packed { p.to_owned() } else { c.to_owned() }
        } else {
            String::new()
        }
    };
    d = rep(
        &d,
        "GROUP_ACCESS",
        access(
            cats,
            "const groupOf = i => recs[i].group;\n",
            "const groupOf = i => groups[gi[i]];\n",
        ),
    );
    d = rep(
        &d,
        "UNIT_ACCESS",
        access(
            cart,
            "const unit = i => recs[i].unit === null ? -1 : recs[i].unit;\n",
            "const unit = i => units[i] === NONE ? -1 : units[i];\n",
        ),
    );
    d = rep(
        &d,
        "SOLD_ACCESS",
        access(
            sold,
            "const sold = i => recs[i].sold === 1;\n",
            "const sold = i => soldOut[i] === 1;\n",
        ),
    );
    js.push_str(&d);

    js.push_str("const matches = new Uint32Array(N);\nfor (let i = 0; i < N; i++) matches[i] = i;\nlet M = N;\n");
    if cart {
        js.push_str("const qty = new Uint8Array(N);\nlet count = 0, total = 0;\n");
        js.push_str(
            "const money = n => PREFIX + String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g, \".\");\n",
        );
    }
    if search {
        js.push_str("const norm = s => s.trim().toLowerCase().normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\");\n");
    }
    js.push_str(
        "let S = 0, first = 0, end = 0, pending = 0, fallback = false;\n\
const mounted = new Map(), pool = [];\n\
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;\n",
    );

    // Card shapes: 0 plain, 1 sold-out label, 2 purchasable.
    let mut shape = String::from("function shapeOf(i) {\n");
    if cart {
        shape.push_str("  if (unit(i) >= 0) return 2;\n");
    }
    if sold {
        shape.push_str("  if (sold(i)) return 1;\n");
    }
    shape.push_str("  return 0;\n}\n");
    js.push_str(&shape);
    js.push_str(
        "function build(li, shape) {\n\
  const h = document.createElement(\"h2\"), p = document.createElement(\"p\");\n\
  const kids = [h, p];\n",
    );
    if cart {
        js.push_str(
            "  if (shape === 2) {\n\
    const minus = document.createElement(\"button\"), n = document.createElement(\"span\"), plus = document.createElement(\"button\");\n\
    minus.dataset.step = \"-1\"; minus.textContent = \"\\u2212\"; plus.dataset.step = \"1\"; plus.textContent = \"+\";\n\
    kids.push(minus, \" \", n, \" \", plus);\n\
  }\n",
        );
    }
    if sold {
        js.push_str("  if (shape === 1) { const e = document.createElement(\"em\"); e.textContent = SOLD; kids.push(e); }\n");
    }
    js.push_str("  li.replaceChildren(...kids);\n  li._shape = shape;\n");
    if pr.shape_class() {
        js.push_str("  li.className = CLS[shape];\n");
    }
    js.push_str("}\n");
    if cart {
        js.push_str(
            "function paintQty(li, i) {\n\
  const c = li.children, v = qty[i];\n\
  c[3].textContent = String(v);\n\
  c[2].disabled = v === 0;\n\
  c[4].disabled = v === LIMIT;\n\
}\n",
        );
    }
    js.push_str(
        "function bind(li, pos) {\n\
  const i = matches[pos], shape = shapeOf(i);\n\
  if (li._shape !== shape) build(li, shape);\n\
  li._i = i; li._pos = pos;\n\
  li.setAttribute(\"aria-posinset\", pos + 1);\n\
  li.setAttribute(\"aria-setsize\", M);\n\
  li.dataset.key = key(i);\n\
  const c = li.children, t = title(i);\n\
  c[0].textContent = t;\n\
  c[1].textContent = display(i);\n",
    );
    if cart {
        js.push_str(
            "  if (shape === 2) {\n\
    c[2].setAttribute(\"aria-label\", REMOVE + t);\n\
    c[4].setAttribute(\"aria-label\", ADD + t);\n\
    paintQty(li, i);\n\
  }\n",
        );
    }
    js.push_str("}\n");

    if doc {
        js.push_str("const ulTop = () => ul.getBoundingClientRect().top + scrollY;\n");
    }
    if pr.shape_class() {
        js.push_str("const CLS = [\"\", \"x\", \"b\"];\n");
    }
    let update_head = if doc {
        "function update() {\n  pending = 0;\n  if (!S) S = measure();\n  const H = innerHeight, y = scrollY - ulTop();"
    } else {
        "function update() {\n  pending = 0;\n  if (!S) S = measure();\n  const H = list.clientHeight, y = list.scrollTop;"
    };
    js.push_str(&RUNTIME_CORE.replace("UPDATE_HEAD", update_head));

    // Adopt baked cold-window cards.
    js.push_str(
        "for (const li of [...ul.children]) {\n\
  const pos = Number(li.getAttribute(\"aria-posinset\")) - 1;\n\
  li._i = pos; li._pos = pos;\n\
  li._shape = li.querySelector(\"button\") ? 2 : li.querySelector(\"em\") ? 1 : 0;\n\
  mounted.set(pos, li);\n\
}\n",
    );
    if filtering {
        let mut p = String::from("function filter() {\n");
        if search {
            p.push_str("  const query = norm(q.value);\n");
        }
        if cats {
            p.push_str("  const g = group.value;\n");
        }
        p.push_str("  let m = 0;\n  for (let i = 0; i < N; i++) {\n    if (");
        let mut preds = Vec::new();
        if cats {
            preds.push("(!g || groupOf(i) === g)");
        }
        if search {
            preds.push("(!query || norm(title(i)).includes(query))");
        }
        p.push_str(&preds.join(" && "));
        p.push_str(
            ") matches[m++] = i;\n  }\n\
  M = m;\n\
  empty.hidden = M !== 0;\n\
  live.textContent = M + RESULTS;\n\
  for (const li of mounted.values()) { li.remove(); pool.push(li); }\n\
  mounted.clear();\n\
  RESET\n\
  now();\n\
}\n",
        );
        let reset = if doc {
            "if (scrollY > ulTop()) scrollTo(0, ulTop());"
        } else {
            "list.scrollTop = 0;"
        };
        js.push_str(&p.replace("RESET", reset));
    }
    if cart {
        js.push_str(
            r#"function adjust(event) {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const li = button.parentElement, i = li._i;
  if (i === undefined) return;
  const u = unit(i);
  if (u < 0) return;
  const step = Number(button.dataset.step), next = qty[i] + step;
  if (next < 0 || next > LIMIT) return;
  qty[i] = next;
  count += step;
  total += step * u;
  paintQty(li, i);
  summary.textContent = CART + count + " · " + money(total);
}
"#,
        );
    }
    if search {
        js.push_str("q.addEventListener(\"input\", filter);\n");
    }
    if cats {
        js.push_str("group.addEventListener(\"change\", filter);\n");
    }
    if cart {
        js.push_str("ul.addEventListener(\"click\", adjust);\n");
    }
    if doc {
        js.push_str("addEventListener(\"scroll\", schedule, { passive: true });\naddEventListener(\"resize\", schedule);\n");
    } else {
        js.push_str("list.addEventListener(\"scroll\", schedule, { passive: true });\n");
    }
    let jump = if doc {
        "  scrollTo(0, ulTop() + Math.max(0, li._pos * S - innerHeight / 2));\n"
    } else {
        "  list.scrollTop = Math.max(0, li._pos * S - list.clientHeight / 2);\n"
    };
    js.push_str("ul.addEventListener(\"focusin\", now);\nlist.addEventListener(\"keydown\", event => {\n  if (event.key !== \"Tab\") return;\n  const li = pinned();\n  if (!li || (li._pos >= first && li._pos < end)) return;\n");
    js.push_str(jump);
    js.push_str("  now();\n});\n");
    js.push_str(
        r#"const ro = new ResizeObserver(() => { S = 0; schedule(); });
ro.observe(list);
addEventListener("pagehide", () => { if (pending) cancelAnimationFrame(pending); ro.disconnect(); });
"#,
    );
    if filtering {
        // Re-apply browser-restored filter values (back/forward), like A.
        let cond = match (search, cats) {
            (true, true) => "q.value || group.value",
            (true, false) => "q.value",
            _ => "group.value",
        };
        let _ = writeln!(js, "if ({cond}) filter(); else now();");
    } else {
        js.push_str("now();\n");
    }
    Ok(js)
}

const RUNTIME_CORE: &str = r##"function measure() {
  for (const li of mounted.values()) return li.getBoundingClientRect().height || STRIDE0;
  return S || STRIDE0;
}
function pinned() {
  const a = document.activeElement;
  return a && a !== ul && ul.contains(a) ? a.closest("#rows > li") : null;
}
UPDATE_HEAD
  let f = 0, e = M;
  if (!fallback) {
    f = clamp(Math.floor(y / S) - OVERSCAN, 0, M);
    e = clamp(Math.ceil((y + H) / S) + OVERSCAN, f, M);
  }
  const pin = pinned();
  for (const [pos, li] of mounted) {
    if ((pos < f || pos >= e) && li !== pin) { mounted.delete(pos); li.remove(); pool.push(li); }
  }
  for (let pos = f; pos < e; pos++) {
    if (!mounted.has(pos)) { const li = pool.pop() || document.createElement("li"); bind(li, pos); mounted.set(pos, li); }
  }
  const order = [...mounted.keys()].sort((a, b) => a - b);
  let cursor = ul.firstElementChild;
  for (const pos of order) {
    const li = mounted.get(pos);
    if (li === cursor) cursor = cursor.nextElementSibling; else ul.insertBefore(li, cursor);
  }
  const pp = pin ? pin._pos : -1;
  const above = pp >= 0 && pp < f ? 1 : 0, below = pp >= e ? 1 : 0;
  ul.style.paddingTop = (f - above) * S + "px";
  ul.style.paddingBottom = (M - e - below) * S + "px";
  first = f; end = e;
  if (!fallback) {
    for (const li of mounted.values()) {
      if (Math.abs(li.getBoundingClientRect().height - S) > 0.5) {
        fallback = true;
        document.documentElement.dataset.windowFallback = "card-height";
        console.warn("pedila: card height differs from stride; mounting all rows");
        update();
        return;
      }
    }
  }
}
function schedule() { if (!pending) pending = requestAnimationFrame(update); }
function now() { if (pending) cancelAnimationFrame(pending); update(); }
"##;
