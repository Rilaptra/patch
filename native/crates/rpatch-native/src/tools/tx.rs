use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::ast;
use super::receipts::{self, TxOpRecord};
use super::{
    MAX_OUT, detect_eol, is_binary, line_hash2, normalize_rel, rel_display, resolve_base,
    safe_join, safe_join_preserve_leaf,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum EditMode {
    Replace,
    InsertAfter,
    InsertBefore,
}

struct EditHunk {
    start_line: usize,
    end_line: usize,
    mode: EditMode,
    content: String,
}

enum PlannedOp {
    Edit {
        target: PathBuf,
        rel: String,
        old_bytes: Vec<u8>,
        new_bytes: Vec<u8>,
        new_hash8: String,
        line_count: usize,
    },
    Create {
        target: PathBuf,
        rel: String,
        old_bytes: Option<Vec<u8>>,
        new_bytes: Vec<u8>,
        new_hash8: String,
    },
    Delete {
        target: PathBuf,
        rel: String,
        old_bytes: Vec<u8>,
    },
    Rename {
        src: PathBuf,
        dst: PathBuf,
        rel_src: String,
        rel_dst: String,
        is_case_only: bool,
        dst_old_bytes: Option<Vec<u8>>,
    },
}

enum RollbackEntry {
    RestoreFile {
        path: PathBuf,
        old_bytes: Vec<u8>,
    },
    RemoveCreated {
        path: PathBuf,
    },
    UndoRename {
        src: PathBuf,
        dst: PathBuf,
        is_case_only: bool,
        dst_old_bytes: Option<Vec<u8>>,
    },
}

fn target_key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

fn check_protected_path(norm_rel: &Path) -> Result<(), String> {
    for comp in norm_rel.components() {
        if let Component::Normal(os) = comp {
            let s = os.to_string_lossy();
            let lower = s.to_ascii_lowercase();
            if lower == ".git" {
                return Err(format!(
                    "Blocked protected path: {}",
                    norm_rel.to_string_lossy().replace('\\', "/")
                ));
            }
        }
    }

    if let Some(name_os) = norm_rel.file_name() {
        let lower = name_os.to_string_lossy().to_ascii_lowercase();
        let is_protected_env = lower == ".env"
            || (lower.starts_with(".env.")
                && !matches!(
                    lower.as_str(),
                    ".env.example" | ".env.sample" | ".env.template"
                ));
        let is_protected_key = lower.ends_with(".pem")
            || lower.ends_with(".key")
            || lower == "id_rsa"
            || lower == "id_ed25519";

        if is_protected_env || is_protected_key {
            return Err(format!(
                "Blocked protected path: {}",
                norm_rel.to_string_lossy().replace('\\', "/")
            ));
        }
    }

    Ok(())
}

fn verify_expected_hash(rel: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
    let Some(raw) = expected.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    if !(8..=64).contains(&raw.len()) || !raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid expectedHash for {rel}: must be 8..64 hex characters"
        ));
    }
    let actual = blake3::hash(bytes).to_hex();
    let expected_lower = raw.to_ascii_lowercase();
    if !actual.as_str().starts_with(&expected_lower) {
        return Err(format!(
            "expectedHash mismatch for {rel}: expected {expected_lower}, actual {}",
            &actual.as_str()[..8]
        ));
    }
    Ok(())
}

fn parse_anchor(raw: &str, field: &str, rel: &str) -> Result<(usize, String), String> {
    let mut parts = raw.split('|');
    let line_str = parts
        .next()
        .ok_or_else(|| format!("Invalid {field} anchor in {rel}: '{raw}'"))?;
    let hh_str = parts
        .next()
        .ok_or_else(|| format!("Invalid {field} anchor in {rel}: '{raw}' (expected '<line>|<2hex>')"))?;
    if parts.next().is_some() {
        return Err(format!(
            "Invalid {field} anchor in {rel}: '{raw}' (expected '<line>|<2hex>')"
        ));
    }
    let line_num: usize = line_str
        .parse()
        .map_err(|_| format!("Invalid line number in {field} anchor for {rel}: '{raw}'"))?;
    if line_num == 0 {
        return Err(format!("Line number must be >= 1 in {field} anchor for {rel}"));
    }
    if hh_str.len() != 2 || !hh_str.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid 2-hex hash in {field} anchor for {rel}: '{raw}'"
        ));
    }
    Ok((line_num, hh_str.to_ascii_lowercase()))
}

