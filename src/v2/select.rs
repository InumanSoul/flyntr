//! M4: `rendering.strategy = "auto"`, resolved only from an explicit local
//! profile (a decision table measured on one browser/device profile).
//!
//! There is no cost model and no runtime device sniffing. Order:
//! 1. eliminate candidates that violate a hard requirement;
//! 2. emit each remaining candidate and eliminate any that break a budget
//!    (deterministic byte caps and the conservative mounted-element bound);
//! 3. if a profile is given, its layout revision matches, its feature set
//!    equals the app's, and the product count lies inside a validated band,
//!    choose that band's strategy if it is still feasible;
//! 4. otherwise choose `full` if feasible;
//! 5. otherwise fail with `E_BUDGET_CONFLICT`. Requirements and budgets are
//!    never relaxed silently.

use std::fmt::Write as _;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::emit::{self, ArtifactsV2};
use super::explain::{self, Explain};
use super::plan::{IrV2, Strategy};
use super::{ValidatedV2, lower_v2, rejections};
use crate::diagnostics::{Code, Diagnostic, Failure};
use crate::source::Features;

/// Changes whenever emitted geometry, CSS or runtime changes in a way that
/// could invalidate measurements. Profiles pin it; a mismatch is stale.
pub const LAYOUT_REVISION: &str = "v2-list-80px-overscan4-ci-calc";

/// Strategies a profile band may name. `packed` was retired in M3.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BandStrategy {
    Full,
    Deferred,
    Windowed,
}

