use std::fs;
use std::path::Path;

use serde_json::Value;

use super::exec::{bound_output, run_command_bounded};
use super::{MAX_OUT, resolve_base};

const VALID_MODES: &str = "auto, cargo_test, cargo_clippy, cargo_check, bun_test, bun_typecheck, bun_fmt, tsc, ruff, mypy, dotnet";

fn preset(mode: &str) -> Option<(&'static str, &'static [&'static str])> {
    match mode {
        "cargo_test" => Some(("cargo", &["test"])),
        "cargo_clippy" => Some(("cargo", &["clippy", "--all-targets", "--", "-D", "warnings"])),
        "cargo_check" => Some(("cargo", &["check", "--all-targets"])),
        "bun_test" => Some(("bun", &["test"])),
        "bun_typecheck" => Some(("bun", &["run", "typecheck"])),
        "bun_fmt" => Some(("bun", &["run", "format:check"])),
        "tsc" => Some(("bunx", &["tsc", "--noEmit"])),
        "ruff" => Some(("ruff", &["check", "."])),
        "mypy" => Some(("mypy", &["."])),
        "dotnet" => Some(("dotnet", &["build", "--no-restore"])),
        _ => None,
    }
}

fn auto_modes(base: &Path) -> Result<Vec<&'static str>, String> {
    if base.join("Cargo.toml").exists() {
        return Ok(vec!["cargo_check", "cargo_test"]);
    }
    let pkg = base.join("package.json");
    if pkg.exists() {
        let mut modes = Vec::new();
        if let Ok(raw) = fs::read_to_string(&pkg)
            && raw.contains("\"typecheck\"")
        {
            modes.push("bun_typecheck");
        }
        modes.push("bun_test");
        return Ok(modes);
    }
    if base.join("pyproject.toml").exists() {
        return Ok(vec!["ruff"]);
    }
    Err("Could not auto-detect workspace verifier; pass explicit mode".into())
}

pub fn run(args: &Value) -> Result<String, String> {
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let mode = args
        .get("mode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("auto");
    let timeout_sec = args
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .unwrap_or(60)
        .clamp(5, 300);

    let modes: Vec<&str> = if mode == "auto" {
        auto_modes(&base)?
    } else if preset(mode).is_some() {
        vec![mode]
    } else {
        return Err(format!("Unknown verify mode: {mode} (valid: {VALID_MODES})"));
    };

    let mut total_ms = 0u128;
    let mut final_exit = 0i32;
    let mut ran_modes = Vec::new();
    let mut outputs = Vec::new();

    for m in modes {
        let (prog, prog_args) = preset(m).expect("validated mode");
        let res = run_command_bounded(prog, prog_args, &base, timeout_sec, 6000)?;
        total_ms += res.duration_ms;
        ran_modes.push(m);
        if !res.output.is_empty() {
            outputs.push(format!("[{m}]\n{}", res.output));
        }
        if res.timed_out || res.exit_code != 0 {
            final_exit = res.exit_code;
            break;
        }
    }

    let status = if final_exit == 0 { "pass" } else { "fail" };
    let header = format!(
        "status:{status} exit:{final_exit} mode:{} durationMs:{total_ms}",
        ran_modes.join("+")
    );
    let full = if outputs.is_empty() {
        header
    } else {
        format!("{header}\n{}", outputs.join("\n"))
    };
    let (capped, _) = bound_output(&full, MAX_OUT);
    Ok(capped)
}
