//! Emission: validated IR -> `index.html`, `app.css`, `app.js`.
//!
//! * HTML is generated from IR rows/options with contextual escaping.
//! * CSS is a fixed asset compiled into the binary.
//! * JS is a small specialized template. The only values interpolated into
//!   JS are integers from the IR (row count, limit); no menu string ever
//!   reaches JS source.
//! * Each handler fragment declares the DOM writes it performs; emission
//!   fails if a declaration is not allowed by `ir.effects`.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::ir::{DomEvent, Handler, Ir, Target, Write};
use crate::lower::{format_pyg, strings};

pub const CSS: &str = include_str!("../assets/app.css");

/// Output file names, in write order.
pub const OUTPUTS: [&str; 3] = ["index.html", "app.css", "app.js"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Artifacts {
    pub html: String,
    pub css: &'static str,
    pub js: String,
}

impl Artifacts {
    pub fn files(&self) -> [(&'static str, &[u8]); 3] {
        [
            (OUTPUTS[0], self.html.as_bytes()),
            (OUTPUTS[1], self.css.as_bytes()),
            (OUTPUTS[2], self.js.as_bytes()),
        ]
    }
}

// ------------------------------------------------------------- escaping

/// Escape for HTML text content.
pub fn escape_text(s: &str, out: &mut String) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
}

/// Escape for a double-quoted attribute value.
pub fn escape_attr(s: &str, out: &mut String) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
}

// ---------------------------------------------------------------- HTML

pub fn emit_html(ir: &Ir) -> String {
    let s = strings(ir.document.lang);
    let mut h = String::with_capacity(1024 + ir.rows.len() * 320);
    h.push_str("<!doctype html>\n<html lang=\"");
    escape_attr(ir.document.lang.as_str(), &mut h);
    h.push_str("\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
    escape_text(&ir.document.title, &mut h);
    h.push_str("</title>\n<link rel=\"stylesheet\" href=\"app.css\"><script defer src=\"app.js\"></script>\n<main><h1>");
    escape_text(&ir.document.title, &mut h);
    h.push_str("</h1>\n<label>");
    escape_text(s.search, &mut h);
    h.push_str(" <input type=\"search\" id=\"q\"></label>\n<label>");
    escape_text(s.category, &mut h);
    h.push_str(" <select id=\"group\">");
    for o in &ir.options {
        h.push_str("<option value=\"");
        escape_attr(&o.value, &mut h);
        h.push_str("\">");
        escape_text(&o.label, &mut h);
        h.push_str("</option>");
    }
    h.push_str("</select></label>\n<p id=\"summary\" role=\"status\">");
    escape_text(s.cart, &mut h);
    h.push_str(" · 0 · ");
    escape_text(&format_pyg(s.currency_prefix, 0), &mut h);
    // The empty state is decided at compile time so it is correct without JS.
    h.push_str("</p>\n<p id=\"empty\" role=\"status\"");
    if !ir.rows.is_empty() {
        h.push_str(" hidden");
    }
    h.push('>');
    escape_text(s.empty, &mut h);
    h.push_str("</p>\n<ul id=\"rows\">\n");
    for r in &ir.rows {
        h.push_str("<li data-group=\"");
        escape_attr(&r.group, &mut h);
        h.push('"');
        if let Some(unit) = r.unit {
            let _ = write!(h, " data-unit=\"{unit}\"");
        }
        h.push_str("><h2>");
        escape_text(&r.title, &mut h);
        h.push_str("</h2><p>");
        escape_text(&r.display, &mut h);
        h.push_str("</p>");
        if r.unit.is_some() {
            h.push_str("<button disabled data-step=\"-1\" aria-label=\"");
            escape_attr(s.remove, &mut h);
            h.push(' ');
            escape_attr(&r.title, &mut h);
            h.push_str("\">\u{2212}</button> <span>0</span> <button data-step=\"1\" aria-label=\"");
            escape_attr(s.add, &mut h);
            h.push(' ');
            escape_attr(&r.title, &mut h);
            h.push_str("\">+</button>");
        } else {
            escape_text(s.sold_out, &mut h);
        }
        h.push_str("</li>\n");
    }
    h.push_str("</ul></main></html>\n");
    h
}

// ------------------------------------------------------------------ JS

/// A handler implementation and the DOM writes it performs.
struct Fragment {
    name: &'static str,
    writes: &'static [Write],
    body: &'static str,
}

const FILTER: Fragment = Fragment {
    name: "filter",
    writes: &[Write::RowHidden, Write::EmptyHidden],
    body: r"function filter() {
  const query = norm(q.value), g = group.value;
  let matches = 0;
  for (const row of rows) {
    const show = (!g || g === row.dataset.group)
      && (!query || norm(row.firstElementChild.textContent).includes(query));
    if (row.hidden === show) row.hidden = !show;
    if (show) matches++;
  }
  empty.hidden = matches !== 0;
}
",
};