fn verify_anchor_line(rel: &str, lines: &[String], line_num: usize, expected_hh: &str) -> Result<(), String> {
    if line_num == 0 || line_num > lines.len() {
        return Err(format!(
            "Anchor line {line_num} out of bounds for {rel} (total lines: {})",
            lines.len()
        ));
    }
    let actual_line = &lines[line_num - 1];
    let actual_hh = line_hash2(actual_line);
    if !actual_hh.eq_ignore_ascii_case(expected_hh) {
        let preview: String = actual_line.chars().take(120).collect();
        return Err(format!(
            "Hash mismatch in {rel} at line {line_num}: expected {line_num}|{expected_hh}, actual {line_num}|{actual_hh}|{preview}"
        ));
    }
    Ok(())
}

fn parse_mode(raw: Option<&str>, rel: &str) -> Result<EditMode, String> {
    match raw.unwrap_or("replace") {
        "replace" => Ok(EditMode::Replace),
        "insert_after" => Ok(EditMode::InsertAfter),
        "insert_before" => Ok(EditMode::InsertBefore),
        other => Err(format!(
            "Invalid edit mode '{other}' in {rel} (expected replace, insert_after, insert_before)"
        )),
    }
}

fn parse_hunk(obj: &Value, rel: &str, lines: &[String]) -> Result<EditHunk, String> {
    let start_raw = obj
        .get("start")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("Missing required 'start' anchor in edit for {rel}"))?;
    let (start_line, start_hh) = parse_anchor(start_raw, "start", rel)?;
    verify_anchor_line(rel, lines, start_line, &start_hh)?;

    let end_line = if let Some(end_raw) = obj.get("end").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        let (el, end_hh) = parse_anchor(end_raw, "end", rel)?;
        verify_anchor_line(rel, lines, el, &end_hh)?;
        if el < start_line {
            return Err(format!(
                "Invalid range in {rel}: end line {el} < start line {start_line}"
            ));
        }
        el
    } else {
        start_line
    };

    let mode = parse_mode(obj.get("mode").and_then(Value::as_str), rel)?;
    let content = obj
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Ok(EditHunk {
        start_line,
        end_line,
        mode,
        content,
    })
}

fn split_replacement_lines(content: &str) -> Vec<String> {
    if content.is_empty() {
        return Vec::new();
    }
    let normalized = content.replace("\r\n", "\n");
    let trimmed = normalized.strip_suffix('\n').unwrap_or(&normalized);
    trimmed.split('\n').map(str::to_string).collect()
}

fn apply_edits_in_memory(rel: &str, bytes: &[u8], op_obj: &Value) -> Result<(Vec<u8>, usize), String> {
    if is_binary(bytes) {
        return Err(format!("Refusing to edit binary file: {rel}"));
    }

    verify_expected_hash(
        rel,
        bytes,
        op_obj.get("expectedHash").and_then(Value::as_str),
    )?;

    let eol_str = if detect_eol(bytes) == "crlf" {
        "\r\n"
    } else {
        "\n"
    };
    let had_trailing_nl = bytes.ends_with(b"\n");
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| format!("File is not valid UTF-8: {rel}"))?;

    let mut lines: Vec<String> = text
        .split('\n')
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect();
    if text.ends_with('\n') {
        lines.pop();
    }

    let mut hunks = Vec::new();
    if let Some(arr) = op_obj.get("edits").and_then(Value::as_array) {
        if arr.is_empty() {
            return Err(format!("'edits' array cannot be empty for {rel}"));
        }
        for item in arr {
            hunks.push(parse_hunk(item, rel, &lines)?);
        }
    } else {
        hunks.push(parse_hunk(op_obj, rel, &lines)?);
    }

    hunks.sort_by(|a, b| a.start_line.cmp(&b.start_line).then(a.end_line.cmp(&b.end_line)));
    for pair in hunks.windows(2) {
        if pair[0].end_line >= pair[1].start_line {
            return Err(format!(
                "Overlapping edit ranges in {rel}: {}..={} and {}..={}",
                pair[0].start_line, pair[0].end_line, pair[1].start_line, pair[1].end_line
            ));
        }
    }

    for hunk in hunks.into_iter().rev() {
        let replacement = split_replacement_lines(&hunk.content);
        match hunk.mode {
            EditMode::Replace => {
                lines.splice((hunk.start_line - 1)..hunk.end_line, replacement);
            }
            EditMode::InsertBefore => {
                lines.splice((hunk.start_line - 1)..(hunk.start_line - 1), replacement);
            }
            EditMode::InsertAfter => {
                lines.splice(hunk.end_line..hunk.end_line, replacement);
            }
        }
    }

    let line_count = lines.len();
    let mut rendered = lines.join(eol_str);
    if had_trailing_nl && !lines.is_empty() {
        rendered.push_str(eol_str);
    }

    Ok((rendered.into_bytes(), line_count))
}

