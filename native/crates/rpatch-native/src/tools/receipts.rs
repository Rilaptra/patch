use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use redb::{Database, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::tx::{rename_two_step, write_atomic_sibling};
use super::{MAX_OUT, resolve_base, safe_join, safe_join_preserve_leaf};

const RECEIPTS: TableDefinition<&str, &[u8]> = TableDefinition::new("receipts");
const BLOBS: TableDefinition<&str, &[u8]> = TableDefinition::new("blobs");
const MAX_RECEIPTS: usize = 100;

#[derive(Serialize, Deserialize, Clone)]
pub struct TxOpRecord {
    pub op: String,
    pub path: String,
    pub to: Option<String>,
    pub before_hash: Option<String>,
    pub after_hash: Option<String>,
    pub existed_before: bool,
    pub dst_existed_before: bool,
    pub dst_before_hash: Option<String>,
    pub is_case_only: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TxReceipt {
    pub tx_id: String,
    pub timestamp_ms: u64,
    pub cwd: String,
    pub ops: Vec<TxOpRecord>,
}

fn db_path() -> Result<PathBuf, String> {
    let path = if let Some(custom) = std::env::var_os("RPATCH_RECEIPTS_DB")
        && !custom.is_empty()
    {
        PathBuf::from(custom)
    } else if let Some(local) = std::env::var_os("LOCALAPPDATA")
        && !local.is_empty()
    {
        PathBuf::from(local).join("rpatch-native").join("receipts.redb")
    } else {
        std::env::temp_dir().join("rpatch-native-receipts.redb")
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create receipts dir {}: {e}", parent.display()))?;
    }
    Ok(path)
}

fn open_db() -> Result<Database, String> {
    let path = db_path()?;
    Database::create(&path)
        .map_err(|e| format!("Failed to open receipts db {}: {e}", path.display()))
}

fn hash8(h: Option<&str>) -> &str {
    match h {
        Some(s) if s.len() >= 8 => &s[..8],
        Some(s) => s,
        None => "none",
    }
}

pub fn record_tx(
    cwd: &Path,
    records: Vec<TxOpRecord>,
    blobs: Vec<(String, Vec<u8>)>,
) -> Result<String, String> {
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let cwd_str = cwd.to_string_lossy().to_string();
    let recs_json =
        serde_json::to_vec(&records).map_err(|e| format!("Failed to serialize records: {e}"))?;

    let mut hasher = blake3::Hasher::new();
    hasher.update(cwd_str.as_bytes());
    hasher.update(&recs_json);
    hasher.update(&ts_ms.to_le_bytes());
    let id_hex = hasher.finalize().to_hex();
    let tx_id = format!("{ts_ms:013}-{}", &id_hex.as_str()[..8]);

    let receipt = TxReceipt {
        tx_id: tx_id.clone(),
        timestamp_ms: ts_ms,
        cwd: cwd_str,
        ops: records,
    };
    let receipt_bytes =
        serde_json::to_vec(&receipt).map_err(|e| format!("Failed to serialize receipt: {e}"))?;

    let db = open_db()?;
    let write_tx = db
        .begin_write()
        .map_err(|e| format!("Failed to begin receipts write tx: {e}"))?;
    {
        let mut blobs_tbl = write_tx
            .open_table(BLOBS)
            .map_err(|e| format!("Failed to open blobs table: {e}"))?;
        for (h, data) in blobs {
            if blobs_tbl.get(h.as_str()).ok().flatten().is_none() {
                blobs_tbl
                    .insert(h.as_str(), data.as_slice())
                    .map_err(|e| format!("Failed to insert blob: {e}"))?;
            }
        }

        let mut rec_tbl = write_tx
            .open_table(RECEIPTS)
            .map_err(|e| format!("Failed to open receipts table: {e}"))?;
        rec_tbl
            .insert(tx_id.as_str(), receipt_bytes.as_slice())
            .map_err(|e| format!("Failed to insert receipt: {e}"))?;

        let keys: Vec<String> = rec_tbl
            .iter()
            .map_err(|e| format!("Failed to iterate receipts: {e}"))?
            .filter_map(|item| item.ok().map(|(k, _)| k.value().to_string()))
            .collect();
        if keys.len() > MAX_RECEIPTS {
            let remove_count = keys.len() - MAX_RECEIPTS;
            for old_key in keys.into_iter().take(remove_count) {
                let _ = rec_tbl.remove(old_key.as_str());
            }
        }
    }
    write_tx
        .commit()
        .map_err(|e| format!("Failed to commit receipt: {e}"))?;
    Ok(tx_id)
}

fn cwd_matches(receipt_cwd: &str, filter_cwd: Option<&Path>) -> bool {
    let Some(fc) = filter_cwd else {
        return true;
    };
    if cfg!(windows) {
        receipt_cwd.eq_ignore_ascii_case(&fc.to_string_lossy())
    } else {
        receipt_cwd == fc.to_string_lossy()
    }
}

pub fn run_receipts(args: &Value) -> Result<String, String> {
    let filter_cwd = match args.get("cwd").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        Some(raw) => Some(resolve_base(Some(raw))?),
        None => None,
    };
    let tx_id_arg = args
        .get("txId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(10)
        .clamp(1, 50) as usize;

    let path = db_path()?;
    if !path.exists() {
        return Ok("No transaction receipts found".into());
    }
    let db = open_db()?;
    let read_tx = db
        .begin_read()
        .map_err(|e| format!("Failed to begin read tx: {e}"))?;
    let Ok(table) = read_tx.open_table(RECEIPTS) else {
        return Ok("No transaction receipts found".into());
    };

    if let Some(target_id) = tx_id_arg {
        let Some(guard) = table
            .get(target_id)
            .map_err(|e| format!("Failed to lookup receipt: {e}"))?
        else {
            return Err(format!("Receipt not found: {target_id}"));
        };
        let receipt: TxReceipt = serde_json::from_slice(guard.value())
            .map_err(|e| format!("Corrupt receipt {target_id}: {e}"))?;
        let mut out = vec![format!(
            "tx:{} ts:{} cwd:{} ops:{}",
            receipt.tx_id,
            receipt.timestamp_ms,
            receipt.cwd,
            receipt.ops.len()
        )];
        for op in &receipt.ops {
            let arrow = match &op.to {
                Some(to) => format!(" -> {to}"),
                None => String::new(),
            };
            out.push(format!(
                "- {} {}{} before:{} after:{}",
                op.op,
                op.path,
                arrow,
                hash8(op.before_hash.as_deref()),
                hash8(op.after_hash.as_deref())
            ));
        }
        return Ok(out.join("\n"));
    }

    let mut rows: Vec<TxReceipt> = Vec::new();
    for item in table
        .iter()
        .map_err(|e| format!("Failed to iterate receipts: {e}"))?
    {
        let Ok((_, val_guard)) = item else {
            continue;
        };
        if let Ok(rec) = serde_json::from_slice::<TxReceipt>(val_guard.value())
            && cwd_matches(&rec.cwd, filter_cwd.as_deref())
        {
            rows.push(rec);
        }
    }

    if rows.is_empty() {
        return Ok("No transaction receipts found".into());
    }
    rows.reverse();

    let mut out = Vec::new();
    let mut out_bytes = 0usize;
    for rec in rows.into_iter().take(limit) {
        let files: Vec<&str> = rec.ops.iter().map(|o| o.path.as_str()).collect();
        let line = format!(
            "tx:{} ts:{} ops:{} files:{}",
            rec.tx_id,
            rec.timestamp_ms,
            rec.ops.len(),
            files.join(",")
        );
        if out_bytes + line.len() + 1 > MAX_OUT {
            out.push("-- truncated".into());
            break;
        }
        out_bytes += line.len() + 1;
        out.push(line);
    }
    Ok(out.join("\n"))
}

pub fn run_undo(args: &Value) -> Result<String, String> {
    let tx_id_arg = args
        .get("txId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing required argument: txId".to_string())?;
    let filter_cwd = match args.get("cwd").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        Some(raw) => Some(resolve_base(Some(raw))?),
        None => None,
    };
    let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);

    let db = open_db()?;
    let read_tx = db
        .begin_read()
        .map_err(|e| format!("Failed to begin read tx: {e}"))?;
    let rec_tbl = read_tx
        .open_table(RECEIPTS)
        .map_err(|_| "No transaction receipts found".to_string())?;
    let blobs_tbl = read_tx
        .open_table(BLOBS)
        .map_err(|_| "Receipt blobs table missing".to_string())?;

    let receipt: TxReceipt = if tx_id_arg == "latest" {
        let mut found: Option<TxReceipt> = None;
        for item in rec_tbl
            .iter()
            .map_err(|e| format!("Failed to iterate receipts: {e}"))?
        {
            let Ok((_, val_guard)) = item else {
                continue;
            };
            if let Ok(rec) = serde_json::from_slice::<TxReceipt>(val_guard.value())
                && cwd_matches(&rec.cwd, filter_cwd.as_deref())
            {
                found = Some(rec);
            }
        }
        found.ok_or_else(|| "No matching receipt found for latest".to_string())?
    } else {
        let guard = rec_tbl
            .get(tx_id_arg)
            .map_err(|e| format!("Failed to lookup receipt: {e}"))?
            .ok_or_else(|| format!("Receipt not found: {tx_id_arg}"))?;
        serde_json::from_slice(guard.value())
            .map_err(|e| format!("Corrupt receipt {tx_id_arg}: {e}"))?
    };

    if let Some(ref fc) = filter_cwd
        && !cwd_matches(&receipt.cwd, Some(fc))
    {
        return Err(format!(
            "Receipt {} belongs to different cwd: {}",
            receipt.tx_id, receipt.cwd
        ));
    }

    let base = PathBuf::from(&receipt.cwd);
    if !base.exists() {
        return Err(format!("Receipt cwd no longer exists: {}", base.display()));
    }

    // Load required blobs into memory
    type BlobPair = (Option<Vec<u8>>, Option<Vec<u8>>);
    let mut loaded_blobs: Vec<BlobPair> = Vec::with_capacity(receipt.ops.len());
    for op in &receipt.ops {
        let before = match &op.before_hash {
            Some(h) => {
                let g = blobs_tbl
                    .get(h.as_str())
                    .map_err(|e| format!("Failed to read blob {h}: {e}"))?
                    .ok_or_else(|| format!("Missing backup blob {h} for {}", op.path))?;
                Some(g.value().to_vec())
            }
            None => None,
        };
        let dst_before = match &op.dst_before_hash {
            Some(h) => {
                let g = blobs_tbl
                    .get(h.as_str())
                    .map_err(|e| format!("Failed to read dst blob {h}: {e}"))?
                    .ok_or_else(|| format!("Missing backup blob {h} for dst"))?;
                Some(g.value().to_vec())
            }
            None => None,
        };
        loaded_blobs.push((before, dst_before));
    }
    drop(blobs_tbl);
    drop(rec_tbl);
    drop(read_tx);

    // Phase 1: Conflict checks (unless force: true)
    if !force {
        for op in &receipt.ops {
            match op.op.as_str() {
                "edit" | "create" => {
                    let target = safe_join(&base, &op.path)?;
                    if !target.is_file() {
                        return Err(format!(
                            "Conflict: {} missing since tx {}. Pass force:true to overwrite.",
                            op.path, receipt.tx_id
                        ));
                    }
                    if let Some(ref expected) = op.after_hash {
                        let cur = fs::read(&target)
                            .map_err(|e| format!("Failed to read {}: {e}", op.path))?;
                        let cur_hash = blake3::hash(&cur).to_hex();
                        if cur_hash.as_str() != expected.as_str() {
                            return Err(format!(
                                "Conflict: {} was modified since tx {}. Pass force:true to overwrite.",
                                op.path, receipt.tx_id
                            ));
                        }
                    }
                }
                "delete" => {
                    let target = safe_join_preserve_leaf(&base, &op.path)?;
                    if target.exists() {
                        return Err(format!(
                            "Conflict: {} exists again since tx {}. Pass force:true to overwrite.",
                            op.path, receipt.tx_id
                        ));
                    }
                }
                "rename" => {
                    let to = op.to.as_deref().unwrap_or("");
                    let dst = safe_join(&base, to)?;
                    if !dst.is_file() {
                        return Err(format!(
                            "Conflict: renamed destination {to} missing since tx {}. Pass force:true to overwrite.",
                            receipt.tx_id
                        ));
                    }
                    if !op.is_case_only {
                        let src = safe_join_preserve_leaf(&base, &op.path)?;
                        if src.exists() {
                            return Err(format!(
                                "Conflict: {} already exists. Pass force:true to overwrite.",
                                op.path
                            ));
                        }
                    }
                }
                _ => {}
            }
        }
    }

    // Phase 2: Revert ops in reverse order
    let mut summary = vec![format!(
        "ok undone:{} ops:{}",
        receipt.tx_id,
        receipt.ops.len()
    )];
    for (idx, (op, (before_opt, dst_before_opt))) in receipt
        .ops
        .iter()
        .zip(loaded_blobs)
        .enumerate()
        .rev()
    {
        match op.op.as_str() {
            "edit" | "delete" => {
                let target = safe_join_preserve_leaf(&base, &op.path)?;
                let data = before_opt
                    .ok_or_else(|| format!("Missing before snapshot for {}", op.path))?;
                write_atomic_sibling(&target, &data, 50_000 + idx)?;
                summary.push(format!("restored {}", op.path));
            }
            "create" => {
                let target = safe_join_preserve_leaf(&base, &op.path)?;
                if op.existed_before {
                    let data = before_opt
                        .ok_or_else(|| format!("Missing before snapshot for {}", op.path))?;
                    write_atomic_sibling(&target, &data, 50_000 + idx)?;
                    summary.push(format!("restored {}", op.path));
                } else if target.exists() {
                    fs::remove_file(&target)
                        .map_err(|e| format!("Failed to remove {}: {e}", op.path))?;
                    summary.push(format!("removed {}", op.path));
                }
            }
            "rename" => {
                let to = op
                    .to
                    .as_deref()
                    .ok_or_else(|| format!("Missing 'to' in rename receipt for {}", op.path))?;
                let src = safe_join_preserve_leaf(&base, &op.path)?;
                let dst = safe_join_preserve_leaf(&base, to)?;
                if op.is_case_only {
                    rename_two_step(&dst, &src, 60_000 + idx)?;
                } else if dst.exists() {
                    fs::rename(&dst, &src)
                        .map_err(|e| format!("Failed to undo rename {to} -> {}: {e}", op.path))?;
                    if op.dst_existed_before
                        && let Some(data) = dst_before_opt
                    {
                        write_atomic_sibling(&dst, &data, 70_000 + idx)?;
                    }
                }
                summary.push(format!("unrenamed {to} -> {}", op.path));
            }
            other => {
                return Err(format!("Unsupported receipt op: {other}"));
            }
        }
    }

    Ok(summary.join("\n"))
}
