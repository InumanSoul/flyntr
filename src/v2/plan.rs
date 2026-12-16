//! v2 plan: typed IR, the item catalogue and the pure `optimize` pass.
//!
//! Lowering produces a *candidate* plan holding every item the compiler can
//! emit, each tagged with the condition ([`Need`]) under which it is
//! reachable. `optimize` evaluates those conditions against the enabled
//! roots and facts, keeping reachable items and recording why each removed
//! item was dropped. There is no general dependency solver: the catalogue
//! is a fixed, reviewable table (`CATALOGUE`).

use serde::Serialize;
use serde::ser::{SerializeTuple, Serializer};

use crate::ir::{Document, DomEvent, Event, Handler, SelectOption, Slot, Target, Write};
use crate::source::{Features, Requirements};

pub const IR_VERSION_2: u8 = 2;

/// Rendering strategy actually emitted (`auto` is resolved before this).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Strategy {
    /// A: every card in the DOM.
    Full,
    /// B: A plus `content-visibility: auto` with an intrinsic reserve.
    Deferred,
    /// C: bounded mounted range over plain JS records.
    Windowed,
    /// D: C with typed-array columns.
    Packed,
}

impl Strategy {
    pub fn as_str(self) -> &'static str {
        match self {
            Strategy::Full => "full",
            Strategy::Deferred => "deferred",
            Strategy::Windowed => "windowed",
            Strategy::Packed => "packed",
        }
    }
    pub fn is_windowed(self) -> bool {
        matches!(self, Strategy::Windowed | Strategy::Packed)
    }
}

/// Business and runtime roots of the dependency closure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Root {
    Base,
    Search,
    Categories,
    Cart,
    Availability,
    /// Runtime root for C/D: viewport, range, rebinding.
    Window,
    /// Runtime root for D only.
    Packed,
    /// Runtime root for B only.
    Deferred,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fragment {
    Normalize,
    FilterByName,
    FilterByGroup,
    Adjust,
    FormatMoney,
    /// C/D: inert JSON payload decode.
    Records,
    /// C/D: viewport measurement and scroll scheduling.
    Viewport,
    /// C/D: half-open range computation.
    Range,
    /// C/D: reuse of card nodes.
    Rebind,
    /// D: typed-array columns.
    Columns,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StyleGroup {
    Base,
    Search,
    Categories,
    Cart,
    Deferred,
    Window,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Output {
    IndexHtml,
    AppCss,
    AppJs,
}

impl Output {
    pub fn file_name(self) -> &'static str {
        match self {
            Output::IndexHtml => "index.html",
            Output::AppCss => "app.css",
            Output::AppJs => "app.js",
        }
    }
}

impl Serialize for Output {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.file_name())
    }
}

/// Markup and per-row metadata the emitter may produce.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Element {
    SearchControl,
    CategorySelect,
    Summary,
    EmptyStatus,
    ScriptTag,
    /// `data-group` on rows.
    RowGroup,
    /// `data-unit` and +/- controls on purchasable rows.
    RowPurchase,
    /// "Agotado" label on unavailable rows.
    SoldOutLabel,
    /// C/D: visually hidden live result count.
    ResultCount,
    /// C/D: inert `application/json` data payload.
    DataPayload,
}

