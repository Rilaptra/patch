use std::collections::BTreeSet;
use std::io;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use serde_json::Value;

use super::{MAX_OUT, rel_display, resolve_base};

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.char_indices();
    match chars.nth(max_chars) {
        Some((idx, _)) => format!("{}...", &s[..idx]),
        None => s.to_string(),
    }
}

pub fn run(args: &Value) -> Result<String, String> {
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let pattern = args
        .get("pattern")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.is_empty());
    let fixed = args
        .get("fixedStrings")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let case_insensitive = args
        .get("caseInsensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let files_only = args
        .get("filesOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_results = args
        .get("maxResults")
        .and_then(Value::as_u64)
        .unwrap_or(50)
        .clamp(1, 500) as usize;

    let mut walker = WalkBuilder::new(&base);
    walker.require_git(false);
    if let Some(arr) = args.get("glob").and_then(Value::as_array) {
        let mut ov = OverrideBuilder::new(&base);
        for item in arr {
            if let Some(g) = item.as_str() {
                ov.add(g).map_err(|e| format!("Invalid glob '{g}': {e}"))?;
            }
        }
        let overrides = ov.build().map_err(|e| format!("Invalid globs: {e}"))?;
        walker.overrides(overrides);
    }

    let mut lines = Vec::new();
    let mut matched_files = BTreeSet::new();
    let mut total_matches: usize = 0;
    let mut out_bytes: usize = 0;
    let mut truncated = false;

    if let Some(pat) = pattern {
        let matcher = RegexMatcherBuilder::new()
            .case_insensitive(case_insensitive)
            .fixed_strings(fixed)
            .build(&pat)
            .map_err(|e| format!("Invalid pattern: {e}"))?;

        let mut searcher = SearcherBuilder::new()
            .line_number(true)
            .binary_detection(BinaryDetection::quit(b'\x00'))
            .build();

        'walk: for entry in walker.build() {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            let path = entry.path();
            let rel = rel_display(&base, path);
            let mut file_hit = false;

            let sink = UTF8(|lnum, line| {
                if total_matches >= max_results || out_bytes >= MAX_OUT {
                    truncated = true;
                    return Ok(false);
                }
                if files_only {
                    if !file_hit {
                        file_hit = true;
                        let entry_len = rel.len() + 1;
                        if out_bytes + entry_len > MAX_OUT && !lines.is_empty() {
                            truncated = true;
                            return Ok(false);
                        }
                        out_bytes += entry_len;
                        lines.push(rel.clone());
                        matched_files.insert(rel.clone());
                        total_matches += 1;
                    }
                    return Ok(false);
                }
                let clean = line.trim_end_matches(['\r', '\n']);
                let preview = truncate_chars(clean, 200);
                let formatted = format!("{rel}:{lnum}:{preview}");
                if out_bytes + formatted.len() + 1 > MAX_OUT && !lines.is_empty() {
                    truncated = true;
                    return Ok(false);
                }
                out_bytes += formatted.len() + 1;
                lines.push(formatted);
                matched_files.insert(rel.clone());
                total_matches += 1;
                if total_matches >= max_results {
                    truncated = true;
                    return Ok(false);
                }
                Ok(true)
            });

            let _: Result<(), io::Error> = searcher.search_path(&matcher, path, sink);
            if truncated {
                break 'walk;
            }
        }
    } else {
        for entry in walker.build() {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            let rel = rel_display(&base, entry.path());
            if total_matches >= max_results || (out_bytes + rel.len() + 1 > MAX_OUT && !lines.is_empty()) {
                truncated = true;
                break;
            }
            out_bytes += rel.len() + 1;
            lines.push(rel.clone());
            matched_files.insert(rel);
            total_matches += 1;
        }
    }

    let suffix = if truncated { " (truncated)" } else { "" };
    lines.push(format!(
        "-- {total_matches} match(es) in {} file(s){suffix}",
        matched_files.len()
    ));
    Ok(lines.join("\n"))
}