const ADJUST: Fragment = Fragment {
    name: "adjust",
    writes: &[Write::RowQuantity, Write::RowButtons, Write::SummaryText],
    body: r#"function adjust(event) {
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
};

fn fragment(h: Handler) -> &'static Fragment {
    match h {
        Handler::Filter => &FILTER,
        Handler::Adjust => &ADJUST,
    }
}

fn target_var(t: Target) -> &'static str {
    match t {
        Target::Query => "q",
        Target::Group => "group",
        Target::Rows => "list",
    }
}

fn event_name(e: DomEvent) -> &'static str {
    match e {
        DomEvent::Input => "input",
        DomEvent::Change => "change",
        DomEvent::Click => "click",
    }
}

/// JS string literal for a *compiler-owned* constant (never menu data).
fn js_const_str(s: &str) -> String {
    serde_json::to_string(s).expect("string serializes")
}

/// # Errors
/// Fails if a handler fragment performs a write not listed in `ir.effects`.
pub fn emit_js(ir: &Ir) -> Result<String, Diagnostic> {
    let s = strings(ir.document.lang);
    let mut handlers: Vec<Handler> = Vec::new();
    for e in &ir.events {
        if !handlers.contains(&e.handler) {
            handlers.push(e.handler);
        }
    }
    for &h in &handlers {
        let f = fragment(h);
        let allowed = ir.effects.allowed(h);
        if let Some(w) = f.writes.iter().find(|w| !allowed.contains(w)) {
            return Err(Diagnostic::new(
                Code::Range,
                "<ir>",
                "/effects",
                format!(
                    "handler {} writes {w:?}, which effects do not allow",
                    f.name
                ),
            ));
        }
    }

    let mut js = String::with_capacity(2048);
    js.push_str("\"use strict\";\n");
    let _ = writeln!(js, "const LIMIT = {}, N = {};", ir.limit, ir.rows.len());
    let _ = writeln!(
        js,
        "const CART = {}, PREFIX = {};",
        js_const_str(&format!("{} · ", s.cart)),
        js_const_str(s.currency_prefix)
    );
    js.push_str(
        r#"const $ = id => document.getElementById(id);
const q = $("q"), group = $("group"), list = $("rows"), empty = $("empty"), summary = $("summary");
const rows = list.children, qty = new Uint8Array(N);
let count = 0, total = 0;
const norm = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const money = n => PREFIX + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
"#,
    );
    for &h in &handlers {
        js.push_str(fragment(h).body);
    }
    for e in &ir.events {
        let _ = writeln!(
            js,
            "{}.addEventListener(\"{}\", {});",
            target_var(e.target),
            event_name(e.event),
            fragment(e.handler).name
        );
    }
    if handlers.contains(&Handler::Filter) {
        // Re-apply filters restored by the browser on back/forward navigation.
        js.push_str("filter();\n");
    }
    Ok(js)
}

/// # Errors
/// See [`emit_js`].
pub fn emit(ir: &Ir) -> Result<Artifacts, Diagnostic> {
    Ok(Artifacts {
        html: emit_html(ir),
        css: CSS,
        js: emit_js(ir)?,
    })
}

// --------------------------------------------------------------- write

/// True if both paths name the same file (also catches hard links on Unix).
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(x), Ok(y)) = (fs::metadata(a), fs::metadata(b)) {
            return x.dev() == y.dev() && x.ino() == y.ino();
        }
        false
    }
    #[cfg(not(unix))]
    {
        matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
    }
}

/// Manifest of compiler-owned outputs in an output directory.
pub const MANIFEST: &str = ".pedilac-manifest.json";

/// Names the compiler may ever own. A manifest can only cause removal of
/// these names, so a tampered manifest cannot delete arbitrary files.
pub const OWNED: [&str; 3] = OUTPUTS;