/// When an item is reachable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    Always,
    Root(Root),
    /// Search or categories.
    AnyFilter,
    /// Any root that needs a script (filters, cart, window).
    Script,
    /// A filter exists or the source is empty (static empty state).
    EmptyState,
    /// Search or categories (shared label styles).
    AnyControl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Item {
    Slot(SlotId),
    Event(EventId),
    Fragment(Fragment),
    Style(StyleGroup),
    Output(Output),
    Element(Element),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SlotId {
    Query,
    Group,
    Qty,
    Count,
    Total,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum EventId {
    QueryInput,
    GroupChange,
    RowsClick,
    /// C/D: scroll on the list region.
    ListScroll,
}

impl Item {
    pub fn label(self) -> String {
        match self {
            Item::Slot(s) => format!("slot:{}", slot_name(s)),
            Item::Event(e) => format!("event:{}", event_name(e)),
            Item::Fragment(f) => format!("fragment:{}", json_name(&f)),
            Item::Style(s) => format!("style:{}", json_name(&s)),
            Item::Output(o) => format!("output:{}", o.file_name()),
            Item::Element(e) => format!("element:{}", json_name(&e)),
        }
    }
}

fn json_name<T: Serialize>(v: &T) -> String {
    serde_json::to_value(v)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn slot_name(s: SlotId) -> &'static str {
    match s {
        SlotId::Query => "query",
        SlotId::Group => "group",
        SlotId::Qty => "qty",
        SlotId::Count => "count",
        SlotId::Total => "total",
    }
}

fn event_name(e: EventId) -> &'static str {
    match e {
        EventId::QueryInput => "q.input",
        EventId::GroupChange => "group.change",
        EventId::RowsClick => "rows.click",
        EventId::ListScroll => "list.scroll",
    }
}

use Need::{Always, AnyControl, AnyFilter, EmptyState, Script};

/// The complete, ordered catalogue. Order here is emission/serialization order.
pub const CATALOGUE: &[(Item, Need)] = &[
    (Item::Slot(SlotId::Query), Need::Root(Root::Search)),
    (Item::Slot(SlotId::Group), Need::Root(Root::Categories)),
    (Item::Slot(SlotId::Qty), Need::Root(Root::Cart)),
    (Item::Slot(SlotId::Count), Need::Root(Root::Cart)),
    (Item::Slot(SlotId::Total), Need::Root(Root::Cart)),
    (Item::Event(EventId::QueryInput), Need::Root(Root::Search)),
    (
        Item::Event(EventId::GroupChange),
        Need::Root(Root::Categories),
    ),
    (Item::Event(EventId::RowsClick), Need::Root(Root::Cart)),
    (Item::Event(EventId::ListScroll), Need::Root(Root::Window)),
    (
        Item::Fragment(Fragment::Normalize),
        Need::Root(Root::Search),
    ),
    (
        Item::Fragment(Fragment::FilterByName),
        Need::Root(Root::Search),
    ),
    (
        Item::Fragment(Fragment::FilterByGroup),
        Need::Root(Root::Categories),
    ),
    (Item::Fragment(Fragment::Adjust), Need::Root(Root::Cart)),
    (
        Item::Fragment(Fragment::FormatMoney),
        Need::Root(Root::Cart),
    ),
    (Item::Fragment(Fragment::Records), Need::Root(Root::Window)),
    (Item::Fragment(Fragment::Viewport), Need::Root(Root::Window)),
    (Item::Fragment(Fragment::Range), Need::Root(Root::Window)),
    (Item::Fragment(Fragment::Rebind), Need::Root(Root::Window)),
    (Item::Fragment(Fragment::Columns), Need::Root(Root::Packed)),
    (Item::Style(StyleGroup::Base), Always),
    (Item::Style(StyleGroup::Search), Need::Root(Root::Search)),
    (
        Item::Style(StyleGroup::Categories),
        Need::Root(Root::Categories),
    ),
    (Item::Style(StyleGroup::Cart), Need::Root(Root::Cart)),
    (
        Item::Style(StyleGroup::Deferred),
        Need::Root(Root::Deferred),
    ),
    (Item::Style(StyleGroup::Window), Need::Root(Root::Window)),
    (Item::Output(Output::IndexHtml), Always),
    (Item::Output(Output::AppCss), Always),
    (Item::Output(Output::AppJs), Script),
    (
        Item::Element(Element::SearchControl),
        Need::Root(Root::Search),
    ),
    (
        Item::Element(Element::CategorySelect),
        Need::Root(Root::Categories),
    ),
    (Item::Element(Element::Summary), Need::Root(Root::Cart)),
    (Item::Element(Element::EmptyStatus), EmptyState),
    (Item::Element(Element::ScriptTag), Script),
    (
        Item::Element(Element::RowGroup),
        Need::Root(Root::Categories),
    ),
    (Item::Element(Element::RowPurchase), Need::Root(Root::Cart)),
    (
        Item::Element(Element::SoldOutLabel),
        Need::Root(Root::Availability),
    ),
    (
        Item::Element(Element::ResultCount),
        Need::Root(Root::Window),
    ),
    (
        Item::Element(Element::DataPayload),
        Need::Root(Root::Window),
    ),
];

/// Enabled roots plus the facts conditions may depend on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roots {
    pub search: bool,
    pub categories: bool,
    pub cart: bool,
    pub availability: bool,
    pub window: bool,
    pub packed: bool,
    pub deferred: bool,
    pub empty_source: bool,
}

