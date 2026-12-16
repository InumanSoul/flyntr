//! Contract v2: feature flags, rendering strategy, requirements and budgets.
//!
//! Pipeline: `source::load_any -> validate_v2 -> lower_v2 (candidates)
//! -> plan::optimize -> IrV2 -> emit::emit_v2 -> budget checks -> write`.
//! v1 is untouched; shared pieces (snapshot validation, escaping, money
//! formatting, safe writes) are reused rather than copied.

pub mod emit;
pub mod explain;
pub mod plan;
pub mod select;
pub mod window;

use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::ir::{Document, SelectOption};
use crate::lower::{format_pyg, strings};
use crate::source::{Features, Lang, Requirements, SourcesV2, StrategySpec};
use crate::validate::{
    Category, MAX_LIMIT, MIN_LIMIT, Product, Sink, int_in, text_problem, validate_menu,
};
use plan::{
    Budgets, Geometry, IR_VERSION_2, IrV2, Item, Roots, RowV2, Strategy, all_items, optimize,
    options_if, project, project_effects, project_events, project_slots,
};

/// Bidirectional formatting controls. es-PY content never needs them and
/// they can visually reorder a product name (spoofing).
pub fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// Characters that render as nothing on their own (default-ignorable and
/// blank-glyph code points). ZWJ/ZWNJ are allowed *inside* visible text.
pub fn is_invisible(c: char) -> bool {
    c.is_whitespace()
        || matches!(c,
            '\u{00AD}' | '\u{034F}' | '\u{115F}' | '\u{1160}' | '\u{17B4}' | '\u{17B5}'
            | '\u{180B}'..='\u{180F}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}' | '\u{2800}' | '\u{3164}' | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}' | '\u{FFA0}' | '\u{1BCA0}'..='\u{1BCA3}' | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0000}'..='\u{E0FFF}')
}

/// v2 display-text rule (locale es-PY): v1 rule, plus no bidi controls and
/// at least one visible character. Other format characters (ZWJ in emoji
/// sequences, variation selectors) stay allowed next to visible text.
pub fn text_problem_v2(s: &str) -> Option<&'static str> {
    if let Some(p) = text_problem(s) {
        return Some(p);
    }
    if s.chars().any(is_bidi_control) {
        return Some("must not contain bidirectional control characters (es-PY)");
    }
    if s.chars().all(is_invisible) {
        return Some("must contain at least one visible character");
    }
    None
}

/// Validated v2 inputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedV2 {
    pub title: String,
    pub lang: Lang,
    pub features: Features,
    pub limit: Option<u8>,
    pub requested: StrategySpec,
    pub requirements: Requirements,
    pub budgets: Budgets,
    pub categories: Vec<Category>,
    pub products: Vec<Product>,
}

fn budget(n: Option<&serde_json::Number>, ptr: &str, a: &mut Sink<'_>) -> Option<u64> {
    let n = n?;
    let v = n.as_u64();
    if v.is_none() {
        a.push(
            Code::Range,
            ptr.into(),
            format!("budget {n} must be a nonnegative integer"),
        );
    }
    v
}

/// # Errors
/// All semantic diagnostics for app.json v2 and the snapshot.
pub fn validate_v2(src: SourcesV2) -> Result<ValidatedV2, Failure> {
    let SourcesV2 {
        app,
        menu,
        app_name,
        menu_name,
        ..
    } = src;
    let mut a = Sink {
        file: &app_name,
        out: Vec::new(),
        text: text_problem_v2,
    };
    if app.version.as_u64() != Some(2) {
        a.push(
            Code::Version,
            "/version".into(),
            format!("unsupported version {}, expected 2", app.version),
        );
    }
    if let Some(p) = text_problem_v2(&app.title) {
        a.push(Code::Range, "/title".into(), format!("title {p}"));
    }
    let f = app.view.features;
    let limit = match (&app.view.max_per_item, f.cart) {
        (Some(n), true) => {
            let l = int_in(n, MIN_LIMIT, MAX_LIMIT);
            if l.is_none() {
                a.push(
                    Code::Range,
                    "/view/maxPerItem".into(),
                    format!(
                        "maxPerItem {n} must be an integer from {MIN_LIMIT} through {MAX_LIMIT}"
                    ),
                );
            }
            l
        }
        (None, true) => {
            a.push(
                Code::Parse,
                "/view/maxPerItem".into(),
                "maxPerItem is required when features.cart is true".into(),
            );
            None
        }
        (Some(_), false) => {
            a.push(
                Code::Parse,
                "/view/maxPerItem".into(),
                "maxPerItem is only allowed when features.cart is true".into(),
            );
            None
        }
        (None, false) => None,
    };
    let b = &app.rendering.budgets;
    let budgets = Budgets {
        max_js_gzip_bytes: budget(
            b.max_js_gzip_bytes.as_ref(),
            "/rendering/budgets/maxJsGzipBytes",
            &mut a,
        ),
        max_mounted_elements: budget(
            b.max_mounted_elements.as_ref(),
            "/rendering/budgets/maxMountedElements",
            &mut a,
        ),
    };
    let mut diags = a.out;
    let menu = validate_menu(menu, &menu_name, limit, text_problem_v2);
    match menu {
        Ok((categories, products)) if diags.is_empty() => Ok(ValidatedV2 {
            title: app.title,
            lang: app.lang,
            features: f,
            limit: limit.and_then(|l| u8::try_from(l).ok()),
            requested: app.rendering.strategy,
            requirements: app.rendering.requirements,
            budgets,
            categories,
            products,
        }),
        Ok(_) => Err(Failure(diags)),
        Err(m) => {
            diags.extend(m);
            Err(Failure(diags))
        }
    }
}

