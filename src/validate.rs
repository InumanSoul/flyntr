//! Semantic validation. Consumes parsed source records and produces owned,
//! validated records with references resolved to indexes. The temporary
//! lookup table lives only inside [`validate`] and is dropped on return.

use std::collections::HashMap;

use serde_json::Number;

use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::source::{CategoryRecord, Lang, MenuSnapshot, ProductRecord, Sources};

pub const MAX_RECORDS: usize = 10_000;
pub const MAX_PRICE: u64 = 1_000_000_000;
pub const MIN_LIMIT: u64 = 1;
pub const MAX_LIMIT: u64 = 99;
/// `Number.MAX_SAFE_INTEGER`: the cart total is a JS number in the browser.
pub const JS_MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
pub const MAX_ID_LEN: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Validated {
    pub title: String,
    pub lang: Lang,
    /// Validated 1..=99, so it fits the browser's `Uint8Array` quantity slot.
    pub limit: u8,
    pub categories: Vec<Category>,
    pub products: Vec<Product>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Category {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Product {
    pub id: String,
    pub name: String,
    /// Index into `Validated::categories`.
    pub category: usize,
    /// Whole guaraníes, 0..=1,000,000,000.
    pub price: u32,
    pub available: bool,
}

/// `[a-z][a-z0-9_-]{0,63}` without a regex engine.
pub fn is_valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= MAX_ID_LEN
        && b[0].is_ascii_lowercase()
        && b[1..]
            .iter()
            .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
}

/// Display strings must contain a non-whitespace character and no control
/// characters (C0, DEL, C1).
pub fn text_problem(s: &str) -> Option<&'static str> {
    if s.trim().is_empty() {
        Some("must not be blank")
    } else if s.chars().any(char::is_control) {
        Some("must not contain control characters")
    } else {
        None
    }
}

pub(crate) fn quoted(s: &str) -> String {
    // JSON quoting keeps diagnostics single-line even for hostile input.
    serde_json::to_string(s).unwrap_or_else(|_| "\"?\"".to_owned())
}

/// Integer value of a JSON number in `lo..=hi`, or `None`.
pub(crate) fn int_in(n: &Number, lo: u64, hi: u64) -> Option<u64> {
    n.as_u64().filter(|v| (lo..=hi).contains(v))
}

pub(crate) struct Sink<'a> {
    pub(crate) file: &'a str,
    pub(crate) out: Vec<Diagnostic>,
    pub(crate) text: TextRule,
}

impl Sink<'_> {
    pub(crate) fn push(&mut self, code: Code, pointer: String, msg: String) {
        self.out
            .push(Diagnostic::new(code, self.file, pointer, msg));
    }
}

fn validate_app(app: &crate::source::AppSpec, app_name: &str) -> (Option<u64>, Vec<Diagnostic>) {
    let mut a = Sink {
        file: app_name,
        out: Vec::new(),
        text: text_problem,
    };

    if app.version.as_u64() != Some(1) {
        a.push(
            Code::Version,
            "/version".into(),
            format!("unsupported version {}, expected 1", app.version),
        );
    }
    if let Some(p) = text_problem(&app.title) {
        a.push(Code::Range, "/title".into(), format!("title {p}"));
    }
    let limit = int_in(&app.view.cart.max_per_item, MIN_LIMIT, MAX_LIMIT);
    if limit.is_none() {
        a.push(
            Code::Range,
            "/view/cart/maxPerItem".into(),
            format!(
                "maxPerItem {} must be an integer from {MIN_LIMIT} through {MAX_LIMIT}",
                app.view.cart.max_per_item
            ),
        );
    }
    (limit, a.out)
}

fn index_categories<'a>(cats: &'a [CategoryRecord], m: &mut Sink<'_>) -> HashMap<&'a str, usize> {
    // Temporary index: category id -> position. Dropped once products resolve.
    let mut category_index: HashMap<&str, usize> = HashMap::with_capacity(cats.len());
    for (i, c) in cats.iter().enumerate() {
        if !is_valid_id(&c.id) {
            m.push(
                Code::Range,
                format!("/categories/{i}/id"),
                format!(
                    "invalid id {} (expected [a-z][a-z0-9_-]{{0,63}})",
                    quoted(&c.id)
                ),
            );
        } else if category_index.insert(&c.id, i).is_some() {
            m.push(
                Code::Dup,
                format!("/categories/{i}/id"),
                format!("duplicate category id {}", quoted(&c.id)),
            );
        }
        if let Some(p) = (m.text)(&c.label) {
            m.push(
                Code::Range,
                format!("/categories/{i}/label"),
                format!("label {p}"),
            );
        }
    }
    category_index
}

type Resolved = (Option<usize>, Option<u32>);

