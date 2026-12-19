use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::{MAX_OUT, resolve_base};

pub struct ExecResult {
    pub exit_code: i32,
    pub timed_out: bool,
    pub duration_ms: u128,
    pub truncated: bool,
    pub output: String,
}

fn strip_ansi(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b && bytes.get(i + 1) == Some(&b'[') {
            i += 2;
            while i < bytes.len() {
                let b = bytes[i];
                i += 1;
                if b.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn bound_output(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_string(), false);
    }
    let marker_overhead = 40usize;
    if max_bytes <= marker_overhead + 16 {
        let mut end = max_bytes;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        return (text[..end].to_string(), true);
    }
    let budget = max_bytes - marker_overhead;
    let mut head_end = (budget * 6) / 10;
    while head_end > 0 && !text.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let tail_budget = budget - head_end;
    let mut tail_start = text.len().saturating_sub(tail_budget);
    while tail_start < text.len() && !text.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    let omitted = tail_start.saturating_sub(head_end);
    (
        format!(
            "{}\n... [truncated {omitted} bytes] ...\n{}",
            &text[..head_end],
            &text[tail_start..]
        ),
        true,
    )
}

pub fn check_dangerous_command(cmd: &str) -> Option<&'static str> {
    let lower = cmd.to_ascii_lowercase();
    let collapsed = lower.split_whitespace().collect::<Vec<_>>().join(" ");

    if collapsed.contains("git push")
        && !collapsed.contains("--force-with-lease")
        && (collapsed.contains("--force") || collapsed.split(' ').any(|t| t == "-f"))
    {
        return Some("force git push is blocked");
    }
    if collapsed.contains("git reset --hard") {
        return Some("git reset --hard is blocked");
    }
    if collapsed.contains("rm -rf /")
        || collapsed.contains("rm -rf ~")
        || collapsed.contains("rm -fr /")
        || collapsed.contains("rm -fr ~")
    {
        return Some("recursive root/home rm is blocked");
    }
    if collapsed.contains("del /f /s /q c:\\") || collapsed.contains("rd /s /q c:\\") {
        return Some("recursive C:\\ delete is blocked");
    }
    if collapsed.contains("remove-item")
        && collapsed.contains("-recurse")
        && (collapsed.contains("c:\\")
            || collapsed.contains(" ~")
            || collapsed.contains("$home"))
    {
        return Some("recursive Remove-Item on root/home is blocked");
    }
    if collapsed.contains("format c:") {
        return Some("disk format command is blocked");
    }
    None
}

pub fn run_command_bounded(
    program: &str,
    args: &[&str],
    cwd: &Path,
    timeout_secs: u64,
    max_bytes: usize,
) -> Result<ExecResult, String> {
    let start = Instant::now();
    let deadline = start + Duration::from_secs(timeout_secs);

    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn {program}: {e}"))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stdout_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });

    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed waiting on {program}: {e}"));
            }
        }
    };

    let stdout_bytes = out_handle.join().unwrap_or_default();
    let stderr_bytes = err_handle.join().unwrap_or_default();
    let stdout_s = String::from_utf8_lossy(&stdout_bytes);
    let stderr_s = String::from_utf8_lossy(&stderr_bytes);

    let combined = match (stdout_s.trim().is_empty(), stderr_s.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout_s.into_owned(),
        (true, false) => stderr_s.into_owned(),
        (false, false) => format!("{stdout_s}\n{stderr_s}"),
    };

    let cleaned = strip_ansi(&combined);
    let (bounded, truncated) = bound_output(cleaned.trim_end(), max_bytes);

    Ok(ExecResult {
        exit_code,
        timed_out,
        duration_ms: start.elapsed().as_millis(),
        truncated,
        output: bounded,
    })
}

pub fn run(args: &Value) -> Result<String, String> {
    let command = args
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing required argument: command".to_string())?;

    if let Some(reason) = check_dangerous_command(command) {
        return Err(format!("Blocked dangerous command ({reason})"));
    }

    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let timeout_sec = args
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .unwrap_or(30)
        .clamp(1, 120);
    let max_bytes = args
        .get("maxBytes")
        .and_then(Value::as_u64)
        .unwrap_or(6000)
        .clamp(500, MAX_OUT as u64) as usize;

    let shell = args
        .get("shell")
        .and_then(Value::as_str)
        .unwrap_or(if cfg!(windows) { "powershell" } else { "sh" });

    let res = if cfg!(windows) {
        match shell {
            "cmd" => run_command_bounded("cmd.exe", &["/C", command], &base, timeout_sec, max_bytes)?,
            "powershell" => run_command_bounded(
                "powershell.exe",
                &[
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    command,
                ],
                &base,
                timeout_sec,
                max_bytes,
            )?,
            other => return Err(format!("Unsupported shell: {other} (use powershell or cmd)")),
        }
    } else {
        run_command_bounded("sh", &["-c", command], &base, timeout_sec, max_bytes)?
    };

    let header = format!(
        "exit:{} timedOut:{} durationMs:{} truncated:{}",
        res.exit_code, res.timed_out, res.duration_ms, res.truncated
    );
    let full = if res.output.is_empty() {
        header
    } else {
        format!("{header}\n{}", res.output)
    };
    let (capped, _) = bound_output(&full, MAX_OUT);
    Ok(capped)
}