fn unique_sibling_temp(target: &Path, salt: usize) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Target has no parent directory: {}", target.display()))?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let name = format!(".rpatch-tx-tmp-{pid}-{nanos}-{salt}");
    Ok(parent.join(name))
}

pub(super) fn write_atomic_sibling(target: &Path, bytes: &[u8], salt: usize) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent dir {}: {e}", parent.display()))?;
    }
    let tmp = unique_sibling_temp(target, salt)?;
    if let Err(e) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to write temp file {}: {e}", tmp.display()));
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "Failed to atomically move temp file into {}: {e}",
            target.display()
        ));
    }
    Ok(())
}

pub(super) fn rename_two_step(src: &Path, dst: &Path, salt: usize) -> Result<(), String> {
    let tmp = unique_sibling_temp(src, salt)?;
    fs::rename(src, &tmp).map_err(|e| {
        format!(
            "Failed step 1 of case-only rename ({} -> {}): {e}",
            src.display(),
            tmp.display()
        )
    })?;
    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::rename(&tmp, src);
        return Err(format!(
            "Failed step 2 of case-only rename ({} -> {}): {e}",
            tmp.display(),
            dst.display()
        ));
    }
    Ok(())
}

fn rollback_all(entries: Vec<RollbackEntry>) {
    for (idx, entry) in entries.into_iter().rev().enumerate() {
        match entry {
            RollbackEntry::RestoreFile { path, old_bytes } => {
                if write_atomic_sibling(&path, &old_bytes, 10_000 + idx).is_err() {
                    let _ = fs::write(&path, &old_bytes);
                }
            }
            RollbackEntry::RemoveCreated { path } => {
                let _ = fs::remove_file(&path);
            }
            RollbackEntry::UndoRename {
                src,
                dst,
                is_case_only,
                dst_old_bytes,
            } => {
                if is_case_only {
                    let _ = rename_two_step(&dst, &src, 20_000 + idx);
                } else {
                    let _ = fs::rename(&dst, &src);
                    if let Some(old_bytes) = dst_old_bytes {
                        let _ = write_atomic_sibling(&dst, &old_bytes, 30_000 + idx);
                    }
                }
            }
        }
    }
}