/// Strategy eligibility under hard requirements. Returns reasons for rejection.
pub fn rejections(s: Strategy, r: &Requirements) -> Vec<&'static str> {
    let mut v = Vec::new();
    if s.is_windowed() {
        if r.all_items_in_html {
            v.push("allItemsInHtml required");
        }
        if r.native_find {
            v.push("nativeFind required");
        }
        if r.complete_list_in_accessibility_tree {
            v.push("completeListInAccessibilityTree required");
        }
    }
    v
}

/// Resolve the requested strategy for an explicit request.
///
/// # Errors
/// `E_REQUIREMENT` if the explicit strategy violates a hard requirement;
/// `auto` is resolved by [`select::select`] before this is called.
pub fn resolve_strategy(v: &ValidatedV2) -> Result<Strategy, Diagnostic> {
    let s = match v.requested {
        StrategySpec::Full => Strategy::Full,
        StrategySpec::Deferred => Strategy::Deferred,
        StrategySpec::Windowed => Strategy::Windowed,
        StrategySpec::Packed => Strategy::Packed,
        StrategySpec::Auto => {
            return Err(Diagnostic::new(
                Code::Requirement,
                "app.json",
                "/rendering/strategy",
                "auto must be resolved by the selector",
            ));
        }
    };
    let why = rejections(s, &v.requirements);
    if !why.is_empty() {
        return Err(Diagnostic::new(
            Code::Requirement,
            "app.json",
            "/rendering/strategy",
            format!(
                "strategy {} is incompatible: {}",
                s.as_str(),
                why.join(", ")
            ),
        ));
    }
    Ok(s)
}

pub const WINDOW_OVERSCAN: u8 = 4;
/// Expected card stride in CSS px (min-height 5rem at 16px root).
pub const WINDOW_STRIDE_PX: u16 = 80;

/// Lower to candidates and optimize. Pure and deterministic.
pub fn lower_v2(v: ValidatedV2, strategy: Strategy) -> (IrV2, explain::PlanTrace) {
    let s = strings(v.lang);
    let roots = Roots::new(v.features, strategy, v.products.len());
    let (kept, kept_d, removed_d) = optimize(&all_items(), &roots);

    let f = v.features;
    let rows: Vec<RowV2> = v
        .products
        .into_iter()
        .map(|p| RowV2 {
            display: format_pyg(s.currency_prefix, u64::from(p.price)),
            group: f.categories.then(|| v.categories[p.category].id.clone()),
            unit: f
                .cart
                .then_some(if p.available { Some(p.price) } else { None }),
            sold_out: f.availability && !p.available,
            key: p.id,
            title: p.name,
        })
        .collect();
    let mut options = vec![SelectOption {
        value: String::new(),
        label: s.all.to_owned(),
    }];
    options.extend(v.categories.into_iter().map(|c| SelectOption {
        value: c.id,
        label: c.label,
    }));

    let ir = IrV2 {
        ir_version: IR_VERSION_2,
        strategy,
        document: Document {
            title: v.title,
            lang: v.lang,
        },
        options: options_if(&kept, options),
        slots: project_slots(&kept, rows.len()),
        rows,
        events: project_events(&kept),
        effects: project_effects(&kept),
        fragments: project(&kept, |i| match i {
            Item::Fragment(f) => Some(f),
            _ => None,
        }),
        styles: project(&kept, |i| match i {
            Item::Style(s) => Some(s),
            _ => None,
        }),
        outputs: project(&kept, |i| match i {
            Item::Output(o) => Some(o),
            _ => None,
        }),
        limit: v.limit,
        geometry: strategy.is_windowed().then_some(Geometry {
            overscan: WINDOW_OVERSCAN,
            stride_px: WINDOW_STRIDE_PX,
        }),
        requirements: v.requirements,
        budgets: v.budgets,
        kept,
    };
    let trace = explain::PlanTrace {
        roots,
        requested: v.requested,
        kept: kept_d,
        removed: removed_d,
    };
    (ir, trace)
}

/// Full v2 compile in memory: plan, artifacts and explanation. `profile`
/// is consulted only for `auto`; explicit strategies ignore it.
///
/// # Errors
/// Validation, requirement and budget failures.
pub fn compile_v2(
    src: SourcesV2,
    profile: Option<&select::LoadedProfile>,
) -> Result<(IrV2, emit::ArtifactsV2, explain::Explain), Failure> {
    let v = validate_v2(src)?;
    if v.requested == StrategySpec::Auto {
        return select::select(&v, profile);
    }
    let strategy = resolve_strategy(&v)?;
    let (ir, trace) = lower_v2(v, strategy);
    let art = emit::emit_v2(&ir)?;
    let ex = explain::explain(&ir, &trace, &art);
    if let Some(d) = explain::budget_failure(&ex) {
        return Err(d.into());
    }
    Ok((ir, art, ex))
}
