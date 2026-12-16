//! v2 emission. Consumes only the optimized [`IrV2`]: every conditional
//! below asks the plan whether an item was kept, never the source flags.

use std::fmt::Write as _;

use flate2::{Compression, GzBuilder};

use super::plan::{Element, Fragment, IrV2, Output, Strategy, StyleGroup};
use crate::diagnostics::{Code, Diagnostic};
use crate::emit::{escape_attr, escape_text};
use crate::ir::{Handler, Write};
use crate::lower::{format_pyg, strings};

/// Pinned deterministic compressor for budgets: gzip via `miniz_oxide`
/// (flate2 rust backend), level 9, mtime 0, OS byte 255.
pub fn gzip_len(bytes: &[u8]) -> u64 {
    use std::io::Write as _;
    let mut enc = GzBuilder::new()
        .mtime(0)
        .operating_system(255)
        .write(Vec::new(), Compression::new(9));
    enc.write_all(bytes).expect("in-memory write");
    enc.finish().expect("in-memory finish").len() as u64
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactsV2 {
    /// Output name and bytes, in plan order.
    pub files: Vec<(&'static str, Vec<u8>)>,
}

impl ArtifactsV2 {
    pub fn get(&self, name: &str) -> Option<&[u8]> {
        self.files
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, b)| b.as_slice())
    }
}

// ----------------------------------------------------------------- CSS

const CSS_BASE: &str = "[hidden]{display:none!important}\n\
body{font:1rem system-ui;color:#291641;background:#faf8ff;margin:5vw}\n\
main{max-width:60rem;margin:auto}\n\
#list{height:70vh;overflow:auto;border:1px solid #e8def4;border-radius:1rem;background:white}\n\
ul{list-style:none;margin:0;padding:0}\n\
li{box-sizing:border-box;min-height:5rem;padding:.5rem 1rem;border-bottom:1px solid #e8def4;display:grid;grid-template-columns:1fr auto auto auto;align-items:center;column-gap:.75rem}\n\
h2{font-size:1rem;margin:0}\n\
h2,li p{grid-column:1}\n\
li p{margin:0}\n\
li em{grid-column:2/5;grid-row:1/3}\n";
const CSS_LABEL: &str = "label{display:inline-block;margin:.3rem}\n";
const CSS_FIELD: &str =
    "{font:inherit;padding:.65rem;border:1px solid #8568a3;border-radius:.6rem}\n";
const CSS_CART: &str = "button{font:inherit;padding:.4rem;border:1px solid #8568a3;border-radius:.6rem;min-width:44px;min-height:44px;background:#5926af;color:white}\n\
button:disabled{background:#eee;color:#59545f}\n\
li button,li span{grid-row:1/3}\n\
li [data-step=\"-1\"]{grid-column:2}\n\
li span{grid-column:3;min-width:1.5em;text-align:center}\n\
li [data-step=\"1\"]{grid-column:4}\n";
const CSS_DEFERRED: &str =
    "li{content-visibility:auto;contain-intrinsic-size:auto calc(4rem - 1px)}\n";
const CSS_WINDOW: &str = ".sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n";

pub fn emit_css(ir: &IrV2) -> String {
    let mut c = String::from(CSS_BASE);
    let search = ir.styles.contains(&StyleGroup::Search);
    let cats = ir.styles.contains(&StyleGroup::Categories);
    if search || cats {
        c.push_str(CSS_LABEL);
        let sel: Vec<&str> = [(search, "input"), (cats, "select")]
            .into_iter()
            .filter_map(|(on, s)| on.then_some(s))
            .collect();
        c.push_str(&sel.join(","));
        c.push_str(CSS_FIELD);
    }
    if ir.styles.contains(&StyleGroup::Cart) {
        c.push_str(CSS_CART);
    }
    if ir.styles.contains(&StyleGroup::Deferred) {
        c.push_str(CSS_DEFERRED);
    }
    if ir.styles.contains(&StyleGroup::Window) {
        c.push_str(CSS_WINDOW);
    }
    c
}

// ---------------------------------------------------------------- HTML

