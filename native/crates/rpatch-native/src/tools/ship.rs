use std::fs;
use std::path::Path;

use serde_json::Value;

use super::exec::{bound_output, run_command_bounded};
use super::resolve_base;

fn is_ignored_diff_path(rel: &str) -> bool {
    let norm = rel.replace('\\', "/");
    let lower = norm.to_ascii_lowercase();
    lower.starts_with('.')
        || lower.starts_with(".rship/")
        || lower.contains("/.rship/")
        || lower.starts_with("generated/")
        || lower.ends_with(".tmp")
        || lower.ends_with(".tar.gz")
}

fn is_sensitive_dirty(rel: &str) -> bool {
    let norm = rel.replace('\\', "/");
    let lower = norm.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    (base == ".env"
        || (base.starts_with(".env.")
            && base != ".env.example"
            && base != ".env.sample"
            && base != ".env.template"))
        || base.ends_with(".key")
        || base.ends_with(".pem")
}

fn read_current_version(base: &Path) -> Option<String> {
    let pkg = base.join("package.json");
    if pkg.exists()
        && let Ok(raw) = fs::read_to_string(&pkg)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
        && let Some(ver) = val.get("version").and_then(Value::as_str)
    {
        return Some(ver.to_string());
    }
    let cargo = base.join("Cargo.toml");
    if cargo.exists()
        && let Ok(raw) = fs::read_to_string(&cargo)
    {
        for line in raw.lines() {
            let t = line.trim();
            if let Some(rest) = t.strip_prefix("version") {
                let rest = rest.trim_start();
                if let Some(after_eq) = rest.strip_prefix('=') {
                    let v = after_eq.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }
    None
}

fn compute_bump(subjects: &[String]) -> &'static str {
    if subjects.is_empty() {
        return "none";
    }
    for s in subjects {
        let lower = s.to_ascii_lowercase();
        if lower.contains("breaking change")
            || s.split_once(':').is_some_and(|(prefix, _)| prefix.ends_with('!'))
        {
            return "major";
        }
    }
    for s in subjects {
        let lower = s.to_ascii_lowercase();
        if lower.starts_with("feat:") || lower.starts_with("feat(") {
            return "minor";
        }
    }
    "patch"
}

fn bump_semver(current: &str, bump: &str) -> String {
    let clean = current.strip_prefix('v').unwrap_or(current);
    let mut parts = clean.split('.');
    let Some(maj) = parts.next().and_then(|s| s.parse::<u64>().ok()) else {
        return current.to_string();
    };
    let Some(min) = parts.next().and_then(|s| s.parse::<u64>().ok()) else {
        return current.to_string();
    };
    let Some(pat) = parts
        .next()
        .and_then(|s| s.split('-').next())
        .and_then(|s| s.parse::<u64>().ok())
    else {
        return current.to_string();
    };
    match bump {
        "major" => format!("{}.0.0", maj + 1),
        "minor" => format!("{maj}.{}.0", min + 1),
        "patch" => format!("{maj}.{min}.{}", pat + 1),
        _ => format!("{maj}.{min}.{pat}"),
    }
}

pub fn run(args: &Value) -> Result<String, String> {
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;

    let inside = run_command_bounded(
        "git",
        &["rev-parse", "--is-inside-work-tree"],
        &base,
        15,
        2000,
    )?;
    if inside.exit_code != 0 || inside.output.trim() != "true" {
        return Err("Not a git repository".into());
    }

    let branch_res = run_command_bounded(
        "git",
        &["rev-parse", "--abbrev-ref", "HEAD"],
        &base,
        15,
        1000,
    )?;
    let branch = if branch_res.exit_code == 0 {
        branch_res.output.trim().to_string()
    } else {
        "unknown".to_string()
    };

    let status_res = run_command_bounded("git", &["status", "--porcelain"], &base, 15, 6000)?;
    let mut dirty = 0usize;
    let mut blockers = Vec::new();
    let mut sensitive_found = false;
    if status_res.exit_code == 0 {
        for line in status_res.output.lines() {
            if line.len() < 3 {
                continue;
            }
            dirty += 1;
            let file = line[3..].trim();
            if is_sensitive_dirty(file) {
                sensitive_found = true;
            }
        }
    }
    if sensitive_found {
        blockers.push("sensitive_dirty_files".to_string());
    }

    let tag_res = run_command_bounded(
        "git",
        &["describe", "--tags", "--abbrev=0"],
        &base,
        15,
        1000,
    )?;
    let last_tag = if tag_res.exit_code == 0 && !tag_res.output.trim().is_empty() {
        Some(tag_res.output.trim().to_string())
    } else {
        None
    };

    let log_res = if let Some(ref tag) = last_tag {
        let range = format!("{tag}..HEAD");
        run_command_bounded("git", &["log", &range, "--pretty=format:%s"], &base, 15, 6000)?
    } else {
        run_command_bounded("git", &["log", "-n", "20", "--pretty=format:%s"], &base, 15, 6000)?
    };
    let subjects: Vec<String> = if log_res.exit_code == 0 {
        log_res
            .output
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect()
    } else {
        Vec::new()
    };

    let changed_files = if let Some(ref tag) = last_tag {
        let range = format!("{tag}..HEAD");
        let diff_res = run_command_bounded("git", &["diff", "--name-only", &range], &base, 15, 6000)?;
        if diff_res.exit_code == 0 {
            diff_res
                .output
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !is_ignored_diff_path(s))
                .count()
        } else {
            0
        }
    } else {
        0
    };

    let cur_ver = read_current_version(&base).unwrap_or_else(|| "0.0.0".to_string());
    let bump = compute_bump(&subjects);
    let next_ver = bump_semver(&cur_ver, bump);
    let tag_display = last_tag.as_deref().unwrap_or("none");
    let blockers_display = if blockers.is_empty() {
        "none".to_string()
    } else {
        blockers.join(",")
    };

    let mut lines = vec![
        format!("branch:{branch} version:{cur_ver} -> {next_ver} (bump:{bump})"),
        format!(
            "lastTag:{tag_display} commits:{} changedFiles:{changed_files} dirty:{dirty}",
            subjects.len()
        ),
        format!("blockers:{blockers_display}"),
        "recentCommits:".to_string(),
    ];
    for s in subjects.iter().take(10) {
        lines.push(format!("- {s}"));
    }

    let (capped, _) = bound_output(&lines.join("\n"), 2000);
    Ok(capped)
}