pub fn run(args: &Value) -> Result<String, String> {
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let dry_run = args.get("dryRun").and_then(Value::as_bool).unwrap_or(false);
    let strict_syntax = args
        .get("strictSyntax")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let ops = args
        .get("ops")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| "Missing or empty required argument: ops".to_string())?;

    // Phase 1: Validate all ops in memory (0 disk writes on error)
    let mut seen_targets: HashSet<String> = HashSet::new();
    let mut planned: Vec<PlannedOp> = Vec::with_capacity(ops.len());

    for (idx, op_obj) in ops.iter().enumerate() {
        let op_kind = op_obj
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("ops[{idx}]: missing 'op'"))?;
        let rel_raw = op_obj
            .get("path")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| format!("ops[{idx}]: missing 'path'"))?;

        let norm_rel = normalize_rel(rel_raw)?;
        check_protected_path(&norm_rel)?;

        match op_kind {
            "edit" => {
                let target = safe_join(&base, rel_raw)?;
                let key = target_key(&target);
                if !seen_targets.insert(key) {
                    return Err(format!("Duplicate target path in batch: {rel_raw}"));
                }
                if !target.is_file() {
                    return Err(format!("File not found for edit: {rel_raw}"));
                }
                let rel = rel_display(&base, &target);
                let old_bytes =
                    fs::read(&target).map_err(|e| format!("Failed to read {rel}: {e}"))?;
                let (new_bytes, line_count) = apply_edits_in_memory(&rel, &old_bytes, op_obj)?;
                if strict_syntax
                    && let Ok(old_str) = std::str::from_utf8(&old_bytes)
                    && let Ok(new_str) = std::str::from_utf8(&new_bytes)
                    && let Some((before_errs, _)) = ast::count_syntax_errors(&target, old_str)
                    && let Some((after_errs, samples)) = ast::count_syntax_errors(&target, new_str)
                    && after_errs > before_errs
                {
                    return Err(format!(
                        "Syntax error introduced in {rel} ({before_errs} -> {after_errs} errors at {}). Pass strictSyntax:false to override.",
                        samples.join(", ")
                    ));
                }
                let new_hash8 = blake3::hash(&new_bytes).to_hex().as_str()[..8].to_string();
                planned.push(PlannedOp::Edit {
                    target,
                    rel,
                    old_bytes,
                    new_bytes,
                    new_hash8,
                    line_count,
                });
            }
            "create" => {
                let target = safe_join_preserve_leaf(&base, rel_raw)?;
                let key = target_key(&target);
                if !seen_targets.insert(key) {
                    return Err(format!("Duplicate target path in batch: {rel_raw}"));
                }
                let overwrite = op_obj
                    .get("overwrite")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let content = op_obj
                    .get("content")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("ops[{idx}]: missing 'content' for create"))?;
                if target.is_dir() {
                    return Err(format!("Target is a directory: {rel_raw}"));
                }
                let old_bytes = if target.exists() {
                    if !overwrite {
                        return Err(format!(
                            "File already exists (set overwrite: true to replace): {rel_raw}"
                        ));
                    }
                    Some(
                        fs::read(&target)
                            .map_err(|e| format!("Failed to snapshot existing {rel_raw}: {e}"))?,
                    )
                } else {
                    None
                };
                let rel = rel_display(&base, &target);
                if strict_syntax
                    && let Some((after_errs, samples)) = ast::count_syntax_errors(&target, content)
                    && after_errs > 0
                {
                    return Err(format!(
                        "Syntax error introduced in {rel} ({after_errs} errors at {}). Pass strictSyntax:false to override.",
                        samples.join(", ")
                    ));
                }
                let new_bytes = content.as_bytes().to_vec();
                let new_hash8 = blake3::hash(&new_bytes).to_hex().as_str()[..8].to_string();
                planned.push(PlannedOp::Create {
                    target,
                    rel,
                    old_bytes,
                    new_bytes,
                    new_hash8,
                });
            }
            "delete" => {
                let target = safe_join(&base, rel_raw)?;
                let key = target_key(&target);
                if !seen_targets.insert(key) {
                    return Err(format!("Duplicate target path in batch: {rel_raw}"));
                }
                if !target.is_file() {
                    return Err(format!("File not found for delete: {rel_raw}"));
                }
                let rel = rel_display(&base, &target);
                let old_bytes =
                    fs::read(&target).map_err(|e| format!("Failed to read {rel}: {e}"))?;
                verify_expected_hash(
                    &rel,
                    &old_bytes,
                    op_obj.get("expectedHash").and_then(Value::as_str),
                )?;
                planned.push(PlannedOp::Delete {
                    target,
                    rel,
                    old_bytes,
                });
            }
            "rename" => {
                let to_raw = op_obj
                    .get("to")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| format!("ops[{idx}]: missing 'to' for rename"))?;
                let norm_to = normalize_rel(to_raw)?;
                check_protected_path(&norm_to)?;

                let src = safe_join(&base, rel_raw)?;
                if !src.is_file() {
                    return Err(format!("Source file not found for rename: {rel_raw}"));
                }
                let dst = safe_join_preserve_leaf(&base, to_raw)?;
                let overwrite = op_obj
                    .get("overwrite")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let src_key = target_key(&src);
                let dst_key = target_key(&dst);
                let is_case_only = cfg!(windows)
                    && src_key == dst_key
                    && src.to_string_lossy() != dst.to_string_lossy();

                if !seen_targets.insert(src_key.clone()) {
                    return Err(format!("Duplicate target path in batch: {rel_raw}"));
                }
                if !is_case_only {
                    if src == dst {
                        return Err(format!("Rename source and destination are identical: {rel_raw}"));
                    }
                    if !seen_targets.insert(dst_key) {
                        return Err(format!("Duplicate target path in batch: {to_raw}"));
                    }
                }

                let dst_old_bytes = if !is_case_only && dst.exists() {
                    if dst.is_dir() {
                        return Err(format!("Rename destination is a directory: {to_raw}"));
                    }
                    if !overwrite {
                        return Err(format!(
                            "Rename destination already exists (set overwrite: true): {to_raw}"
                        ));
                    }
                    Some(
                        fs::read(&dst)
                            .map_err(|e| format!("Failed to snapshot destination {to_raw}: {e}"))?,
                    )
                } else {
                    None
                };

                let rel_src = rel_display(&base, &src);
                let rel_dst = rel_display(&base, &dst);
                planned.push(PlannedOp::Rename {
                    src,
                    dst,
                    rel_src,
                    rel_dst,
                    is_case_only,
                    dst_old_bytes,
                });
            }
            other => {
                return Err(format!(
                    "ops[{idx}]: unsupported op '{other}' (expected edit, create, delete, rename)"
                ));
            }
        }
    }

    // Phase 2: Execute writes with automatic rollback on any failure
    let mut summary_lines = vec![format!("ok dryRun:{dry_run} ops:{}", planned.len())];
    if !dry_run {
        let mut applied: Vec<RollbackEntry> = Vec::with_capacity(planned.len());
        for (idx, op) in planned.iter().enumerate() {
            let res: Result<(), String> = match op {
                PlannedOp::Edit {
                    target,
                    old_bytes,
                    new_bytes,
                    ..
                } => {
                    let r = write_atomic_sibling(target, new_bytes, idx);
                    if r.is_ok() {
                        applied.push(RollbackEntry::RestoreFile {
                            path: target.clone(),
                            old_bytes: old_bytes.clone(),
                        });
                    }
                    r
                }
                PlannedOp::Create {
                    target,
                    old_bytes,
                    new_bytes,
                    ..
                } => {
                    let r = write_atomic_sibling(target, new_bytes, idx);
                    if r.is_ok() {
                        match old_bytes {
                            Some(old) => applied.push(RollbackEntry::RestoreFile {
                                path: target.clone(),
                                old_bytes: old.clone(),
                            }),
                            None => applied.push(RollbackEntry::RemoveCreated {
                                path: target.clone(),
                            }),
                        }
                    }
                    r
                }
                PlannedOp::Delete {
                    target, old_bytes, ..
                } => {
                    let r = fs::remove_file(target)
                        .map_err(|e| format!("Failed to delete {}: {e}", target.display()));
                    if r.is_ok() {
                        applied.push(RollbackEntry::RestoreFile {
                            path: target.clone(),
                            old_bytes: old_bytes.clone(),
                        });
                    }
                    r
                }
                PlannedOp::Rename {
                    src,
                    dst,
                    is_case_only,
                    dst_old_bytes,
                    ..
                } => {
                    if let Some(parent) = dst.parent()
                        && let Err(e) = fs::create_dir_all(parent)
                    {
                        rollback_all(applied);
                        return Err(format!(
                            "Failed to create parent dir for rename {}: {e}",
                            parent.display()
                        ));
                    }
                    let r = if *is_case_only {
                        rename_two_step(src, dst, idx)
                    } else {
                        fs::rename(src, dst).map_err(|e| {
                            format!(
                                "Failed to rename {} -> {}: {e}",
                                src.display(),
                                dst.display()
                            )
                        })
                    };
                    if r.is_ok() {
                        applied.push(RollbackEntry::UndoRename {
                            src: src.clone(),
                            dst: dst.clone(),
                            is_case_only: *is_case_only,
                            dst_old_bytes: dst_old_bytes.clone(),
                        });
                    }
                    r
                }
            };

            if let Err(err) = res {
                rollback_all(applied);
                return Err(format!("Transaction rolled back after write error: {err}"));
            }
        }

        let mut records = Vec::with_capacity(planned.len());
        let mut blobs = Vec::new();
        for op in &planned {
            match op {
                PlannedOp::Edit {
                    rel,
                    old_bytes,
                    new_bytes,
                    ..
                } => {
                    let bh = blake3::hash(old_bytes).to_hex().to_string();
                    let ah = blake3::hash(new_bytes).to_hex().to_string();
                    blobs.push((bh.clone(), old_bytes.clone()));
                    records.push(TxOpRecord {
                        op: "edit".into(),
                        path: rel.clone(),
                        to: None,
                        before_hash: Some(bh),
                        after_hash: Some(ah),
                        existed_before: true,
                        dst_existed_before: false,
                        dst_before_hash: None,
                        is_case_only: false,
                    });
                }
                PlannedOp::Create {
                    rel,
                    old_bytes,
                    new_bytes,
                    ..
                } => {
                    let bh = old_bytes.as_ref().map(|b| {
                        let h = blake3::hash(b).to_hex().to_string();
                        blobs.push((h.clone(), b.clone()));
                        h
                    });
                    let ah = blake3::hash(new_bytes).to_hex().to_string();
                    records.push(TxOpRecord {
                        op: "create".into(),
                        path: rel.clone(),
                        to: None,
                        before_hash: bh,
                        after_hash: Some(ah),
                        existed_before: old_bytes.is_some(),
                        dst_existed_before: false,
                        dst_before_hash: None,
                        is_case_only: false,
                    });
                }
                PlannedOp::Delete { rel, old_bytes, .. } => {
                    let bh = blake3::hash(old_bytes).to_hex().to_string();
                    blobs.push((bh.clone(), old_bytes.clone()));
                    records.push(TxOpRecord {
                        op: "delete".into(),
                        path: rel.clone(),
                        to: None,
                        before_hash: Some(bh),
                        after_hash: None,
                        existed_before: true,
                        dst_existed_before: false,
                        dst_before_hash: None,
                        is_case_only: false,
                    });
                }
                PlannedOp::Rename {
                    rel_src,
                    rel_dst,
                    is_case_only,
                    dst_old_bytes,
                    ..
                } => {
                    let dbh = dst_old_bytes.as_ref().map(|b| {
                        let h = blake3::hash(b).to_hex().to_string();
                        blobs.push((h.clone(), b.clone()));
                        h
                    });
                    records.push(TxOpRecord {
                        op: "rename".into(),
                        path: rel_src.clone(),
                        to: Some(rel_dst.clone()),
                        before_hash: None,
                        after_hash: None,
                        existed_before: true,
                        dst_existed_before: dst_old_bytes.is_some(),
                        dst_before_hash: dbh,
                        is_case_only: *is_case_only,
                    });
                }
            }
        }
        match receipts::record_tx(&base, records, blobs) {
            Ok(tx_id) => {
                summary_lines[0] = format!("ok dryRun:false ops:{} txId:{tx_id}", planned.len());
            }
            Err(e) => {
                summary_lines[0] = format!("ok dryRun:false ops:{} receiptErr:{e}", planned.len());
            }
        }
    }

    let mut out_bytes = summary_lines[0].len() + 1;
    let mut truncated = false;
    for op in &planned {
        let line = match op {
            PlannedOp::Edit {
                rel,
                new_hash8,
                line_count,
                ..
            } => format!("edit {rel} blake3:{new_hash8} lines:{line_count}"),
            PlannedOp::Create {
                rel,
                new_hash8,
                new_bytes,
                ..
            } => format!("create {rel} blake3:{new_hash8} bytes:{}", new_bytes.len()),
            PlannedOp::Delete { rel, .. } => format!("delete {rel}"),
            PlannedOp::Rename {
                rel_src, rel_dst, ..
            } => format!("rename {rel_src} -> {rel_dst}"),
        };
        if out_bytes + line.len() + 1 > MAX_OUT {
            truncated = true;
            break;
        }
        out_bytes += line.len() + 1;
        summary_lines.push(line);
    }

    if truncated {
        summary_lines.push("-- truncated".into());
    }

    Ok(summary_lines.join("\n"))
}
