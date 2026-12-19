pub mod ast;
pub mod exec;
mod query;
mod read;
pub mod receipts;
mod ship;
mod tx;
mod verify;

use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::{Value, json};

pub const MAX_OUT: usize = 8000;

pub fn list() -> Value {
    json!([
        {
            "name": "code_query",
            "description": "Search code with regex or list files respecting .gitignore and glob filters.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "pattern": { "type": "string" },
                    "cwd": { "type": "string" },
                    "glob": { "type": "array", "items": { "type": "string" } },
                    "fixedStrings": { "type": "boolean" },
                    "caseInsensitive": { "type": "boolean" },
                    "filesOnly": { "type": "boolean" },
                    "maxResults": { "type": "integer" }
                }
            }
        },
        {
            "name": "code_read",
            "description": "Read a file with blake3 file hash and per-line hashline anchors.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "cwd": { "type": "string" },
                    "startLine": { "type": "integer" },
                    "endLine": { "type": "integer" },
                    "maxLines": { "type": "integer" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "rpatch_tx",
            "description": "Atomic multi-op file transaction (edit, create, delete, rename) with hashline anchors and guardrails.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "dryRun": { "type": "boolean" },
                    "strictSyntax": { "type": "boolean" },
                    "ops": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "op": { "type": "string", "enum": ["edit", "create", "delete", "rename"] },
                                "path": { "type": "string" },
                                "to": { "type": "string" },
                                "content": { "type": "string" },
                                "overwrite": { "type": "boolean" },
                                "expectedHash": { "type": "string" },
                                "start": { "type": "string" },
                                "end": { "type": "string" },
                                "mode": { "type": "string", "enum": ["replace", "insert_after", "insert_before"] },
                                "edits": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "start": { "type": "string" },
                                            "end": { "type": "string" },
                                            "mode": { "type": "string", "enum": ["replace", "insert_after", "insert_before"] },
                                            "content": { "type": "string" }
                                        },
                                        "required": ["start"]
                                    }
                                }
                            },
                            "required": ["op", "path"]
                        }
                    }
                },
                "required": ["ops"]
            }
        },
        {
            "name": "workspace_verify",
            "description": "Run allowlisted workspace checks (auto, cargo_*, bun_*, tsc, ruff, mypy, dotnet).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "mode": { "type": "string" },
                    "timeoutSec": { "type": "integer" }
                }
            }
        },
        {
            "name": "run_bounded",
            "description": "Run a shell command with no-profile mode, timeout, ANSI stripping, and bounded output.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "cwd": { "type": "string" },
                    "timeoutSec": { "type": "integer" },
                    "maxBytes": { "type": "integer" },
                    "shell": { "type": "string", "enum": ["powershell", "cmd"] }
                },
                "required": ["command"]
            }
        },
        {
            "name": "ship_plan",
            "description": "Generate deterministic SemVer release plan and blockers from git history.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" }
                }
            }
        },
        {
            "name": "code_outline",
            "description": "List AST symbols (TS/JS/Rust/Python) with line ranges, anchors, and syntax error count.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "cwd": { "type": "string" },
                    "maxDepth": { "type": "integer" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "code_symbol",
            "description": "Search AST symbol definitions across workspace (TS/JS/Rust/Python).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "cwd": { "type": "string" },
                    "glob": { "type": "array", "items": { "type": "string" } },
                    "kind": { "type": "string" },
                    "exact": { "type": "boolean" },
                    "maxResults": { "type": "integer" }
                },
                "required": ["name"]
            }
        },
        {
            "name": "rpatch_receipts",
            "description": "List or inspect durable redb transaction receipts and proof hashes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "txId": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        },
        {
            "name": "rpatch_undo",
            "description": "Durably undo a recorded rpatch_tx receipt (with conflict detection).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "txId": { "type": "string" },
                    "cwd": { "type": "string" },
                    "force": { "type": "boolean" }
                },
                "required": ["txId"]
            }
        }
    ])
}

pub fn call(name: &str, args: &Value) -> Result<String, String> {
    match name {
        "code_query" => query::run(args),
        "code_read" => read::run(args),
        "rpatch_tx" => tx::run(args),
        "workspace_verify" => verify::run(args),
        "run_bounded" => exec::run(args),
        "ship_plan" => ship::run(args),
        "code_outline" => ast::run_outline(args),
        "code_symbol" => ast::run_symbol(args),
        "rpatch_receipts" => receipts::run_receipts(args),
        "rpatch_undo" => receipts::run_undo(args),
        other => Err(format!("Unknown tool: {other}")),
    }
}

