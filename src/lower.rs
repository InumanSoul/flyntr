//! Lowering: validated records -> IR plan. Pure, deterministic, order-preserving.

use crate::ir::{
    Document, DomEvent, Effects, Event, Handler, IR_VERSION, Ir, Row, SelectOption, Slot, Target,
    Write,
};
use crate::source::Lang;
use crate::validate::Validated;

/// Fixed UI vocabulary per language. `lang` is a closed enum, so this is total.
pub struct Strings {
    pub all: &'static str,
    pub search: &'static str,
    pub category: &'static str,
    pub cart: &'static str,
    pub empty: &'static str,
    pub sold_out: &'static str,
    pub remove: &'static str,
    pub add: &'static str,
    pub currency_prefix: &'static str,
    pub products: &'static str,
}

pub fn strings(lang: Lang) -> &'static Strings {
    match lang {
        Lang::EsPy => &Strings {
            all: "Todas",
            search: "Buscar",
            category: "Categoría",
            cart: "Carrito",
            empty: "Sin resultados",
            sold_out: "Agotado",
            remove: "Quitar",
            add: "Agregar",
            currency_prefix: "Gs. ",
            products: "Productos",
        },
    }
}

/// Format whole guaraníes with `.` thousands separators: `12000` -> `Gs. 12.000`.
/// Integer-only; no floating point anywhere near money.
pub fn format_pyg(prefix: &str, amount: u64) -> String {
    let digits = amount.to_string();
    let mut out = String::with_capacity(prefix.len() + digits.len() + digits.len() / 3);
    out.push_str(prefix);
    let first = digits.len() % 3;
    for (i, ch) in digits.chars().enumerate() {
        if i != 0 && (i + 3 - first) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

pub fn lower(v: Validated) -> Ir {
    let s = strings(v.lang);
    let mut options = Vec::with_capacity(v.categories.len() + 1);
    options.push(SelectOption {
        value: String::new(),
        label: s.all.to_owned(),
    });

    let rows: Vec<Row> = v
        .products
        .into_iter()
        .map(|p| Row {
            display: format_pyg(s.currency_prefix, u64::from(p.price)),
            // Explicit availability check: a zero price stays purchasable.
            unit: if p.available { Some(p.price) } else { None },
            group: v.categories[p.category].id.clone(),
            key: p.id,
            title: p.name,
        })
        .collect();

    options.extend(v.categories.into_iter().map(|c| SelectOption {
        value: c.id,
        label: c.label,
    }));

    Ir {
        ir_version: IR_VERSION,
        document: Document {
            title: v.title,
            lang: v.lang,
        },
        options,
        slots: vec![
            Slot::Query,
            Slot::Group,
            Slot::Qty { len: rows.len() },
            Slot::Count,
            Slot::Total,
        ],
        rows,
        events: vec![
            Event {
                target: Target::Query,
                event: DomEvent::Input,
                handler: Handler::Filter,
            },
            Event {
                target: Target::Group,
                event: DomEvent::Change,
                handler: Handler::Filter,
            },
            Event {
                target: Target::Rows,
                event: DomEvent::Click,
                handler: Handler::Adjust,
            },
        ],
        effects: Effects {
            filter: vec![Write::RowHidden, Write::EmptyHidden],
            adjust: vec![Write::RowQuantity, Write::RowButtons, Write::SummaryText],
        },
        limit: v.limit,
    }
}

#[cfg(test)]
mod tests {
    use super::format_pyg;

    #[test]
    fn formats_guaranies() {
        let f = |n| format_pyg("Gs. ", n);
        assert_eq!(f(0), "Gs. 0");
        assert_eq!(f(7), "Gs. 7");
        assert_eq!(f(999), "Gs. 999");
        assert_eq!(f(1000), "Gs. 1.000");
        assert_eq!(f(12000), "Gs. 12.000");
        assert_eq!(f(25000), "Gs. 25.000");
        assert_eq!(f(123_456), "Gs. 123.456");
        assert_eq!(f(1_000_000_000), "Gs. 1.000.000.000");
        assert_eq!(f(9_007_199_254_740_991), "Gs. 9.007.199.254.740.991");
    }
}
