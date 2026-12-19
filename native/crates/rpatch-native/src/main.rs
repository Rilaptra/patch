#![recursion_limit = "256"]

mod hook;
mod tools;

use std::io::{self, BufRead, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Value, json};

fn format_mcp_text(text: &str) -> String {
    let mut max_ticks = 0usize;
    let mut cur = 0usize;
    for b in text.bytes() {
        if b == b'`' {
            cur += 1;
            if cur > max_ticks {
                max_ticks = cur;
            }
        } else {
            cur = 0;
        }
    }
    let fence = "`".repeat((max_ticks + 1).max(3));
    let body = text.trim_end_matches(['\r', '\n']);
    format!("{fence}text\n{body}\n{fence}")
}

fn write_json(out: &mut impl Write, val: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *out, val)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn error_response(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn handle_request(req: &Value) -> Option<Value> {
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let id = req.get("id").cloned();

    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id = id.unwrap();

    let result = catch_unwind(AssertUnwindSafe(|| dispatch(method, req.get("params"))));
    match result {
        Ok(Ok(val)) => Some(json!({ "jsonrpc": "2.0", "id": id, "result": val })),
        Ok(Err((code, msg))) => Some(error_response(id, code, msg)),
        Err(_) => Some(error_response(id, -32603, "Internal server panic")),
    }
}

fn dispatch(method: &str, params: Option<&Value>) -> Result<Value, (i64, String)> {
    match method {
        "ping" => Ok(json!({})),
        "initialize" => {
            let proto = params
                .and_then(|p| p.get("protocolVersion"))
                .and_then(Value::as_str)
                .unwrap_or("2025-03-26");
            Ok(json!({
                "protocolVersion": proto,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "rpatch-native",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }))
        }
        "tools/list" => Ok(json!({ "tools": tools::list() })),
        "tools/call" => {
            let name = params
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let args = params
                .and_then(|p| p.get("arguments"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            match tools::call(name, &args) {
                Ok(text) => Ok(json!({
                    "content": [{ "type": "text", "text": format_mcp_text(&text) }],
                    "isError": false,
                })),
                Err(err) => Ok(json!({
                    "content": [{ "type": "text", "text": format_mcp_text(&err) }],
                    "isError": true,
                })),
            }
        }
        other => Err((-32601, format!("Method not found: {other}"))),
    }
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("hook") {
        hook::run();
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = io::BufWriter::new(stdout.lock());
    let mut buf = Vec::new();

    loop {
        buf.clear();
        let n = match reader.read_until(b'\n', &mut buf) {
            Ok(n) => n,
            Err(_) => break,
        };
        if n == 0 {
            break;
        }
        let line_cow = String::from_utf8_lossy(&buf);
        let line = line_cow.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }

        let req: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(err) => {
                let _ = write_json(&mut writer, &error_response(Value::Null, -32700, err.to_string()));
                continue;
            }
        };

        if let Some(resp) = handle_request(&req)
            && write_json(&mut writer, &resp).is_err()
        {
            break;
        }
    }
}