/// Inert JSON for a `<script type="application/json">` block: every `<`
/// is escaped so menu text cannot terminate the element.
pub fn inert_json(v: &serde_json::Value) -> String {
    serde_json::to_string(v)
        .expect("value serializes")
        .replace('<', "\\u003c")
}

pub fn emit_html(ir: &IrV2) -> String {
    let s = strings(ir.document.lang);
    let k = &ir.kept;
    let mut h = String::with_capacity(1024 + ir.rows.len() * 300);
    h.push_str("<!doctype html>\n<html lang=\"");
    escape_attr(ir.document.lang.as_str(), &mut h);
    h.push_str("\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
    escape_text(&ir.document.title, &mut h);
    h.push_str("</title>\n<link rel=\"stylesheet\" href=\"app.css\">");
    if k.element(Element::ScriptTag) {
        h.push_str("<script defer src=\"app.js\"></script>");
    }
    h.push_str("\n<main><h1>");
    escape_text(&ir.document.title, &mut h);
    h.push_str("</h1>\n");
    if k.element(Element::SearchControl) {
        h.push_str("<label>");
        escape_text(s.search, &mut h);
        h.push_str(" <input type=\"search\" id=\"q\"></label>\n");
    }
    if let (true, Some(options)) = (k.element(Element::CategorySelect), &ir.options) {
        h.push_str("<label>");
        escape_text(s.category, &mut h);
        h.push_str(" <select id=\"group\">");
        for o in options {
            h.push_str("<option value=\"");
            escape_attr(&o.value, &mut h);
            h.push_str("\">");
            escape_text(&o.label, &mut h);
            h.push_str("</option>");
        }
        h.push_str("</select></label>\n");
    }
    if k.element(Element::Summary) {
        h.push_str("<p id=\"summary\" role=\"status\">");
        escape_text(s.cart, &mut h);
        h.push_str(" · 0 · ");
        escape_text(&format_pyg(s.currency_prefix, 0), &mut h);
        h.push_str("</p>\n");
    }
    if k.element(Element::EmptyStatus) {
        h.push_str("<p id=\"empty\" role=\"status\"");
        if !ir.rows.is_empty() {
            h.push_str(" hidden");
        }
        h.push('>');
        escape_text(s.empty, &mut h);
        h.push_str("</p>\n");
    }
    if k.element(Element::ResultCount) {
        h.push_str("<p id=\"count\" class=\"sr\" role=\"status\"></p>\n");
    }
    h.push_str("<section id=\"list\" aria-label=\"");
    escape_attr(s.products, &mut h);
    h.push_str("\" tabindex=\"0\"><ul id=\"rows\"");
    if ir.strategy.is_windowed() {
        let rest = ir.rows.len() - cold_count(ir);
        let stride = ir.geometry.map_or(super::WINDOW_STRIDE_PX, |g| g.stride_px);
        let _ = write!(
            h,
            " style=\"padding-bottom:{}px\"",
            rest as u64 * u64::from(stride)
        );
    }
    h.push_str(">\n");
    if ir.strategy.is_windowed() {
        // Bake the cold window (positions 0..K) so the first viewport needs no
        // script; the runtime adopts these nodes and binds the rest from the
        // inert payload.
        let n = ir.rows.len();
        let k = cold_count(ir);
        for (pos, r) in ir.rows.iter().take(k).enumerate() {
            row_html(&mut h, ir, r, Some((pos, n)));
        }
        h.push_str("</ul></section>\n<script type=\"application/json\" id=\"data\">");
        h.push_str(&inert_json(&super::explain::payload(ir)));
        h.push_str("</script></main></html>\n");
        return h;
    }
    for r in &ir.rows {
        row_html(&mut h, ir, r, None);
    }
    h.push_str("</ul></section></main></html>\n");
    h
}

/// Cards baked into a windowed document: the visible rows for the declared
/// maximum viewport plus one overscan side.
pub fn cold_count(ir: &IrV2) -> usize {
    let g = ir.geometry.unwrap_or(super::plan::Geometry {
        overscan: super::WINDOW_OVERSCAN,
        stride_px: super::WINDOW_STRIDE_PX,
    });
    let h = super::explain::DECLARED_MAX_VIEWPORT_PX * 7 / 10;
    let visible = usize::try_from(h.div_ceil(u64::from(g.stride_px))).unwrap_or(usize::MAX);
    ir.rows.len().min(visible + usize::from(g.overscan))
}

fn row_html(h: &mut String, ir: &IrV2, r: &super::plan::RowV2, pos: Option<(usize, usize)>) {
    let s = strings(ir.document.lang);
    let k = &ir.kept;
    h.push_str("<li");
    if let Some((p, n)) = pos {
        let _ = write!(
            h,
            " aria-posinset=\"{}\" aria-setsize=\"{n}\" data-key=\"",
            p + 1
        );
        escape_attr(&r.key, h);
        h.push('"');
    }
    if let (true, Some(g)) = (k.element(Element::RowGroup) && pos.is_none(), &r.group) {
        h.push_str(" data-group=\"");
        escape_attr(g, h);
        h.push('"');
    }
    let unit = r.unit.flatten().filter(|_| k.element(Element::RowPurchase));
    if let (Some(u), None) = (unit, pos) {
        let _ = write!(h, " data-unit=\"{u}\"");
    }
    h.push_str("><h2>");
    escape_text(&r.title, h);
    h.push_str("</h2><p>");
    escape_text(&r.display, h);
    h.push_str("</p>");
    if unit.is_some() {
        h.push_str("<button disabled data-step=\"-1\" aria-label=\"");
        escape_attr(s.remove, h);
        h.push(' ');
        escape_attr(&r.title, h);
        h.push_str("\">\u{2212}</button> <span>0</span> <button data-step=\"1\" aria-label=\"");
        escape_attr(s.add, h);
        h.push(' ');
        escape_attr(&r.title, h);
        h.push_str("\">+</button>");
    } else if r.sold_out && k.element(Element::SoldOutLabel) {
        h.push_str("<em>");
        escape_text(s.sold_out, h);
        h.push_str("</em>");
    }
    h.push_str("</li>\n");
}

/// Exact element count of the emitted document: start tags (all text is
/// escaped, so `<` + letter only occurs in tags) plus the parser-implied
/// `head` and `body`.
pub fn count_elements(html: &str) -> u64 {
    let b = html.as_bytes();
    let tags = b
        .windows(2)
        .filter(|w| w[0] == b'<' && w[1].is_ascii_alphabetic())
        .count() as u64;
    tags + 2
}

// ------------------------------------------------------------------ JS

/// A JS fragment and the writes it performs (asserted against effects).
struct Js {
    code: &'static str,
    handler: Option<Handler>,
    writes: &'static [Write],
}

const NORMALIZE: Js = Js {
    code: "const norm = s => s.trim().toLowerCase().normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\");\n",
    handler: None,
    writes: &[],
};

const MONEY: Js = Js {
    code: "const money = n => PREFIX + String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g, \".\");\n",
    handler: None,
    writes: &[],
};

const ADJUST_FULL: Js = Js {
    code: r#"function adjust(event) {
  const button = event.target.closest("button[data-step]");
  if (!button || button.disabled) return;
  const row = button.parentElement, step = Number(button.dataset.step);
  const i = Array.prototype.indexOf.call(rows, row);
  if (i < 0 || !row.hasAttribute("data-unit")) return;
  const next = qty[i] + step;
  if (next < 0 || next > LIMIT) return;
  qty[i] = next;
  count += step;
  total += step * Number(row.dataset.unit);
  row.querySelector("span").textContent = String(next);
  row.querySelector('[data-step="-1"]').disabled = next === 0;
  row.querySelector('[data-step="1"]').disabled = next === LIMIT;
  summary.textContent = CART + count + " · " + money(total);
}
"#,
    handler: Some(Handler::Adjust),
    writes: &[Write::RowQuantity, Write::RowButtons, Write::SummaryText],
};