fn resolve_products(
    products: &[ProductRecord],
    index: &HashMap<&str, usize>,
    m: &mut Sink<'_>,
) -> Vec<Resolved> {
    let mut seen_products: HashMap<&str, usize> = HashMap::with_capacity(products.len());
    let mut resolved = Vec::with_capacity(products.len());
    for (i, p) in products.iter().enumerate() {
        if !is_valid_id(&p.id) {
            m.push(
                Code::Range,
                format!("/products/{i}/id"),
                format!(
                    "invalid id {} (expected [a-z][a-z0-9_-]{{0,63}})",
                    quoted(&p.id)
                ),
            );
        } else if seen_products.insert(&p.id, i).is_some() {
            m.push(
                Code::Dup,
                format!("/products/{i}/id"),
                format!("duplicate product id {}", quoted(&p.id)),
            );
        }
        if let Some(problem) = (m.text)(&p.name) {
            m.push(
                Code::Range,
                format!("/products/{i}/name"),
                format!("name {problem}"),
            );
        }
        let category = index.get(p.category.as_str()).copied();
        if category.is_none() {
            m.push(
                Code::Ref,
                format!("/products/{i}/category"),
                format!("unknown category {}", quoted(&p.category)),
            );
        }
        let price = int_in(&p.price, 0, MAX_PRICE).and_then(|v| u32::try_from(v).ok());
        if price.is_none() {
            m.push(
                Code::Range,
                format!("/products/{i}/price"),
                format!(
                    "price {} must be an integer from 0 through {MAX_PRICE}",
                    p.price
                ),
            );
        }
        resolved.push((category, price));
    }
    resolved
}

/// Aggregate maximum cart total with checked u64 arithmetic.
fn check_max_total(
    products: &[ProductRecord],
    resolved: &[Resolved],
    limit: u64,
    m: &mut Sink<'_>,
) {
    let l = limit;
    let mut max_total: Option<u64> = Some(0);
    for (p, (_, price)) in products.iter().zip(resolved) {
        if let (true, Some(price)) = (p.available, price) {
            max_total = max_total.and_then(|t| {
                u64::from(*price)
                    .checked_mul(l)
                    .and_then(|x| t.checked_add(x))
            });
        }
    }
    if max_total.is_none_or(|t| t > JS_MAX_SAFE_INTEGER) {
        m.push(
            Code::Range,
            "/products".into(),
            "maximum cart total exceeds Number.MAX_SAFE_INTEGER".into(),
        );
    }
}

/// Display-text rule used for menu strings (v1: [`text_problem`]).
pub(crate) type TextRule = fn(&str) -> Option<&'static str>;

/// Shared snapshot validation for v1 and v2. `limit` enables the aggregate
/// cart-total check (only meaningful when a cart exists).
pub(crate) fn validate_menu(
    menu: MenuSnapshot,
    menu_name: &str,
    limit: Option<u64>,
    text: TextRule,
) -> Result<(Vec<Category>, Vec<Product>), Vec<Diagnostic>> {
    let mut m = Sink {
        file: menu_name,
        out: Vec::new(),
        text,
    };
    if menu.categories.len() > MAX_RECORDS {
        m.push(
            Code::Range,
            "/categories".into(),
            format!(
                "{} categories exceed the limit of {MAX_RECORDS}",
                menu.categories.len()
            ),
        );
    }
    if menu.products.len() > MAX_RECORDS {
        m.push(
            Code::Range,
            "/products".into(),
            format!(
                "{} products exceed the limit of {MAX_RECORDS}",
                menu.products.len()
            ),
        );
    }

    let category_index = index_categories(&menu.categories, &mut m);
    let resolved = resolve_products(&menu.products, &category_index, &mut m);
    if let Some(l) = limit {
        check_max_total(&menu.products, &resolved, l, &mut m);
    }
    drop(category_index);
    if !m.out.is_empty() {
        return Err(m.out);
    }

    // All checks passed: every Option below is Some.
    let mut products = Vec::with_capacity(menu.products.len());
    for (p, (category, price)) in menu.products.into_iter().zip(resolved) {
        let (Some(category), Some(price)) = (category, price) else {
            unreachable!("validated above");
        };
        products.push(Product {
            id: p.id,
            name: p.name,
            category,
            price,
            available: p.available,
        });
    }
    let categories = menu
        .categories
        .into_iter()
        .map(|c| Category {
            id: c.id,
            label: c.label,
        })
        .collect();
    Ok((categories, products))
}

/// Validate parsed sources. Collects every semantic error found.
///
/// # Errors
/// Returns all `E_VERSION`, `E_DUP`, `E_REF` and `E_RANGE` diagnostics.
pub fn validate(src: Sources) -> Result<Validated, Failure> {
    let Sources {
        app,
        menu,
        app_name,
        menu_name,
        ..
    } = src;
    let (limit, mut diags) = validate_app(&app, &app_name);
    match validate_menu(menu, &menu_name, limit, text_problem) {
        Ok((categories, products)) if diags.is_empty() => {
            let limit = limit
                .and_then(|l| u8::try_from(l).ok())
                .unwrap_or_else(|| unreachable!());
            Ok(Validated {
                title: app.title,
                lang: app.lang,
                limit,
                categories,
                products,
            })
        }
        Ok(_) => Err(Failure(diags)),
        Err(menu_diags) => {
            diags.extend(menu_diags);
            Err(Failure(diags))
        }
    }
}
