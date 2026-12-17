//! Output writer for version-3 builds: nested relative paths, atomic
//! replace, and safe stale-file cleanup. Only files listed in this
//! directory's previous `.flyntr-manifest.json` are ever removed, never
//! through a symbolic link and never an input.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::diagnostics::{Code, Diagnostic, Failure};

pub const MANIFEST: &str = ".flyntr-manifest.json";

fn io(what: &str, e: impl std::fmt::Display) -> Failure {
    Diagnostic::new(Code::Io, "<out>", "", format!("{what}: {e}")).into()
}

/// A safe output path: relative, no `..`, no hidden components.
pub fn valid_rel(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty()
        && !rel.contains('\\')
        && p.components()
            .all(|c| matches!(c, Component::Normal(s) if !s.to_string_lossy().starts_with('.')))
}

fn previous(out: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(out.join(MANIFEST)) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    v["outputs"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_owned))
                .filter(|s| valid_rel(s))
                .collect()
        })
        .unwrap_or_default()
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// No component of `rel` below `out` may be a symbolic link.
fn through_link(out: &Path, rel: &str) -> bool {
    let mut p = out.to_path_buf();
    for c in Path::new(rel).components() {
        p.push(c);
        if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) {
            return true;
        }
    }
    false
}

/// Write `files` under `out`.
///
/// # Errors
/// `E_IO` for filesystem failures; `E_USAGE` for writes through links or
/// over inputs.
pub fn write_tree(
    files: &[(String, Vec<u8>)],
    out: &Path,
    inputs: &[PathBuf],
) -> Result<(), Failure> {
    fs::create_dir_all(out).map_err(|e| io("cannot create output directory", e))?;
    let names: BTreeSet<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
    if names.len() != files.len() {
        return Err(io("duplicate output", "internal error"));
    }
    for (n, _) in files {
        if !valid_rel(n) {
            return Err(io("unsafe output path", n));
        }
        let target = out.join(n);
        if through_link(out, n)
            || fs::symlink_metadata(out.join(MANIFEST)).is_ok_and(|m| m.file_type().is_symlink())
        {
            return Err(Diagnostic::new(
                Code::Usage,
                n.as_str(),
                "",
                "refusing to write through a symbolic link",
            )
            .into());
        }
        if inputs.iter().any(|i| same_file(i, &target)) {
            return Err(Diagnostic::new(
                Code::Usage,
                n.as_str(),
                "",
                "refusing to overwrite an input file",
            )
            .into());
        }
    }
    let prev = previous(out);
    let manifest = format!(
        "{{\"generator\":\"flyntr\",\"outputs\":{}}}\n",
        serde_json::to_string(&names.iter().collect::<Vec<_>>()).expect("names serialize")
    );
    for (name, bytes) in files
        .iter()
        .map(|(n, b)| (n.as_str(), b.as_slice()))
        .chain([(MANIFEST, manifest.as_bytes())])
    {
        let target = out.join(name);
        if let Some(dir) = target.parent() {
            fs::create_dir_all(dir)
                .map_err(|e| io(&format!("cannot create directory for {name}"), e))?;
        }
        let file = target
            .file_name()
            .map(|f| f.to_string_lossy().into_owned())
            .unwrap_or_default();
        let tmp = target.with_file_name(format!(".{file}.flyntr-tmp"));
        fs::write(&tmp, bytes).map_err(|e| io(&format!("cannot write {name}"), e))?;
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(io(&format!("cannot replace {name}"), e));
        }
    }
    let mut dirs = BTreeSet::new();
    for stale in prev.iter().filter(|p| !names.contains(p.as_str())) {
        if through_link(out, stale) {
            continue;
        }
        let target = out.join(stale);
        if inputs.iter().any(|i| same_file(i, &target)) {
            continue;
        }
        if fs::symlink_metadata(&target).is_ok_and(|m| m.is_file()) {
            fs::remove_file(&target).map_err(|e| io(&format!("cannot remove stale {stale}"), e))?;
        }
        let mut d = Path::new(stale).parent();
        while let Some(x) = d.filter(|x| !x.as_os_str().is_empty()) {
            dirs.insert(x.to_path_buf());
            d = x.parent();
        }
    }
    // Deepest first; only directories that are now empty.
    for d in dirs.iter().rev() {
        let _ = fs::remove_dir(out.join(d));
    }
    Ok(())
}