fn js_str(s: &str) -> String {
    serde_json::to_string(s).expect("string serializes")
}

fn check(ir: &IrV2, js: &Js) -> Result<(), Diagnostic> {
    if let Some(h) = js.handler {
        let allowed = ir.effects.allowed(h);
        if let Some(w) = js.writes.iter().find(|w| !allowed.contains(w)) {
            return Err(Diagnostic::new(
                Code::Range,
                "<ir>",
                "/effects",
                format!("fragment writes {w:?}, which effects do not allow"),
            ));
        }
    }
    Ok(())
}

fn filter_full(ir: &IrV2) -> String {
    let name = ir.fragments.contains(&Fragment::FilterByName);
    let group = ir.fragments.contains(&Fragment::FilterByGroup);
    let mut f = String::from("function filter() {\n");
    if name {
        f.push_str("  const query = norm(q.value);\n");
    }
    if group {
        f.push_str("  const g = group.value;\n");
    }
    f.push_str("  let matches = 0;\n  for (const row of rows) {\n    const show = ");
    let mut preds = Vec::new();
    if group {
        preds.push("(!g || g === row.dataset.group)");
    }
    if name {
        preds.push("(!query || norm(row.firstElementChild.textContent).includes(query))");
    }
    f.push_str(&preds.join("\n      && "));
    f.push_str(";\n    if (row.hidden === show) row.hidden = !show;\n    if (show) matches++;\n  }\n  empty.hidden = matches !== 0;\n}\n");
    f
}

