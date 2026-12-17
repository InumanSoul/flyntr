//! IR version 3: the resolved projection a version-3 build is emitted from.
//! `flyntr ir` prints it. It records names and types after resolution, the
//! collection operations, the projection and the runtime fragments chosen,
//! never record data.

use serde_json::{Value, json};

use super::{Collection, DataKind, Direction, Renderer, ViewSpec};

pub const IR_VERSION: u8 = 3;

pub(crate) fn collection_ir(c: &Collection, projection: &str, fragments: &Value) -> Value {
    let a = &c.app;
    let col = &a.collection;
    let row_state: Vec<&str> = match &a.view {
        ViewSpec::Cards(v) => {
            if v.cart.is_some() {
                vec!["quantity"]
            } else {
                vec![]
            }
        }
        ViewSpec::Table(t) => {
            let mut s = Vec::new();
            if t.selection {
                s.push("selected");
            }
            if !t.edit.is_empty() {
                s.push("draft");
                if a.data.kind == DataKind::Api {
                    s.push("pending");
                }
            }
            s
        }
    };
    let names: Vec<Value> = fragments["fragments"]
        .as_array()
        .map(|l| l.iter().map(|f| f["name"].clone()).collect())
        .unwrap_or_default();
    json!({
        "irVersion": IR_VERSION,
        "kind": "collection",
        "document": {"title": a.title, "lang": a.lang.as_str()},
        "collection": {
            "source": a.data.records,
            "transport": match a.data.kind { DataKind::Snapshot => "snapshot", DataKind::Api => "api" },
            "records": if a.data.kind == DataKind::Snapshot { json!(c.records.len()) } else { Value::Null },
            "maxRecords": col.max_records,
            "key": col.key,
            "fields": c.fields,
            "searchFields": col.search,
            "filterFields": col.filters,
            "sortable": col.sortable,
            "sort": col.sort.iter().map(|s| json!({"field": s.field, "direction": match s.direction { Direction::Asc => "asc", Direction::Desc => "desc" }})).chain([json!({"field": col.key, "direction": "asc"})]).collect::<Vec<_>>(),
            "projection": projection,
            "rowState": row_state,
            "renderer": match col.renderer { Renderer::Measured => "measured", Renderer::Full => "full" },
        },
        "requirements": a.requirements,
        "fragments": names,
    })
}