fn previous_outputs(out: &Path) -> Vec<String> {
    let p = out.join(MANIFEST);
    let Ok(meta) = fs::symlink_metadata(&p) else {
        return Vec::new();
    };
    if !meta.is_file() {
        return Vec::new();
    }
    let Ok(text) = fs::read_to_string(&p) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    v.get("outputs")
        .and_then(|o| o.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .filter(|n| OWNED.contains(n))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Write artifacts into `out`. Creates `out` if needed; touches only
/// compiler-owned names (via temp file + rename); refuses to overwrite inputs
/// or write through symlinks. All checks happen before the first write.
/// Stale outputs listed in the previous manifest (and only compiler-owned
/// names) are removed after the new files are in place.
///
/// # Errors
/// `E_USAGE` for refused targets, `E_IO` for filesystem failures.
pub fn write_files(
    files: &[(&str, &[u8])],
    out: &Path,
    inputs: &[std::path::PathBuf],
) -> Result<(), Failure> {
    let io = |what: &str, e: std::io::Error| {
        Diagnostic::new(Code::Io, "<out>", "", format!("{what}: {e}"))
    };
    fs::create_dir_all(out).map_err(|e| io("cannot create output directory", e))?;
    let names: Vec<&str> = files.iter().map(|(n, _)| *n).collect();
    let prev = previous_outputs(out);
    for name in OWNED.iter().copied().chain([MANIFEST]) {
        let target = out.join(name);
        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                return Err(Diagnostic::new(
                    Code::Usage,
                    name,
                    "",
                    "refusing to write through a symbolic link",
                )
                .into());
            }
            if inputs.iter().any(|i| same_file(i, &target)) {
                return Err(Diagnostic::new(
                    Code::Usage,
                    name,
                    "",
                    "refusing to overwrite an input file",
                )
                .into());
            }
        }
    }
    let manifest = format!(
        "{{\"generator\":\"pedilac\",\"outputs\":{}}}\n",
        serde_json::to_string(&names).expect("names serialize")
    );
    for (name, bytes) in files
        .iter()
        .copied()
        .chain([(MANIFEST, manifest.as_bytes())])
    {
        let target = out.join(name);
        let tmp = out.join(format!(".{name}.pedilac-tmp"));
        fs::write(&tmp, bytes).map_err(|e| io(&format!("cannot write {name}"), e))?;
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(io(&format!("cannot replace {name}"), e).into());
        }
    }
    for stale in prev.iter().filter(|p| !names.contains(&p.as_str())) {
        let target = out.join(stale);
        if fs::symlink_metadata(&target).is_ok_and(|m| m.is_file()) {
            fs::remove_file(&target).map_err(|e| io(&format!("cannot remove stale {stale}"), e))?;
        }
    }
    Ok(())
}

/// v1 entry point: always the three outputs.
///
/// # Errors
/// See [`write_files`].
pub fn write_out(
    art: &Artifacts,
    out: &Path,
    inputs: &[std::path::PathBuf],
) -> Result<(), Failure> {
    write_files(&art.files(), out, inputs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ir::{Document, Effects, Event, IR_VERSION, Slot};
    use crate::source::Lang;

    fn tiny_ir(effects: Effects) -> Ir {
        Ir {
            ir_version: IR_VERSION,
            document: Document {
                title: "t".into(),
                lang: Lang::EsPy,
            },
            options: vec![],
            rows: vec![],
            slots: vec![Slot::Query],
            events: vec![
                Event {
                    target: Target::Query,
                    event: DomEvent::Input,
                    handler: Handler::Filter,
                },
                Event {
                    target: Target::Rows,
                    event: DomEvent::Click,
                    handler: Handler::Adjust,
                },
            ],
            effects,
            limit: 3,
        }
    }

    #[test]
    fn emission_rejects_writes_outside_effects() {
        let err = emit_js(&tiny_ir(Effects {
            filter: vec![Write::RowHidden, Write::EmptyHidden],
            adjust: vec![Write::RowQuantity, Write::RowButtons],
        }))
        .unwrap_err();
        assert!(err.message.contains("adjust writes SummaryText"), "{err}");
        assert!(
            emit_js(&tiny_ir(Effects {
                filter: vec![Write::RowHidden, Write::EmptyHidden],
                adjust: vec![Write::RowQuantity, Write::RowButtons, Write::SummaryText],
            }))
            .is_ok()
        );
    }

    #[test]
    fn js_listeners_follow_ir_events() {
        let js = emit_js(&tiny_ir(Effects {
            filter: vec![Write::RowHidden, Write::EmptyHidden],
            adjust: vec![Write::RowQuantity, Write::RowButtons, Write::SummaryText],
        }))
        .unwrap();
        assert_eq!(js.matches("addEventListener").count(), 2);
        assert!(js.contains("q.addEventListener(\"input\", filter);"));
        assert!(js.contains("list.addEventListener(\"click\", adjust);"));
        assert!(!js.contains("group.addEventListener"));
        assert!(js.contains("LIMIT = 3, N = 0;"));
    }

    #[test]
    fn escapes_text_and_attributes() {
        let mut t = String::new();
        escape_text(r#"<img src=x onerror="a()"> & 'b'"#, &mut t);
        assert_eq!(t, r#"&lt;img src=x onerror="a()"&gt; &amp; 'b'"#);
        let mut a = String::new();
        escape_attr(r#""><script>&'"#, &mut a);
        assert_eq!(a, "&quot;&gt;&lt;script&gt;&amp;&#39;");
    }
}