impl BandStrategy {
    fn strategy(self) -> Strategy {
        match self {
            BandStrategy::Full => Strategy::Full,
            BandStrategy::Deferred => Strategy::Deferred,
            BandStrategy::Windowed => Strategy::Windowed,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Band {
    /// Inclusive bounds. Only tested sizes, never extrapolated.
    pub min_products: u32,
    pub max_products: u32,
    /// Validated strategies in order of preference; the first one that
    /// survives requirements and budgets is chosen.
    pub prefer: Vec<BandStrategy>,
    pub evidence: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Environment {
    pub browser: String,
    pub viewport: String,
    pub device: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Profile {
    pub profile_version: u8,
    pub name: String,
    pub layout_revision: String,
    pub environment: Environment,
    pub features: FeaturesKey,
    pub bands: Vec<Band>,
}

/// Same shape as `view.features`; kept separate so a profile is parsed on
/// its own terms.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct FeaturesKey {
    pub search: bool,
    pub categories: bool,
    pub cart: bool,
    pub availability: bool,
}

impl FeaturesKey {
    fn matches(self, f: Features) -> bool {
        self.search == f.search
            && self.categories == f.categories
            && self.cart == f.cart
            && self.availability == f.availability
    }
}

/// A parsed profile plus its pinned identity.
#[derive(Debug, Clone)]
pub struct LoadedProfile {
    pub profile: Profile,
    pub sha256: String,
    pub file: String,
}

fn profile_error(file: &str, pointer: &str, msg: impl Into<String>) -> Failure {
    Diagnostic::new(Code::Profile, file, pointer, msg).into()
}

/// Parse and check a profile from bytes.
///
/// # Errors
/// `E_PROFILE` for malformed JSON, unknown fields or strategies (unknown
/// capabilities), an unsupported version, a stale layout revision, or
/// overlapping / inverted bands.
pub fn parse_profile(file: &str, bytes: &[u8]) -> Result<LoadedProfile, Failure> {
    let de = &mut serde_json::Deserializer::from_slice(bytes);
    let profile: Profile = serde_path_to_error::deserialize(de).map_err(|e| {
        let p = e.path().to_string();
        profile_error(
            file,
            &if p == "." {
                String::new()
            } else {
                format!("/{}", p.replace('.', "/"))
            },
            format!("invalid profile: {}", e.inner()),
        )
    })?;
    if profile.profile_version != 1 {
        return Err(profile_error(file, "/profileVersion", "expected 1"));
    }
    if profile.layout_revision != LAYOUT_REVISION {
        return Err(profile_error(
            file,
            "/layoutRevision",
            format!(
                "stale profile: measured with layout {:?}, this compiler emits {LAYOUT_REVISION:?}; re-measure",
                profile.layout_revision
            ),
        ));
    }
    let mut bands: Vec<&Band> = profile.bands.iter().collect();
    bands.sort_by_key(|b| b.min_products);
    for (i, b) in profile.bands.iter().enumerate() {
        if b.min_products > b.max_products {
            return Err(profile_error(
                file,
                &format!("/bands/{i}"),
                "minProducts exceeds maxProducts",
            ));
        }
        if b.prefer.is_empty() {
            return Err(profile_error(
                file,
                &format!("/bands/{i}/prefer"),
                "a band must prefer at least one strategy",
            ));
        }
    }
    for w in bands.windows(2) {
        if w[1].min_products <= w[0].max_products {
            return Err(profile_error(file, "/bands", "bands overlap"));
        }
    }
    let mut sha = String::with_capacity(64);
    for b in Sha256::digest(bytes) {
        let _ = write!(sha, "{b:02x}");
    }
    Ok(LoadedProfile {
        profile,
        sha256: sha,
        file: file.to_owned(),
    })
}

/// Read a profile file.
///
/// # Errors
/// `E_IO` if unreadable, then see [`parse_profile`].
pub fn load_profile(path: &Path) -> Result<LoadedProfile, Failure> {
    let name = path.file_name().map_or_else(
        || "profile".to_owned(),
        |n| n.to_string_lossy().into_owned(),
    );
    let bytes = std::fs::read(path)
        .map_err(|e| Failure::from(Diagnostic::new(Code::Io, name.clone(), "", e.to_string())))?;
    parse_profile(&name, &bytes)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub strategy: Strategy,
    /// `selected`, `feasible` or `rejected`.
    pub status: &'static str,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRef {
    pub name: String,
    pub sha256: String,
    pub layout_revision: &'static str,
    pub environment: Environment,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub mode: &'static str,
    pub profile: Option<ProfileRef>,
    pub products: usize,
    pub band: Option<Band>,
    pub selected: Strategy,
    pub reason: String,
    pub candidates: Vec<Candidate>,
}

type Compiled = (IrV2, ArtifactsV2, Explain);

const RETIRED_PACKED: &str =
    "retired in M3: not at least 10% lower incremental renderer PSS than windowed at 10,000";

/// Steps 1–2: eliminate by requirements, then emit and eliminate by budgets.
fn evaluate(v: &ValidatedV2) -> (Vec<Candidate>, Vec<(Strategy, Compiled)>) {
    let mut candidates = Vec::new();
    let mut feasible: Vec<(Strategy, Compiled)> = Vec::new();
    for s in [
        Strategy::Full,
        Strategy::Deferred,
        Strategy::Windowed,
        Strategy::Packed,
    ] {
        if s == Strategy::Packed {
            candidates.push(Candidate {
                strategy: s,
                status: "rejected",
                reasons: vec![RETIRED_PACKED.to_owned()],
            });
            continue;
        }
        let why = rejections(s, &v.requirements);
        if !why.is_empty() {
            candidates.push(Candidate {
                strategy: s,
                status: "rejected",
                reasons: why.iter().map(|w| (*w).to_owned()).collect(),
            });
            continue;
        }
        let (ir, trace) = lower_v2(v.clone(), s);
        let art = match emit::emit_v2(&ir) {
            Ok(a) => a,
            Err(f) => {
                candidates.push(Candidate {
                    strategy: s,
                    status: "rejected",
                    reasons: vec![f.message],
                });
                continue;
            }
        };
        let ex = explain::explain(&ir, &trace, &art);
        let over: Vec<String> = ex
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
        if over.is_empty() {
            candidates.push(Candidate {
                strategy: s,
                status: "feasible",
                reasons: Vec::new(),
            });
            feasible.push((s, (ir, art, ex)));
        } else {
            candidates.push(Candidate {
                strategy: s,
                status: "rejected",
                reasons: over,
            });
        }
    }
    (candidates, feasible)
}

/// Resolve `auto`. Returns the chosen plan, artifacts and explanation (with
/// the selection record attached).
///
/// # Errors
/// `E_BUDGET_CONFLICT` when no candidate is feasible or none may be chosen.
#[allow(clippy::many_single_char_names)]
pub fn select(v: &ValidatedV2, profile: Option<&LoadedProfile>) -> Result<Compiled, Failure> {
    let n = v.products.len();
    let (mut candidates, feasible) = evaluate(v);
    let is_feasible = |s: Strategy| feasible.iter().any(|(f, _)| *f == s);

    let mut band = None;
    let (choice, reason) = match profile {
        None => (
            is_feasible(Strategy::Full).then_some(Strategy::Full),
            "no profile: default full".to_owned(),
        ),
        Some(p) if !p.profile.features.matches(v.features) => (
            is_feasible(Strategy::Full).then_some(Strategy::Full),
            "profile was measured with a different feature set: default full".to_owned(),
        ),
        Some(p) => {
            let n32 = u32::try_from(n).unwrap_or(u32::MAX);
            match p
                .profile
                .bands
                .iter()
                .find(|b| b.min_products <= n32 && n32 <= b.max_products)
            {
                None => (
                    is_feasible(Strategy::Full).then_some(Strategy::Full),
                    format!("{n} products is outside every validated band: default full"),
                ),
                Some(b) => {
                    band = Some(b.clone());
                    let names = b
                        .prefer
                        .iter()
                        .map(|s| s.strategy().as_str())
                        .collect::<Vec<_>>()
                        .join(", ");
                    match b
                        .prefer
                        .iter()
                        .map(|s| s.strategy())
                        .find(|s| is_feasible(*s))
                    {
                        Some(s) => (
                            Some(s),
                            format!(
                                "validated band {}..={} (prefers {names}) selects {}",
                                b.min_products,
                                b.max_products,
                                s.as_str()
                            ),
                        ),
                        None => (
                            is_feasible(Strategy::Full).then_some(Strategy::Full),
                            format!(
                                "no preferred strategy of the band ({names}) is feasible here: default full"
                            ),
                        ),
                    }
                }
            }
        }
    };

    let Some(choice) = choice else {
        return Err(conflict(
            n,
            &candidates,
            &feasible.iter().map(|(s, _)| *s).collect::<Vec<_>>(),
        ));
    };
    for c in &mut candidates {
        if c.strategy == choice {
            c.status = "selected";
        }
    }
    let selection = Selection {
        mode: "auto",
        profile: profile.map(|p| ProfileRef {
            name: p.profile.name.clone(),
            sha256: p.sha256.clone(),
            layout_revision: LAYOUT_REVISION,
            environment: p.profile.environment.clone(),
        }),
        products: n,
        band,
        selected: choice,
        reason,
        candidates,
    };
    let (_, (ir, art, mut ex)) = feasible
        .into_iter()
        .find(|(s, _)| *s == choice)
        .expect("choice is feasible");
    ex.selection = Some(selection);
    Ok((ir, art, ex))
}

fn conflict(n: usize, candidates: &[Candidate], feasible: &[Strategy]) -> Failure {
    let mut diags = Vec::new();
    let mut summary = format!("no strategy may be selected for {n} products; rejected:");
    for c in candidates.iter().filter(|c| c.status == "rejected") {
        let _ = write!(
            summary,
            " {}: {};",
            c.strategy.as_str(),
            c.reasons.join(", ")
        );
    }
    let mut suggestions: Vec<String> = Vec::new();
    let all = candidates.iter().flat_map(|c| c.reasons.iter());
    for r in all {
        let s = if r.starts_with("maxMountedElements") {
            "raise maxMountedElements".to_owned()
        } else if r.starts_with("maxJsGzipBytes") {
            "raise maxJsGzipBytes".to_owned()
        } else if r.ends_with(" required") {
            format!(
                "review {} with the product owner",
                r.trim_end_matches(" required")
            )
        } else {
            continue;
        };
        if !suggestions.contains(&s) {
            suggestions.push(s);
        }
    }
    for s in feasible {
        suggestions.push(format!(
            "{} is feasible but not validated for this size: set it explicitly or supply a profile with a validated band",
            s.as_str()
        ));
    }
    if !suggestions.is_empty() {
        let _ = write!(summary, " suggestions: {}", suggestions.join("; "));
    }
    diags.push(Diagnostic::new(
        Code::BudgetConflict,
        "app.json",
        "/rendering/strategy",
        summary,
    ));
    Failure(diags)
}