pub fn detect_eol(bytes: &[u8]) -> &'static str {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
            crlf += 1;
            i += 2;
        } else {
            if bytes[i] == b'\n' {
                lf += 1;
            }
            i += 1;
        }
    }
    if crlf > lf { "crlf" } else { "lf" }
}

pub fn is_binary(bytes: &[u8]) -> bool {
    let probe_len = bytes.len().min(8192);
    bytes[..probe_len].contains(&0)
}

pub fn line_hash2(line: &str) -> String {
    let clean = line.trim_end_matches('\r');
    let hex = blake3::hash(clean.as_bytes()).to_hex();
    hex.as_str()[..2].to_string()
}

pub fn resolve_base(cwd: Option<&str>) -> Result<PathBuf, String> {
    let raw = match cwd.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => std::env::current_dir().map_err(|e| format!("Failed to get cwd: {e}"))?,
    };
    if !raw.exists() {
        return Err(format!("Directory not found: {}", raw.display()));
    }
    fs::canonicalize(&raw).map_err(|e| format!("Failed to resolve cwd: {e}"))
}

pub fn normalize_rel(rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return Err("Path must be relative to cwd".into());
    }

    let mut norm = PathBuf::new();
    let mut depth: isize = 0;
    for comp in rel_path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir => {
                return Err("Path must be relative to cwd".into());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                depth -= 1;
                if depth < 0 {
                    return Err("Path escapes target directory".into());
                }
                norm.pop();
            }
            Component::Normal(part) => {
                depth += 1;
                norm.push(part);
            }
        }
    }

    if norm.as_os_str().is_empty() {
        return Err("Path cannot be empty or resolve to cwd root".into());
    }
    Ok(norm)
}

fn check_ancestor_and_rebuild(canon_base: &Path, joined: &Path) -> Result<PathBuf, String> {
    let mut cur = joined;
    let mut tail: Vec<&OsStr> = Vec::new();
    while !cur.exists() {
        let Some(name) = cur.file_name() else {
            break;
        };
        tail.push(name);
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent;
    }

    if cur.exists() {
        let canon_anc =
            fs::canonicalize(cur).map_err(|e| format!("Failed to resolve ancestor: {e}"))?;
        if !canon_anc.starts_with(canon_base) {
            return Err("Path escapes target directory via symlink or junction".into());
        }
        let mut rebuilt = canon_anc;
        for part in tail.into_iter().rev() {
            rebuilt.push(part);
        }
        return Ok(rebuilt);
    }

    Ok(joined.to_path_buf())
}

pub fn safe_join(base: &Path, rel: &str) -> Result<PathBuf, String> {
    let canon_base =
        fs::canonicalize(base).map_err(|e| format!("Failed to canonicalize base: {e}"))?;
    let norm = normalize_rel(rel)?;
    let joined = canon_base.join(&norm);
    if joined.exists() {
        let canon_target =
            fs::canonicalize(&joined).map_err(|e| format!("Failed to resolve path: {e}"))?;
        if !canon_target.starts_with(&canon_base) {
            return Err("Path escapes target directory via symlink or junction".into());
        }
        return Ok(canon_target);
    }
    check_ancestor_and_rebuild(&canon_base, &joined)
}

pub fn safe_join_preserve_leaf(base: &Path, rel: &str) -> Result<PathBuf, String> {
    let canon_base =
        fs::canonicalize(base).map_err(|e| format!("Failed to canonicalize base: {e}"))?;
    let norm = normalize_rel(rel)?;
    let leaf = norm
        .file_name()
        .ok_or_else(|| "Path must point to a file".to_string())?
        .to_os_string();
    let parent_rel = norm.parent().unwrap_or_else(|| Path::new(""));
    let parent_joined = if parent_rel.as_os_str().is_empty() {
        canon_base.clone()
    } else {
        check_ancestor_and_rebuild(&canon_base, &canon_base.join(parent_rel))?
    };
    if !parent_joined.starts_with(&canon_base) {
        return Err("Path escapes target directory via symlink or junction".into());
    }
    Ok(parent_joined.join(leaf))
}

pub fn rel_display(base: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(base).unwrap_or(path);
    let s = rel.to_string_lossy().replace('\\', "/");
    s.trim_start_matches("./").to_string()
}
