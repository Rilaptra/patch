use std::fs;

use serde_json::Value;

use super::{MAX_OUT, detect_eol, is_binary, line_hash2, rel_display, resolve_base, safe_join};

pub fn run(args: &Value) -> Result<String, String> {
    let rel_arg = args
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Missing required argument: path".to_string())?;
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let target = safe_join(&base, rel_arg)?;
    if !target.is_file() {
        return Err(format!("File not found: {rel_arg}"));
    }

    let bytes = fs::read(&target).map_err(|e| format!("Failed to read file: {e}"))?;
    if is_binary(&bytes) {
        return Err(format!("Refusing to read binary file: {rel_arg}"));
    }

    let file_hash_hex = blake3::hash(&bytes).to_hex();
    let file_hash8 = &file_hash_hex.as_str()[..8];
    let eol = detect_eol(&bytes);
    let text = String::from_utf8_lossy(&bytes);

    let mut raw_lines: Vec<&str> = text.split('\n').collect();
    if text.ends_with('\n') {
        raw_lines.pop();
    }
    let total = raw_lines.len();

    let start_line = args
        .get("startLine")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let max_lines = args
        .get("maxLines")
        .and_then(Value::as_u64)
        .unwrap_or(200)
        .clamp(1, 400) as usize;
    let end_line_arg = args.get("endLine").and_then(Value::as_u64).map(|v| v as usize);

    if total > 0 && start_line > total {
        return Err(format!("startLine {start_line} > total lines {total}"));
    }
    if total == 0 && start_line > 1 {
        return Err(format!("startLine {start_line} > total lines 0"));
    }

    let rel = rel_display(&base, &target);
    let header = format!("{rel} blake3:{file_hash8} lines:{total} eol:{eol}");
    let mut out = vec![header];
    let mut out_bytes = out[0].len() + 1;

    let mut line_idx = start_line - 1;
    let limit_end = end_line_arg
        .map(|e| e.min(total))
        .unwrap_or(total)
        .min((start_line - 1).saturating_add(max_lines));

    let mut stopped_early = false;
    while line_idx < limit_end {
        let line = raw_lines[line_idx].trim_end_matches('\r');
        let hh = line_hash2(line);
        let formatted = format!("{}|{hh}|{line}", line_idx + 1);
        if out_bytes + formatted.len() + 1 > MAX_OUT && out.len() > 1 {
            stopped_early = true;
            break;
        }
        out_bytes += formatted.len() + 1;
        out.push(formatted);
        line_idx += 1;
    }

    if line_idx < total && (stopped_early || line_idx >= (start_line - 1).saturating_add(max_lines)) {
        out.push(format!("-- truncated; continue with startLine={}", line_idx + 1));
    }

    Ok(out.join("\n"))
}
