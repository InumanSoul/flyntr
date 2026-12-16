//! `explain`: stable JSON describing roots, kept/removed items with reasons,
//! requirement eligibility, budget checks and measured byte facts.
//! Deterministic: no paths, no clocks. Measured facts (exact, from emitted
//! bytes), build-time bounds and unknowns are kept in separate fields.

use serde::Serialize;
use serde_json::{Value, json};

use super::emit::{ArtifactsV2, count_elements, gzip_len};
use super::plan::{Decision, Element, IrV2, Roots, Strategy};
use crate::diagnostics::{Code, Diagnostic};
use crate::source::{Requirements, StrategySpec};

#[derive(Debug, Clone)]
pub struct PlanTrace {
    pub roots: Roots,
    pub requested: StrategySpec,
    pub kept: Vec<Decision>,
    pub removed: Vec<Decision>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Bytes {
    pub raw: u64,
    pub gzip: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub rows: usize,
    /// Exact element count of the initial document (incl. head/body).
    pub initial_document_elements: u64,
    pub html: Bytes,
    pub css: Bytes,
    /// External script bytes (there is never inline executable code).
    pub js: Bytes,
    pub inline_executable_script_bytes: u64,
    /// Inert JSON data payload inside the HTML (C/D only); counted in html too.
    pub data_payload: Bytes,
    pub total: Bytes,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BudgetCheck {
    pub name: &'static str,
    pub limit: Option<u64>,
    pub value: Option<u64>,
    /// "measured" (exact from bytes) or "bound" (build-time upper bound).
    pub kind: &'static str,
    pub status: &'static str,
    pub method: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Eligibility {
    pub strategy: Strategy,
    pub eligible: bool,
    pub reasons: Vec<&'static str>,
    pub verification: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Explain {
    pub explain_version: u8,
    pub requested: StrategySpec,
    pub selected: Strategy,
    pub roots: Roots,
    pub kept: Vec<Decision>,
    pub removed: Vec<Decision>,
    pub requirements: Requirements,
    pub eligibility: Vec<Eligibility>,
    pub budgets: Vec<BudgetCheck>,
    pub facts: Facts,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mounted_bound: Option<Value>,
    pub unknowns: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<super::select::Selection>,
}

impl Explain {
    /// # Panics
    /// Never: plain data.
    pub fn to_pretty_json(&self) -> String {
        let mut s = serde_json::to_string_pretty(self).expect("explain serializes");
        s.push('\n');
        s
    }
}

/// Inert data payload for C/D: one array per row, fields in plan order.
pub fn payload(ir: &IrV2) -> Value {
    let k = &ir.kept;
    let rows: Vec<Value> = ir
        .rows
        .iter()
        .map(|r| {
            let mut v = vec![json!(r.key), json!(r.title), json!(r.display)];
            if k.element(Element::RowGroup) {
                v.push(json!(r.group.clone().unwrap_or_default()));
            }
            if k.element(Element::RowPurchase) {
                v.push(json!(r.unit.flatten()));
            }
            if k.element(Element::SoldOutLabel) {
                v.push(json!(u8::from(r.sold_out)));
            }
            Value::Array(v)
        })
        .collect();
    Value::Array(rows)
}

/// Max viewport height (CSS px) assumed for the build-time window bound.
pub const DECLARED_MAX_VIEWPORT_PX: u64 = 1080;

fn bytes(b: &[u8]) -> Bytes {
    Bytes {
        raw: b.len() as u64,
        gzip: if b.is_empty() { 0 } else { gzip_len(b) },
    }
}

pub fn eligibility(r: &Requirements) -> Vec<Eligibility> {
    [
        Strategy::Full,
        Strategy::Deferred,
        Strategy::Windowed,
        Strategy::Packed,
    ]
    .into_iter()
    .map(|s| {
        let reasons = super::rejections(s, r);
        Eligibility {
            strategy: s,
            eligible: reasons.is_empty(),
            reasons,
            verification: match s {
                Strategy::Full => "baseline",
                Strategy::Deferred => {
                    "verified in Chromium 158 headless only; other engines unverified"
                }
                Strategy::Windowed | Strategy::Packed => {
                    "experimental: interactive-window profile only"
                }
            },
        }
    })
    .collect()
}

pub fn explain(ir: &IrV2, t: &PlanTrace, art: &ArtifactsV2) -> Explain {
    let html = art.get("index.html").unwrap_or_default();
    let html_s = std::str::from_utf8(html).unwrap_or_default();
    let css = art.get("app.css").unwrap_or_default();
    let js = art.get("app.js").unwrap_or_default();
    let data = if ir.strategy.is_windowed() {
        super::emit::inert_json(&payload(ir)).into_bytes()
    } else {
        Vec::new()
    };
    let all: Vec<u8> = [html, css, js].concat();
    let facts = Facts {
        rows: ir.rows.len(),
        initial_document_elements: count_elements(html_s),
        html: bytes(html),
        css: bytes(css),
        js: bytes(js),
        inline_executable_script_bytes: 0,
        data_payload: bytes(&data),
        total: Bytes {
            raw: all.len() as u64,
            gzip: bytes(html).gzip + bytes(css).gzip + bytes(js).gzip,
        },
    };

    // Mounted-element bound.
    let (mounted, bound, unknowns) = if ir.strategy.is_windowed() {
        let stride = u64::from(ir.geometry.map_or(80, |g| g.stride_px));
        let overscan = u64::from(ir.geometry.map_or(4, |g| g.overscan));
        let h = DECLARED_MAX_VIEWPORT_PX * 7 / 10; // #list is 70vh
        let cards = (ir.rows.len() as u64).min(h.div_ceil(stride) + 2 * overscan + 1) + 1;
        let per_card = 3 + if ir.kept.element(Element::RowPurchase) {
            3
        } else {
            u64::from(ir.kept.element(Element::SoldOutLabel))
        };
        // Shell = document minus the payload script (removed after parse)
        // minus the baked cold-window cards (counted by the card bound).
        let baked = html_s
            .split_once("<ul id=\"rows\"")
            .and_then(|(_, rest)| rest.split_once("</ul>"))
            .map_or(0, |(inner, _)| count_elements(inner) - 2);
        let shell = facts.initial_document_elements - 1 - baked;
        let total = shell + cards * per_card;
        (
            total,
            Some(json!({
                "kind": "bound",
                "formula": "shell + (min(N, ceil(H/S) + 2*overscan + 1) + 1 pinned) * elementsPerCard",
                "shellElements": shell, "H": h, "S": stride, "overscan": overscan,
                "elementsPerCard": per_card, "maxCards": cards, "value": total,
                "assumes": format!("viewport height <= {DECLARED_MAX_VIEWPORT_PX} CSS px, stride {stride} px (re-measured at runtime)"),
            })),
            vec![
                "window bound assumes the declared max viewport; zoom-out or taller viewports mount more cards",
                "runtime falls back to mounting every card if measured card height differs from the stride",
            ],
        )
    } else {
        (facts.initial_document_elements, None, vec![])
    };

    let mut budgets = Vec::new();
    let js_gz = facts.js.gzip;
    let lim = ir.budgets.max_js_gzip_bytes;
    budgets.push(BudgetCheck {
        name: "maxJsGzipBytes",
        limit: lim,
        value: Some(js_gz),
        kind: "measured",
        status: status(lim, js_gz),
        method: "gzip level 9, miniz_oxide (flate2 rust backend), mtime 0, OS 255; app.js only (no inline scripts)".into(),
    });
    let lim = ir.budgets.max_mounted_elements;
    budgets.push(BudgetCheck {
        name: "maxMountedElements",
        limit: lim,
        value: Some(mounted),
        kind: if ir.strategy.is_windowed() {
            "bound"
        } else {
            "measured"
        },
        status: status(lim, mounted),
        method: "start tags in emitted HTML + implied head/body; windowed adds the card bound"
            .into(),
    });

    Explain {
        explain_version: 1,
        requested: t.requested,
        selected: ir.strategy,
        roots: t.roots,
        kept: t.kept.clone(),
        removed: t.removed.clone(),
        requirements: ir.requirements,
        eligibility: eligibility(&ir.requirements),
        budgets,
        facts,
        mounted_bound: bound,
        unknowns,
        selection: None,
    }
}

fn status(limit: Option<u64>, v: u64) -> &'static str {
    match limit {
        None => "unchecked",
        Some(l) if v <= l => "pass",
        Some(_) => "fail",
    }
}

pub fn budget_failure(ex: &Explain) -> Option<Diagnostic> {
    let failed: Vec<String> = ex
        .budgets
        .iter()
        .filter(|b| b.status == "fail")
        .map(|b| {
            format!(
                "{} {} {} exceeds {}",
                b.name,
                b.kind,
                b.value.unwrap_or_default(),
                b.limit.unwrap_or_default()
            )
        })
        .collect();
    (!failed.is_empty()).then(|| {
        Diagnostic::new(
            Code::Budget,
            "app.json",
            "/rendering/budgets",
            format!("strategy {}: {}", ex.selected.as_str(), failed.join("; ")),
        )
    })
}