/// # Errors
/// A fragment write not allowed by `ir.effects`.
pub fn emit_js(ir: &IrV2) -> Result<Option<String>, Diagnostic> {
    if !ir.outputs.contains(&Output::AppJs) {
        return Ok(None);
    }
    if ir.strategy.is_windowed() {
        return super::window::emit_window_js(ir).map(Some);
    }
    let s = strings(ir.document.lang);
    let has = |f| ir.fragments.contains(&f);
    let filtering = has(Fragment::FilterByName) || has(Fragment::FilterByGroup);
    let cart = has(Fragment::Adjust);
    let mut js = String::from("\"use strict\";\n");
    if cart {
        let limit = ir.limit.expect("cart implies limit");
        let _ = writeln!(js, "const LIMIT = {limit}, N = {};", ir.rows.len());
        let _ = writeln!(
            js,
            "const CART = {}, PREFIX = {};",
            js_str(&format!("{} · ", s.cart)),
            js_str(s.currency_prefix)
        );
    }
    js.push_str("const $ = id => document.getElementById(id);\n");
    let mut decl = vec!["list = $(\"rows\")"];
    if has(Fragment::FilterByName) {
        decl.push("q = $(\"q\")");
    }
    if has(Fragment::FilterByGroup) {
        decl.push("group = $(\"group\")");
    }
    if filtering {
        decl.push("empty = $(\"empty\")");
    }
    if cart {
        decl.push("summary = $(\"summary\")");
    }
    let _ = writeln!(js, "const {};", decl.join(", "));
    js.push_str("const rows = list.children;\n");
    if cart {
        js.push_str("const qty = new Uint8Array(N);\nlet count = 0, total = 0;\n");
    }
    if has(Fragment::Normalize) {
        js.push_str(NORMALIZE.code);
    }
    if has(Fragment::FormatMoney) {
        js.push_str(MONEY.code);
    }
    if filtering {
        js.push_str(&filter_full(ir));
    }
    if cart {
        check(ir, &ADJUST_FULL)?;
        js.push_str(ADJUST_FULL.code);
    }
    if has(Fragment::FilterByName) {
        js.push_str("q.addEventListener(\"input\", filter);\n");
    }
    if has(Fragment::FilterByGroup) {
        js.push_str("group.addEventListener(\"change\", filter);\n");
    }
    if cart {
        js.push_str("list.addEventListener(\"click\", adjust);\n");
    }
    if filtering {
        js.push_str("filter();\n");
    }
    Ok(Some(js))
}

/// # Errors
/// See [`emit_js`].
pub fn emit_v2(ir: &IrV2) -> Result<ArtifactsV2, Diagnostic> {
    let mut files = Vec::new();
    for o in &ir.outputs {
        let bytes = match o {
            Output::IndexHtml => emit_html(ir).into_bytes(),
            Output::AppCss => emit_css(ir).into_bytes(),
            Output::AppJs => match emit_js(ir)? {
                Some(js) => js.into_bytes(),
                None => continue,
            },
        };
        files.push((o.file_name(), bytes));
    }
    debug_assert!(ir.strategy != Strategy::Packed || ir.outputs.contains(&Output::AppJs));
    Ok(ArtifactsV2 { files })
}