impl Roots {
    pub fn new(f: Features, strategy: Strategy, rows: usize) -> Self {
        Roots {
            search: f.search,
            categories: f.categories,
            cart: f.cart,
            availability: f.availability,
            window: strategy.is_windowed(),
            packed: strategy == Strategy::Packed,
            deferred: strategy == Strategy::Deferred,
            empty_source: rows == 0,
        }
    }

    fn root(self, r: Root) -> bool {
        match r {
            Root::Base => true,
            Root::Search => self.search,
            Root::Categories => self.categories,
            Root::Cart => self.cart,
            Root::Availability => self.availability,
            Root::Window => self.window,
            Root::Packed => self.packed,
            Root::Deferred => self.deferred,
        }
    }

    pub fn eval(self, n: Need) -> bool {
        match n {
            Always => true,
            Need::Root(r) => self.root(r),
            AnyFilter | AnyControl => self.search || self.categories,
            Script => self.search || self.categories || self.cart || self.window,
            EmptyState => self.search || self.categories || self.empty_source,
        }
    }

    pub fn reason(self, n: Need) -> String {
        let on = |b: bool| if b { "enabled" } else { "disabled" };
        match n {
            Always => "base: always required".into(),
            Need::Root(r) => format!("{} {}", json_name(&r), on(self.root(r))),
            AnyFilter => format!("search or categories {}", on(self.eval(n))),
            AnyControl => format!(
                "a visible control (search or categories) {}",
                on(self.eval(n))
            ),
            Script => format!(
                "a script-backed root (search, categories, cart, window) {}",
                on(self.eval(n))
            ),
            EmptyState => {
                if self.empty_source {
                    "empty source always renders Sin resultados".into()
                } else {
                    format!("filters {} and source non-empty", on(self.eval(n)))
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub item: String,
    pub reason: String,
}

/// Plan items after optimization, in catalogue order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept(pub Vec<Item>);

impl Kept {
    pub fn has(&self, i: Item) -> bool {
        self.0.contains(&i)
    }
    pub fn fragment(&self, f: Fragment) -> bool {
        self.has(Item::Fragment(f))
    }
    pub fn element(&self, e: Element) -> bool {
        self.has(Item::Element(e))
    }
    pub fn style(&self, s: StyleGroup) -> bool {
        self.has(Item::Style(s))
    }
}

/// Pure pass: candidate items -> kept items with reasons.
/// Idempotent: optimizing an already-optimized item list keeps it unchanged.
pub fn optimize(candidates: &[Item], roots: &Roots) -> (Kept, Vec<Decision>, Vec<Decision>) {
    let mut kept = Vec::new();
    let (mut k, mut r) = (Vec::new(), Vec::new());
    for &(item, need) in CATALOGUE {
        if !candidates.contains(&item) {
            continue;
        }
        let d = Decision {
            item: item.label(),
            reason: roots.reason(need),
        };
        if roots.eval(need) {
            kept.push(item);
            k.push(d);
        } else {
            r.push(d);
        }
    }
    (Kept(kept), k, r)
}

pub fn all_items() -> Vec<Item> {
    CATALOGUE.iter().map(|(i, _)| *i).collect()
}

// ---------------------------------------------------------------- IR v2

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowV2 {
    pub key: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub display: String,
    /// Present only with the cart: `Some(Some(u))` purchasable, `Some(None)` not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<Option<u32>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sold_out: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EffectsV2 {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter: Option<Vec<Write>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjust: Option<Vec<Write>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<Vec<WindowWrite>>,
}

impl EffectsV2 {
    pub fn allowed(&self, h: Handler) -> &[Write] {
        match h {
            Handler::Filter => self.filter.as_deref().unwrap_or(&[]),
            Handler::Adjust => self.adjust.as_deref().unwrap_or(&[]),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum WindowWrite {
    #[serde(rename = "list.range")]
    ListRange,
    #[serde(rename = "row.bind")]
    RowBind,
    #[serde(rename = "count.text")]
    CountText,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Budgets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_js_gzip_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_mounted_elements: Option<u64>,
}

/// Window geometry carried as data (CSS px at root font size 16).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub overscan: u8,
    /// Expected stride in CSS px; the runtime re-measures and falls back on mismatch.
    pub stride_px: u16,
}

/// `[target, event, handler]` for v2, including the window scroll root.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventV2 {
    Business(Event),
    Scroll,
}

impl Serialize for EventV2 {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            EventV2::Business(e) => e.serialize(s),
            EventV2::Scroll => {
                let mut t = s.serialize_tuple(3)?;
                t.serialize_element("list")?;
                t.serialize_element("scroll")?;
                t.serialize_element("window")?;
                t.end()
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IrV2 {
    pub ir_version: u8,
    pub strategy: Strategy,
    pub document: Document,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<SelectOption>>,
    pub rows: Vec<RowV2>,
    pub slots: Vec<Slot>,
    pub events: Vec<EventV2>,
    pub effects: EffectsV2,
    pub fragments: Vec<Fragment>,
    pub styles: Vec<StyleGroup>,
    pub outputs: Vec<Output>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geometry: Option<Geometry>,
    pub requirements: Requirements,
    pub budgets: Budgets,
    /// Elements kept by the optimizer (markup the emitter may produce).
    #[serde(skip)]
    pub kept: Kept,
}

impl IrV2 {
    /// # Panics
    /// Never: the IR holds only strings, integers, booleans and arrays.
    pub fn to_pretty_json(&self) -> String {
        let mut s = serde_json::to_string_pretty(self).expect("IR serializes");
        s.push('\n');
        s
    }
}

/// Build the serialized IR projection from kept items.
pub fn project_slots(k: &Kept, rows: usize) -> Vec<Slot> {
    let mut v = Vec::new();
    for (item, slot) in [
        (SlotId::Query, Slot::Query),
        (SlotId::Group, Slot::Group),
        (SlotId::Qty, Slot::Qty { len: rows }),
        (SlotId::Count, Slot::Count),
        (SlotId::Total, Slot::Total),
    ] {
        if k.has(Item::Slot(item)) {
            v.push(slot);
        }
    }
    v
}

pub fn project_events(k: &Kept) -> Vec<EventV2> {
    let mut v = Vec::new();
    for (id, ev) in [
        (
            EventId::QueryInput,
            EventV2::Business(Event {
                target: Target::Query,
                event: DomEvent::Input,
                handler: Handler::Filter,
            }),
        ),
        (
            EventId::GroupChange,
            EventV2::Business(Event {
                target: Target::Group,
                event: DomEvent::Change,
                handler: Handler::Filter,
            }),
        ),
        (
            EventId::RowsClick,
            EventV2::Business(Event {
                target: Target::Rows,
                event: DomEvent::Click,
                handler: Handler::Adjust,
            }),
        ),
        (EventId::ListScroll, EventV2::Scroll),
    ] {
        if k.has(Item::Event(id)) {
            v.push(ev);
        }
    }
    v
}

pub fn project_effects(k: &Kept) -> EffectsV2 {
    let filter = (k.fragment(Fragment::FilterByName) || k.fragment(Fragment::FilterByGroup))
        .then(|| vec![Write::RowHidden, Write::EmptyHidden]);
    let adjust = k
        .fragment(Fragment::Adjust)
        .then(|| vec![Write::RowQuantity, Write::RowButtons, Write::SummaryText]);
    let window = k.fragment(Fragment::Rebind).then(|| {
        vec![
            WindowWrite::ListRange,
            WindowWrite::RowBind,
            WindowWrite::CountText,
        ]
    });
    EffectsV2 {
        filter,
        adjust,
        window,
    }
}

pub fn project<T: Copy>(k: &Kept, f: impl Fn(Item) -> Option<T>) -> Vec<T> {
    k.0.iter().filter_map(|i| f(*i)).collect()
}

pub fn options_if(k: &Kept, options: Vec<SelectOption>) -> Option<Vec<SelectOption>> {
    k.element(Element::CategorySelect).then_some(options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optimize_is_idempotent_for_every_root_combination() {
        for bits in 0u16..256 {
            let b = |i: u16| bits & (1u16 << i) != 0;
            let roots = Roots {
                search: b(0),
                categories: b(1),
                cart: b(2),
                availability: b(3),
                window: b(4),
                packed: b(4) && b(5),
                deferred: !b(4) && b(5),
                empty_source: b(6),
            };
            let (once, _, _) = optimize(&all_items(), &roots);
            let (twice, k2, r2) = optimize(&once.0, &roots);
            assert_eq!(once, twice);
            assert_eq!(k2.len(), once.0.len());
            assert!(r2.is_empty());
        }
    }

    #[test]
    fn catalogue_has_no_duplicates() {
        let items = all_items();
        let mut sorted = items.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), items.len());
    }
}
