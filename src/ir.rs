//! Typed intermediate representation. The serialized form is the golden
//! contract (`expected.ir.json`); internally everything is a closed enum or
//! a typed record. Addresses stay symbolic (slot names, element roles);
//! the emitter is the only place that maps them to DOM ids and selectors.

use serde::Serialize;
use serde::ser::{SerializeTuple, Serializer};

use crate::source::Lang;

pub const IR_VERSION: u8 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ir {
    pub ir_version: u8,
    pub document: Document,
    /// `[value, label]` in display order, leading "all" choice first.
    pub options: Vec<SelectOption>,
    pub rows: Vec<Row>,
    pub slots: Vec<Slot>,
    pub events: Vec<Event>,
    pub effects: Effects,
    pub limit: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Document {
    pub title: String,
    pub lang: Lang,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectOption {
    pub value: String,
    pub label: String,
}

impl Serialize for SelectOption {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut t = s.serialize_tuple(2)?;
        t.serialize_element(&self.value)?;
        t.serialize_element(&self.label)?;
        t.end()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Row {
    /// Stable product ID.
    pub key: String,
    pub title: String,
    pub group: String,
    /// Pre-formatted price, e.g. `Gs. 25.000`.
    pub display: String,
    /// Purchasable unit price; `None` (null) for unavailable products.
    /// `Some(0)` is a valid free product.
    pub unit: Option<u32>,
}

/// Runtime state slot: `[name, type, initial-or-length]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Slot {
    Query,
    Group,
    /// Zero-filled quantity per row; carries the array length.
    Qty {
        len: usize,
    },
    Count,
    Total,
}

impl Serialize for Slot {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut t = s.serialize_tuple(3)?;
        match self {
            Slot::Query => {
                t.serialize_element("query")?;
                t.serialize_element("string")?;
                t.serialize_element("")?;
            }
            Slot::Group => {
                t.serialize_element("group")?;
                t.serialize_element("string")?;
                t.serialize_element("")?;
            }
            Slot::Qty { len } => {
                t.serialize_element("qty")?;
                t.serialize_element("u8[]")?;
                t.serialize_element(len)?;
            }
            Slot::Count => {
                t.serialize_element("count")?;
                t.serialize_element("u32")?;
                t.serialize_element(&0u32)?;
            }
            Slot::Total => {
                t.serialize_element("total")?;
                t.serialize_element("u64")?;
                t.serialize_element(&0u64)?;
            }
        }
        t.end()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Target {
    #[serde(rename = "q")]
    Query,
    #[serde(rename = "group")]
    Group,
    #[serde(rename = "rows")]
    Rows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DomEvent {
    Input,
    Change,
    Click,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Handler {
    Filter,
    Adjust,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Event {
    pub target: Target,
    pub event: DomEvent,
    pub handler: Handler,
}

impl Serialize for Event {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut t = s.serialize_tuple(3)?;
        t.serialize_element(&self.target)?;
        t.serialize_element(&self.event)?;
        t.serialize_element(&self.handler)?;
        t.end()
    }
}

/// A DOM write a handler is allowed to perform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub enum Write {
    #[serde(rename = "row.hidden")]
    RowHidden,
    #[serde(rename = "empty.hidden")]
    EmptyHidden,
    #[serde(rename = "row.quantity")]
    RowQuantity,
    #[serde(rename = "row.buttons")]
    RowButtons,
    #[serde(rename = "summary.text")]
    SummaryText,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Effects {
    pub filter: Vec<Write>,
    pub adjust: Vec<Write>,
}

impl Effects {
    pub fn allowed(&self, h: Handler) -> &[Write] {
        match h {
            Handler::Filter => &self.filter,
            Handler::Adjust => &self.adjust,
        }
    }
}

impl Ir {
    /// Pretty JSON, deterministic (struct field order, source array order).
    ///
    /// # Panics
    /// Never: the IR contains only strings, integers and arrays.
    pub fn to_pretty_json(&self) -> String {
        let mut s = serde_json::to_string_pretty(self).expect("IR serializes");
        s.push('\n');
        s
    }
}
