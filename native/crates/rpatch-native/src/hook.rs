use std::io::{self, Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Value, json};

fn is_ps_banner_line(trimmed: &str) -> bool {
    trimmed == "Windows PowerShell"
        || trimmed.starts_with("Copyright (C) Microsoft Corporation")
        || trimmed.starts_with("Try the new ")
        || trimmed.starts_with("Install the latest ")
        || (trimmed.starts_with("Loading personal and system profiles took ")
            && trimmed.ends_with("ms."))
}

fn is_eq_rule(trimmed: &str) -> bool {
    trimmed.len() >= 10 && trimmed.bytes().all(|b| b == b'=')
}

fn strip_custom_profile_box(text: &str) -> Option<usize> {
    let mut offset = 0usize;
    let mut in_box = false;
    let mut saw_marker = false;
    let mut rule_count = 0usize;

    for seg in text.split_inclusive('\n') {
        let trimmed = seg.trim();
        if !in_box {
            if trimmed.is_empty() {
                offset += seg.len();
                continue;
            }
            if is_eq_rule(trimmed) {
                in_box = true;
                rule_count = 1;
                offset += seg.len();
                continue;
            }
            return None;
        }
        offset += seg.len();
        if trimmed.contains("PowerShell 5.1") || trimmed.contains("User    :") {
            saw_marker = true;
        }
        if is_eq_rule(trimmed) {
            rule_count += 1;
            if rule_count >= 3 {
                break;
            }
        }
    }

    if saw_marker && rule_count >= 2 {
        Some(offset)
    } else {
        None
    }
}

fn strip_ps_banner(text: &str) -> Option<String> {
    let mut offset = strip_custom_profile_box(text).unwrap_or(0);
    let mut matched_any = offset > 0;

    for seg in text[offset..].split_inclusive('\n') {
        let trimmed = seg.trim();
        if is_ps_banner_line(trimmed) {
            matched_any = true;
            offset += seg.len();
        } else if matched_any && trimmed.is_empty() {
            offset += seg.len();
        } else {
            break;
        }
    }

    if !matched_any || offset == 0 {
        return None;
    }

    Some(text[offset..].to_string())
}

fn extract_text(val: &Value) -> Option<&str> {
    for key in ["toolResult", "tool_result", "result", "output"] {
        if let Some(field) = val.get(key) {
            if let Some(s) = field.as_str() {
                return Some(s);
            }
            if let Some(s) = field.get("text").and_then(Value::as_str) {
                return Some(s);
            }
        }
    }
    None
}

fn run_pre_tool_use(val: &Value) -> Option<Value> {
    let tool_call = val.get("toolCall")?;
    let name = tool_call.get("name").and_then(Value::as_str)?;
    if name != "run_command" {
        return None;
    }
    let cmd = tool_call
        .get("args")
        .and_then(|a| a.get("CommandLine").or_else(|| a.get("command")))
        .and_then(Value::as_str)?;
    let reason = crate::tools::exec::check_dangerous_command(cmd)?;
    Some(json!({
        "decision": "deny",
        "reason": format!("Blocked by rpatch-native safety hook: {reason}")
    }))
}

fn run_inner() -> Option<Value> {
    let sub = std::env::args().nth(2).unwrap_or_default();
    let mut buf = Vec::new();
    io::stdin().read_to_end(&mut buf).ok()?;
    let raw = String::from_utf8_lossy(&buf);
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return None;
    }

    let val: Value = serde_json::from_str(trimmed).ok()?;
    let event = val.get("hookEventName").and_then(Value::as_str).unwrap_or("");
    if sub.eq_ignore_ascii_case("pre-tool-use") || event == "PreToolUse" {
        return run_pre_tool_use(&val);
    }

    let text = extract_text(&val)?;
    let cleaned = strip_ps_banner(text)?;
    Some(json!({ "overwriteResult": cleaned }))
}

pub fn run() {
    let out = match catch_unwind(AssertUnwindSafe(run_inner)) {
        Ok(Some(v)) => v,
        _ => json!({}),
    };

    let stdout = io::stdout();
    let mut handle = stdout.lock();
    let _ = serde_json::to_writer(&mut handle, &out);
    let _ = handle.write_all(b"\n");
    let _ = handle.flush();
}
