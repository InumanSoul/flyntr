//! Runtime fragments and the fragment manifest. Every build concatenates
//! generated constants with a fixed, ordered subset of these sources; the
//! manifest records which were included, why, and their hashes, so reuse
//! across examples is checkable from build outputs alone.

use std::fmt::Write as _;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Ownership layer of a fragment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// Collection core and measured runtime: shared by every collection view.
    Shared,
    /// View adapter: markup, labels, bindings, view-specific commands.
    View,
    /// Transport adapter (API mode).
    Transport,
    /// Probe hooks (debug builds only).
    Debug,
}

impl Role {
    fn as_str(self) -> &'static str {
        match self {
            Role::Shared => "shared",
            Role::View => "view",
            Role::Transport => "transport",
            Role::Debug => "debug",
        }
    }
}

pub struct Fragment {
    pub name: &'static str,
    /// Repository path of the source, for the manifest.
    pub path: &'static str,
    pub role: Role,
    pub source: &'static str,
}

pub const COLLECTION: Fragment = Fragment {
    name: "collection-core",
    path: "src/runtime/collection.js",
    role: Role::Shared,
    source: include_str!("../runtime/collection.js"),
};
pub const MEASURED_CORE: Fragment = Fragment {
    name: "measured-core",
    path: "src/experiment/measured-core.js",
    role: Role::Shared,
    source: include_str!("../experiment/measured-core.js"),
};
pub const MEASURED: Fragment = Fragment {
    name: "measured-runtime",
    path: "src/runtime/measured.js",
    role: Role::Shared,
    source: include_str!("../runtime/measured.js"),
};
pub const VIEW_CARDS: Fragment = Fragment {
    name: "view-cards",
    path: "src/runtime/view-cards.js",
    role: Role::View,
    source: include_str!("../runtime/view-cards.js"),
};
pub const VIEW_CARDS_IMAGES: Fragment = Fragment {
    name: "view-cards-images",
    path: "src/runtime/view-cards-images.js",
    role: Role::View,
    source: include_str!("../runtime/view-cards-images.js"),
};
pub const VIEW_TABLE: Fragment = Fragment {
    name: "view-table",
    path: "src/runtime/view-table.js",
    role: Role::View,
    source: include_str!("../runtime/view-table.js"),
};
pub const TRANSPORT: Fragment = Fragment {
    name: "transport-api",
    path: "src/runtime/transport.js",
    role: Role::Transport,
    source: include_str!("../runtime/transport.js"),
};
pub const HOOKS: Fragment = Fragment {
    name: "probe-hooks",
    path: "src/runtime/hooks.js",
    role: Role::Debug,
    source: include_str!("../runtime/hooks.js"),
};

pub const HOOKS_TABLE: Fragment = Fragment {
    name: "probe-hooks-table",
    path: "src/runtime/hooks-table.js",
    role: Role::Debug,
    source: include_str!("../runtime/hooks-table.js"),
};

pub(crate) fn sha(b: &[u8]) -> String {
    let mut s = String::with_capacity(64);
    for x in Sha256::digest(b) {
        let _ = write!(s, "{x:02x}");
    }
    s
}

/// The assembled script plus its manifest.
pub struct Script {
    pub js: String,
    pub manifest: Value,
}

/// `constants` is the generated header; `parts` are (fragment, reason) in
/// concatenation order; `boot` is the generated start call.
pub fn assemble(constants: &str, parts: &[(&Fragment, String)], boot: &str) -> Script {
    let mut js = String::from("\"use strict\";\n");
    js.push_str(constants);
    let mut list = Vec::new();
    for (f, why) in parts {
        js.push_str(f.source);
        list.push(json!({
            "name": f.name,
            "path": f.path,
            "role": f.role.as_str(),
            "bytes": f.source.len(),
            "sha256": sha(f.source.as_bytes()),
            "reason": why,
        }));
    }
    js.push_str(boot);
    let manifest = json!({
        "manifestVersion": 1,
        "generatedConstantsBytes": constants.len(),
        "bootBytes": boot.len(),
        "fragments": list,
        "scriptBytes": js.len(),
        "scriptGzipBytes": crate::v2::emit::gzip_len(js.as_bytes()),
        "scriptSha256": sha(js.as_bytes()),
    });
    Script { js, manifest }
}

pub(crate) fn js_str(s: &str) -> String {
    serde_json::to_string(s).expect("string serializes")
}

/// JSON for an inline `<script type="application/json">`.
pub(crate) fn inert_json(v: &Value) -> String {
    crate::v2::emit::inert_json(v)
}
