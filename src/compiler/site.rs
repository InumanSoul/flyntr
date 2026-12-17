//! Static site projection (`kind = "site"`): documentation pages compiled
//! from content files through the same CLI and output writer. The default
//! build ships zero executable JavaScript, no hydration payload and no
//! collection runtime. `search: true` is a separate variant that adds one
//! small script and an index fetched on first use only.
//!
//! Content is a deliberately small Markdown subset: `#`-`####` headings,
//! paragraphs, `-`/`1.` lists, `>` notes, fenced code blocks, pipe tables,
//! inline code, `**strong**`, `*em*` and `[text](target)` links. Raw HTML
//! is never passed through: every character is escaped.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};

use super::Built;
use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::emit::{escape_attr, escape_text};

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub enum SiteLang {
    #[serde(rename = "en")]
    En,
    #[serde(rename = "es-PY")]
    EsPy,
}

impl SiteLang {
    fn as_str(self) -> &'static str {
        match self {
            SiteLang::En => "en",
            SiteLang::EsPy => "es-PY",
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum SiteKind {
    Site,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SiteApp {
    #[allow(dead_code)]
    kind: SiteKind,
    pub version: u8,
    pub title: String,
    pub lang: SiteLang,
    /// Short line under the wordmark.
    #[serde(default)]
    pub tagline: Option<String>,
    /// Optional approved logo (SVG file, relative). Absent: text wordmark.
    #[serde(default)]
    pub logo: Option<std::path::PathBuf>,
    pub pages: Vec<PageSpec>,
    #[serde(default)]
    pub search: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageSpec {
    /// URL segment ("" for the home page), `[a-z0-9-]`.
    pub slug: String,
    pub title: String,
    pub file: std::path::PathBuf,
}

pub const CSS: &str = ":root{color-scheme:light dark;--fg:#1d1530;--bg:#fbfaff;--muted:#5b5470;--line:#ddd6ea;--accent:#5926af;--code:#f1edf8}\n\
@media (prefers-color-scheme:dark){:root{--fg:#ece8f5;--bg:#16121f;--muted:#b4abc8;--line:#3a3150;--accent:#c5a8ff;--code:#231c31}}\n\
*{box-sizing:border-box}\n\
body{margin:0;font:1rem/1.6 system-ui,sans-serif;color:var(--fg);background:var(--bg)}\n\
a{color:var(--accent)}\n\
.skip{position:absolute;left:-999px;top:0;padding:.5rem 1rem;background:var(--bg)}\n\
.skip:focus{left:.5rem}\n\
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}\n\
header{border-bottom:1px solid var(--line);padding:1rem clamp(1rem,4vw,3rem);display:flex;flex-wrap:wrap;gap:.25rem 1.5rem;align-items:baseline}\n\
.mark{font-weight:800;font-size:1.35rem;letter-spacing:.02em;text-decoration:none;color:var(--fg)}\n\
.tag{color:var(--muted);font-size:.9rem}\n\
.wrap{display:grid;grid-template-columns:minmax(10rem,14rem) minmax(0,1fr);gap:2rem;max-width:72rem;margin:auto;padding:1.5rem clamp(1rem,4vw,3rem)}\n\
@media (max-width:48rem){.wrap{grid-template-columns:minmax(0,1fr)}}\n\
nav ul{list-style:none;margin:0;padding:0}\n\
nav li{margin:.25rem 0}\n\
nav a{display:block;padding:.35rem .5rem;border-radius:.4rem;text-decoration:none}\n\
nav a[aria-current=page]{background:var(--code);font-weight:600}\n\
main{min-width:0;max-width:46rem}\n\
h1,h2,h3,h4{line-height:1.25;margin:1.6em 0 .5em}\n\
h1{margin-top:0}\n\
.anchor{margin-left:.4rem;font-size:.8em;text-decoration:none;opacity:.6}\n\
pre{overflow-x:auto;background:var(--code);padding:1rem;border-radius:.5rem;font-size:.9rem;line-height:1.45}\n\
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}\n\
:not(pre)>code{background:var(--code);padding:.1em .3em;border-radius:.3em;overflow-wrap:anywhere}\n\
.note{border-left:4px solid var(--accent);background:var(--code);margin:1rem 0;padding:.5rem 1rem;border-radius:0 .5rem .5rem 0}\n\
.tbl{overflow-x:auto}\n\
table{border-collapse:collapse;font-size:.92rem;margin:1rem 0}\n\
th,td{border:1px solid var(--line);padding:.35rem .6rem;text-align:left;vertical-align:top}\n\
footer{color:var(--muted);font-size:.85rem;max-width:72rem;margin:2rem auto;padding:0 clamp(1rem,4vw,3rem)}\n\
form[role=search]{margin-left:auto}\n\
form[role=search] input{font:inherit;padding:.35rem .5rem;border:1px solid var(--line);border-radius:.4rem;background:var(--bg);color:var(--fg)}\n\
#hits{list-style:none;padding:0}\n";

const SEARCH_JS: &str = include_str!("../runtime/site-search.js");

fn bad(name: &str, ptr: impl Into<String>, msg: impl Into<String>) -> Failure {
    Diagnostic::new(Code::Range, name, ptr, msg).into()
}

/// Heading anchor id: lowercase ASCII letters and digits, `-` elsewhere.
fn anchor(text: &str) -> String {
    let mut s = String::new();
    for c in text.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' => 'e',
            'í' => 'i',
            'ó' | 'ö' => 'o',
            'ú' | 'ü' => 'u',
            'ñ' => 'n',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    while s.ends_with('-') {
        s.pop();
    }
    if s.is_empty() { "section".into() } else { s }
}

struct Ctx<'a> {
    /// Relative prefix from this page to the site root ("" or "../").
    up: &'a str,
    slugs: &'a BTreeSet<String>,
    name: &'a str,
}

/// Inline Markdown: code, strong, em, links. Everything else is escaped.
fn inline(src: &str, cx: &Ctx, out: &mut String, errs: &mut Vec<String>) {
    let ch: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut text = String::new();
    let flush = |text: &mut String, out: &mut String| {
        escape_text(text, out);
        text.clear();
    };
    while i < ch.len() {
        let c = ch[i];
        if c == '`' {
            if let Some(j) = ch[i + 1..].iter().position(|&x| x == '`') {
                flush(&mut text, out);
                out.push_str("<code>");
                escape_text(&ch[i + 1..i + 1 + j].iter().collect::<String>(), out);
                out.push_str("</code>");
                i += j + 2;
                continue;
            }
        }
        if c == '*' && ch.get(i + 1) == Some(&'*') {
            let rest: String = ch[i + 2..].iter().collect();
            if let Some(j) = rest.find("**") {
                flush(&mut text, out);
                out.push_str("<strong>");
                inline(&rest[..j], cx, out, errs);
                out.push_str("</strong>");
                i += 2 + rest[..j].chars().count() + 2;
                continue;
            }
        }
        if c == '*' && ch.get(i + 1).is_some_and(|x| !x.is_whitespace()) {
            if let Some(j) = ch[i + 1..].iter().position(|&x| x == '*') {
                flush(&mut text, out);
                out.push_str("<em>");
                inline(
                    &ch[i + 1..i + 1 + j].iter().collect::<String>(),
                    cx,
                    out,
                    errs,
                );
                out.push_str("</em>");
                i += j + 2;
                continue;
            }
        }
        if c == '[' {
            let rest: String = ch[i + 1..].iter().collect();
            if let Some(close) = rest.find("](") {
                if let Some(end) = rest[close + 2..].find(')') {
                    let label = &rest[..close];
                    let target = &rest[close + 2..close + 2 + end];
                    flush(&mut text, out);
                    out.push_str("<a href=\"");
                    escape_attr(&link(target, cx, errs), out);
                    out.push_str("\">");
                    inline(label, cx, out, errs);
                    out.push_str("</a>");
                    i += 1 + label.chars().count() + 2 + target.chars().count() + 1;
                    continue;
                }
            }
        }
        text.push(c);
        i += 1;
    }
    flush(&mut text, out);
}

/// Internal links are `/slug/` or `/slug/#anchor` (checked); `#anchor`
/// stays on the page; external `https://` links pass through.
fn link(target: &str, cx: &Ctx, errs: &mut Vec<String>) -> String {
    if target.starts_with("https://") || target.starts_with('#') {
        return target.to_owned();
    }
    if let Some(rest) = target.strip_prefix('/') {
        let (path, frag) = rest
            .split_once('#')
            .map_or((rest, None), |(p, f)| (p, Some(f)));
        let slug = path.trim_end_matches('/');
        if cx.slugs.contains(slug) {
            let mut s = format!(
                "{}{}",
                cx.up,
                if slug.is_empty() {
                    String::new()
                } else {
                    format!("{slug}/")
                }
            );
            if s.is_empty() {
                s.push_str("./");
            }
            if let Some(f) = frag {
                s.push('#');
                s.push_str(f);
            }
            return s;
        }
    }
    errs.push(format!(
        "{}: broken or unsupported link {target:?}",
        cx.name
    ));
    "#".into()
}

/// Render one content file. Returns (html, headings, plain text).
#[allow(clippy::too_many_lines)]
fn render(
    md: &str,
    cx: &Ctx,
    errs: &mut Vec<String>,
) -> (String, Vec<(u8, String, String)>, String) {
    let mut out = String::new();
    let mut heads = Vec::new();
    let mut plain = String::new();
    let mut ids = BTreeSet::new();
    let lines: Vec<&str> = md.lines().collect();
    let mut i = 0;
    let mut para: Vec<&str> = Vec::new();
    let flush_para =
        |para: &mut Vec<&str>, out: &mut String, plain: &mut String, errs: &mut Vec<String>| {
            if para.is_empty() {
                return;
            }
            let t = para.join(" ");
            out.push_str("<p>");
            inline(&t, cx, out, errs);
            out.push_str("</p>\n");
            plain.push_str(&t);
            plain.push('\n');
            para.clear();
        };
    while i < lines.len() {
        let l = lines[i];
        let t = l.trim_end();
        if t.is_empty() {
            flush_para(&mut para, &mut out, &mut plain, errs);
            i += 1;
            continue;
        }
        if let Some(lang) = t.strip_prefix("```") {
            flush_para(&mut para, &mut out, &mut plain, errs);
            let mut j = i + 1;
            let mut code = String::new();
            while j < lines.len() && !lines[j].trim_end().starts_with("```") {
                code.push_str(lines[j]);
                code.push('\n');
                j += 1;
            }
            if j == lines.len() {
                errs.push(format!(
                    "{}: unclosed code block at line {}",
                    cx.name,
                    i + 1
                ));
            }
            out.push_str("<pre tabindex=\"0\"");
            if !lang.trim().is_empty() {
                out.push_str(" aria-label=\"");
                escape_attr(&format!("{} code", lang.trim()), &mut out);
                out.push('"');
            }
            out.push_str("><code>");
            escape_text(&code, &mut out);
            out.push_str("</code></pre>\n");
            plain.push_str(&code);
            i = j + 1;
            continue;
        }
        let level = t.chars().take_while(|&c| c == '#').count();
        if (1..=4).contains(&level) && t[level..].starts_with(' ') {
            flush_para(&mut para, &mut out, &mut plain, errs);
            let text = t[level..].trim();
            let mut id = anchor(text);
            let base = id.clone();
            let mut n = 2;
            while !ids.insert(id.clone()) {
                id = format!("{base}-{n}");
                n += 1;
            }
            let _ = write!(out, "<h{level} id=\"{id}\">");
            inline(text, cx, &mut out, errs);
            if level > 1 {
                out.push_str("<a class=\"anchor\" href=\"#");
                out.push_str(&id);
                out.push_str("\" aria-label=\"");
                escape_attr(&format!("Link to {text}"), &mut out);
                out.push_str("\">#</a>");
            }
            let _ = writeln!(out, "</h{level}>");
            heads.push((u8::try_from(level).unwrap_or(1), id, text.to_owned()));
            plain.push_str(text);
            plain.push('\n');
            i += 1;
            continue;
        }
        if t.starts_with("> ") {
            flush_para(&mut para, &mut out, &mut plain, errs);
            let mut body = Vec::new();
            while i < lines.len() && lines[i].starts_with("> ") {
                body.push(&lines[i][2..]);
                i += 1;
            }
            out.push_str("<aside class=\"note\"><p>");
            let b = body.join(" ");
            inline(&b, cx, &mut out, errs);
            out.push_str("</p></aside>\n");
            plain.push_str(&b);
            plain.push('\n');
            continue;
        }
        if t.starts_with("- ")
            || t.split_once(". ")
                .is_some_and(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
        {
            flush_para(&mut para, &mut out, &mut plain, errs);
            let ordered = !t.starts_with("- ");
            out.push_str(if ordered { "<ol>\n" } else { "<ul>\n" });
            while i < lines.len() {
                let x = lines[i].trim_end();
                let item = if ordered {
                    x.split_once(". ")
                        .filter(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
                        .map(|(_, r)| r)
                } else {
                    x.strip_prefix("- ")
                };
                let Some(item) = item else { break };
                out.push_str("<li>");
                inline(item, cx, &mut out, errs);
                out.push_str("</li>\n");
                plain.push_str(item);
                plain.push('\n');
                i += 1;
            }
            out.push_str(if ordered { "</ol>\n" } else { "</ul>\n" });
            continue;
        }
        if t.starts_with('|')
            && lines.get(i + 1).is_some_and(|n| {
                n.trim_start().starts_with("|-") || n.trim_start().starts_with("| -")
            })
        {
            flush_para(&mut para, &mut out, &mut plain, errs);
            let cells = |s: &str| -> Vec<String> {
                s.trim()
                    .trim_matches('|')
                    .split('|')
                    .map(|c| c.trim().to_owned())
                    .collect()
            };
            let head = cells(t);
            out.push_str("<div class=\"tbl\" role=\"region\" tabindex=\"0\" aria-label=\"Table\"><table><thead><tr>");
            for h in &head {
                out.push_str("<th scope=\"col\">");
                inline(h, cx, &mut out, errs);
                out.push_str("</th>");
            }
            out.push_str("</tr></thead><tbody>\n");
            i += 2;
            while i < lines.len() && lines[i].trim_start().starts_with('|') {
                out.push_str("<tr>");
                for c in cells(lines[i]) {
                    out.push_str("<td>");
                    inline(&c, cx, &mut out, errs);
                    out.push_str("</td>");
                    plain.push_str(&c);
                    plain.push(' ');
                }
                out.push_str("</tr>\n");
                i += 1;
            }
            out.push_str("</tbody></table></div>\n");
            continue;
        }
        para.push(t.trim_start());
        i += 1;
    }
    flush_para(&mut para, &mut out, &mut plain, errs);
    (out, heads, plain)
}

#[allow(clippy::too_many_lines)]
pub(crate) fn build(app_path: &Path, s: &SiteApp, name: &str) -> Result<Built, Failure> {
    if s.pages.is_empty() {
        return Err(bad(name, "/pages", "at least one page"));
    }
    let mut slugs = BTreeSet::new();
    for (i, p) in s.pages.iter().enumerate() {
        if !p
            .slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            || p.slug.starts_with('-')
        {
            return Err(bad(
                name,
                format!("/pages/{i}/slug"),
                "must match [a-z0-9-]*",
            ));
        }
        if !slugs.insert(p.slug.clone()) {
            return Err(Diagnostic::new(
                Code::Dup,
                name,
                format!("/pages/{i}/slug"),
                "duplicate slug",
            )
            .into());
        }
    }
    if !slugs.contains("") {
        return Err(bad(
            name,
            "/pages",
            "one page needs slug \"\" (the home page)",
        ));
    }
    let mut inputs = vec![app_path.to_path_buf()];
    let logo = match &s.logo {
        Some(rel) => {
            let path = super::resolve(app_path, rel, name, "/logo")?;
            let svg = super::read_input(&path, 64 * 1024)?;
            if !svg.trim_start().starts_with("<svg")
                || svg.contains("<script")
                || svg.contains("href=\"http")
            {
                return Err(bad(
                    name,
                    "/logo",
                    "expected a self-contained SVG without scripts or external references",
                ));
            }
            inputs.push(path);
            Some(svg)
        }
        None => None,
    };
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut errs = Vec::new();
    let mut index = Vec::new();
    let mut rendered = Vec::new();
    for (i, p) in s.pages.iter().enumerate() {
        let path = super::resolve(app_path, &p.file, name, &format!("/pages/{i}/file"))?;
        let md = super::read_input(&path, 1024 * 1024)?;
        inputs.push(path.clone());
        let up = if p.slug.is_empty() { "" } else { "../" };
        let file_name = crate::source::display_name(&path);
        let cx = Ctx {
            up,
            slugs: &slugs,
            name: &file_name,
        };
        let (body, heads, plain) = render(&md, &cx, &mut errs);
        rendered.push((p, body, heads.clone()));
        index.push(json!({"t": p.title, "u": if p.slug.is_empty() { String::new() } else { format!("{}/", p.slug) },
            "h": heads.iter().filter(|h| h.0 > 1).map(|h| json!([h.1, h.2])).collect::<Vec<_>>(),
            "x": plain.split_whitespace().collect::<Vec<_>>().join(" ")}));
    }
    if !errs.is_empty() {
        return Err(Failure(
            errs.into_iter()
                .map(|m| Diagnostic::new(Code::Ref, name, "/pages", m))
                .collect(),
        ));
    }
    for (p, body, _) in &rendered {
        let up = if p.slug.is_empty() { "" } else { "../" };
        let mut h = String::with_capacity(body.len() + 4096);
        h.push_str("<!doctype html>\n<html lang=\"");
        h.push_str(s.lang.as_str());
        h.push_str("\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
        escape_text(
            &if p.slug.is_empty() {
                s.title.clone()
            } else {
                format!("{} · {}", p.title, s.title)
            },
            &mut h,
        );
        let _ = write!(
            h,
            "</title>\n<link rel=\"stylesheet\" href=\"{up}style.css\">"
        );
        if s.search {
            let _ = write!(
                h,
                "<script defer src=\"{up}search.js\" data-root=\"{up}\"></script>"
            );
        }
        h.push_str("\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header><a class=\"mark\" href=\"");
        h.push_str(if up.is_empty() { "./" } else { up });
        h.push_str("\">");
        match &logo {
            Some(svg) => {
                h.push_str("<span aria-hidden=\"true\">");
                h.push_str(svg.trim());
                h.push_str("</span> ");
                escape_text(&s.title, &mut h);
            }
            None => escape_text(&s.title, &mut h),
        }
        h.push_str("</a>");
        if let Some(t) = &s.tagline {
            h.push_str("<span class=\"tag\">");
            escape_text(t, &mut h);
            h.push_str("</span>");
        }
        if s.search {
            h.push_str("<form role=\"search\" action=\"#\" hidden><label>Search <input type=\"search\" id=\"sq\" autocomplete=\"off\"></label></form>");
        }
        h.push_str("</header>\n<div class=\"wrap\">\n<nav aria-label=\"Documentation\"><ul>\n");
        for q in &s.pages {
            let href = if q.slug.is_empty() {
                if up.is_empty() {
                    "./".to_owned()
                } else {
                    up.to_owned()
                }
            } else {
                format!("{up}{}/", q.slug)
            };
            h.push_str("<li><a href=\"");
            escape_attr(&href, &mut h);
            h.push('"');
            if q.slug == p.slug {
                h.push_str(" aria-current=\"page\"");
            }
            h.push('>');
            escape_text(&q.title, &mut h);
            h.push_str("</a></li>\n");
        }
        h.push_str("</ul></nav>\n<main id=\"main\" tabindex=\"-1\">\n");
        if s.search {
            h.push_str("<section id=\"results\" aria-live=\"polite\" hidden><h2>Search results</h2><ul id=\"hits\"></ul></section>\n");
        }
        h.push_str(body);
        h.push_str("</main>\n</div>\n<footer>Built by Flyntr from local content files. Experimental software; see Benchmarks for hardware limits.</footer>\n</html>\n");
        let path = if p.slug.is_empty() {
            "index.html".to_owned()
        } else {
            format!("{}/index.html", p.slug)
        };
        files.push((path, h.into_bytes()));
    }
    files.push(("style.css".into(), CSS.as_bytes().to_vec()));
    let mut frags = Vec::new();
    if s.search {
        files.push(("search.js".into(), SEARCH_JS.as_bytes().to_vec()));
        files.push((
            "search-index.json".into(),
            (serde_json::to_string(&Value::Array(index)).expect("json") + "\n").into_bytes(),
        ));
        frags.push(json!({"name": "site-search", "path": "src/runtime/site-search.js", "role": "site", "bytes": SEARCH_JS.len(),
            "sha256": super::runtime::sha(SEARCH_JS.as_bytes()), "reason": "search: true"}));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let fragments = json!({"manifestVersion": 1, "fragments": frags,
        "scriptBytes": if s.search { SEARCH_JS.len() } else { 0 },
        "collectionRuntime": false});
    files.push((
        "fragments.json".into(),
        (serde_json::to_string_pretty(&fragments).expect("json") + "\n").into_bytes(),
    ));
    let ir = json!({"irVersion": super::ir::IR_VERSION, "kind": "site", "document": {"title": s.title, "lang": s.lang.as_str()},
        "pages": rendered.iter().map(|(p, _, heads)| json!({"slug": p.slug, "title": p.title,
            "headings": heads.iter().map(|h| json!({"level": h.0, "id": h.1})).collect::<Vec<_>>()})).collect::<Vec<_>>(),
        "search": s.search, "logo": logo.is_some(), "fragments": frags.iter().map(|f| f["name"].clone()).collect::<Vec<_>>()});
    Ok(Built {
        files,
        ir,
        fragments,
        inputs,
    })
}
