use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

fn unfence(s: &str) -> &str {
    let ticks = s.bytes().take_while(|&b| b == b'`').count();
    assert!(ticks >= 3, "expected fenced MCP text, got: {s}");
    let fence = &s[..ticks];
    let after_open = s[ticks..]
        .strip_prefix("text\n")
        .unwrap_or_else(|| panic!("expected text fence header, got: {s}"));
    let suffix = format!("\n{fence}");
    after_open
        .strip_suffix(&suffix)
        .unwrap_or_else(|| panic!("expected closing fence, got: {s}"))
}

fn make_fixture(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "rpatch-native-test-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(dir.join("sub")).unwrap();
    fs::write(
        dir.join("a.ts"),
        "export const hello = 1;\nexport const two = 2;\nexport const three = 3;\n",
    )
    .unwrap();
    fs::write(dir.join("sub/b.rs"), "pub fn greet() {}\n").unwrap();
    fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
    fs::write(dir.join("ignored.txt"), "hello from ignored file\n").unwrap();
    dir
}

fn run_mcp_session_with_db(messages: &[Value], db_path: &std::path::Path) -> Vec<Value> {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .env("RPATCH_RECEIPTS_DB", db_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn rpatch-native");

    let mut stdin = cmd.stdin.take().unwrap();
    for msg in messages {
        writeln!(stdin, "{}", serde_json::to_string(msg).unwrap()).unwrap();
    }
    drop(stdin);

    let output = cmd.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    stdout
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn run_mcp_session(messages: &[Value]) -> Vec<Value> {
    let db = std::env::temp_dir().join(format!("rpatch-test-receipts-{}.redb", std::process::id()));
    run_mcp_session_with_db(messages, &db)
}

#[test]
fn stdio_protocol_and_tools() {
    let dir = make_fixture("proto");
    let cwd = dir.to_string_lossy().to_string();

    let mut cmd = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn rpatch-native");

    let mut stdin = cmd.stdin.take().unwrap();
    let messages = vec![
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "method": "notifications/initialized"
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/list"
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": { "name": "code_query", "arguments": { "pattern": "hello", "cwd": cwd } }
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": { "name": "code_query", "arguments": { "glob": ["**/*.rs"], "cwd": cwd } }
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": { "name": "code_read", "arguments": { "path": "a.ts", "cwd": cwd } }
        }))
        .unwrap(),
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 6, "method": "tools/call",
            "params": { "name": "code_read", "arguments": { "path": "../escape.txt", "cwd": cwd } }
        }))
        .unwrap(),
        "{bad".to_string(),
    ];

    for msg in messages {
        writeln!(stdin, "{msg}").unwrap();
    }
    drop(stdin);

    let output = cmd.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    let stdout = String::from_utf8(output.stdout).unwrap();
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(
        lines.len(),
        7,
        "expected 7 responses (notification skipped), got: {lines:#?}"
    );

    // 1. initialize
    let init: Value = serde_json::from_str(lines[0]).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "rpatch-native");

    // 2. tools/list
    let list_raw = lines[1];
    assert!(
        list_raw.len() < 4800,
        "tools/list too large: {} bytes",
        list_raw.len()
    );
    let list: Value = serde_json::from_str(list_raw).unwrap();
    let names: Vec<&str> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        vec![
            "code_query",
            "code_read",
            "rpatch_tx",
            "workspace_verify",
            "run_bounded",
            "ship_plan",
            "code_outline",
            "code_symbol",
            "rpatch_receipts",
            "rpatch_undo"
        ]
    );

    // 3. code_query pattern respects .gitignore
    let q1: Value = serde_json::from_str(lines[2]).unwrap();
    assert_eq!(q1["result"]["isError"], false);
    let q1_text = q1["result"]["content"][0]["text"].as_str().unwrap();
    assert!(q1_text.contains("a.ts:1:"), "got: {q1_text}");
    assert!(
        !q1_text.contains("ignored.txt"),
        "should ignore ignored.txt, got: {q1_text}"
    );

    // 4. code_query glob **/*.rs
    let q2: Value = serde_json::from_str(lines[3]).unwrap();
    assert_eq!(q2["result"]["isError"], false);
    let q2_text = q2["result"]["content"][0]["text"].as_str().unwrap();
    assert!(q2_text.contains("sub/b.rs"), "got: {q2_text}");

    // 5. code_read a.ts
    let r1: Value = serde_json::from_str(lines[4]).unwrap();
    assert_eq!(r1["result"]["isError"], false);
    let r1_text = unfence(r1["result"]["content"][0]["text"].as_str().unwrap());
    let mut r1_lines = r1_text.lines();
    let header = r1_lines.next().unwrap();
    assert!(header.starts_with("a.ts blake3:"), "bad header: {header}");
    let first_line = r1_lines.next().unwrap();
    assert!(first_line.starts_with("1|"), "bad line: {first_line}");
    let parts: Vec<&str> = first_line.splitn(3, '|').collect();
    assert_eq!(parts[1].len(), 2);
    assert!(parts[1].chars().all(|c| c.is_ascii_hexdigit()));

    // 6. code_read escape
    let r2: Value = serde_json::from_str(lines[5]).unwrap();
    assert_eq!(r2["result"]["isError"], true);

    // 7. malformed JSON -> -32700, id: null
    let bad: Value = serde_json::from_str(lines[6]).unwrap();
    assert_eq!(bad["id"], Value::Null);
    assert_eq!(bad["error"]["code"], -32700);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rpatch_tx_atomic_and_guardrails() {
    let dir = make_fixture("tx");
    let cwd = dir.to_string_lossy().to_string();

    // Read a.ts first to get exact blake3 hash & line anchors
    let read_res = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "code_read", "arguments": { "path": "a.ts", "cwd": cwd } }
    })]);
    let read_text = unfence(read_res[0]["result"]["content"][0]["text"].as_str().unwrap());
    let read_lines: Vec<&str> = read_text.lines().collect();
    let file_hash = read_lines[0]
        .split_whitespace()
        .find_map(|tok| tok.strip_prefix("blake3:"))
        .unwrap()
        .to_string();
    let anchor2 = {
        let p: Vec<&str> = read_lines[2].splitn(3, '|').collect();
        format!("{}|{}", p[0], p[1])
    };

    // 1. Atomic edit hashline + create in one batch
    let tx1 = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "ops": [
                    {
                        "op": "edit",
                        "path": "a.ts",
                        "expectedHash": file_hash,
                        "edits": [
                            { "start": anchor2, "mode": "replace", "content": "export const two = 22;" }
                        ]
                    },
                    {
                        "op": "create",
                        "path": "CamelFile.txt",
                        "content": "hello world\n"
                    }
                ]
            }
        }
    })]);
    assert_eq!(tx1[0]["result"]["isError"], false, "tx1: {:?}", tx1[0]);
    assert_eq!(
        fs::read_to_string(dir.join("a.ts")).unwrap(),
        "export const hello = 1;\nexport const two = 22;\nexport const three = 3;\n"
    );
    assert_eq!(
        fs::read_to_string(dir.join("CamelFile.txt")).unwrap(),
        "hello world\n"
    );

    // 2. Hash mismatch -> 0 disk writes (even though create op is valid)
    let tx2 = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 3, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "ops": [
                    { "op": "create", "path": "should_not_exist.txt", "content": "nope" },
                    {
                        "op": "edit",
                        "path": "a.ts",
                        "start": "2|00",
                        "mode": "replace",
                        "content": "bad"
                    }
                ]
            }
        }
    })]);
    assert_eq!(tx2[0]["result"]["isError"], true);
    let err_text = tx2[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        err_text.contains("2|") && err_text.contains("|export const two = 22;"),
        "expected <line>|<actual_hh>|<preview>, got: {err_text}"
    );
    assert!(!dir.join("should_not_exist.txt").exists());

    // 3. Block protected path case-insensitively (.ENV)
    let tx3 = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 4, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "ops": [
                    { "op": "create", "path": ".ENV", "content": "SECRET=1\n" }
                ]
            }
        }
    })]);
    assert_eq!(tx3[0]["result"]["isError"], true);
    assert!(!dir.join(".ENV").exists());

    // 4. Case-only rename + delete
    let tx4 = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 5, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "ops": [
                    { "op": "rename", "path": "CamelFile.txt", "to": "camelfile.txt" },
                    { "op": "delete", "path": "sub/b.rs" }
                ]
            }
        }
    })]);
    assert_eq!(tx4[0]["result"]["isError"], false, "tx4: {:?}", tx4[0]);
    assert!(!dir.join("sub/b.rs").exists());

    let names_in_root: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert!(
        names_in_root.iter().any(|n| n == "camelfile.txt"),
        "expected exact case 'camelfile.txt' in {names_in_root:?}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hook_strips_powershell_banner_and_fails_open() {
    // 1. Strip PS 5.1 banner -> overwriteResult
    let payload = json!({
        "toolResult": "Windows PowerShell\r\nCopyright (C) Microsoft Corporation. All rights reserved.\r\n\r\nInstall the latest PowerShell for new features and improvements! https://aka.ms/PSWindows\r\n\r\nLoading personal and system profiles took 412ms.\r\n\r\nactual output\r\nline 2\r\n"
    });
    let mut cmd1 = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .arg("hook")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn hook 1");
    {
        let mut stdin = cmd1.stdin.take().unwrap();
        // Prefix with UTF-8 BOM to test BOM stripping too
        write!(stdin, "\u{feff}{}", serde_json::to_string(&payload).unwrap()).unwrap();
    }
    let out1 = cmd1.wait_with_output().unwrap();
    assert!(out1.status.success());
    let val1: Value = serde_json::from_slice(&out1.stdout).unwrap();
    assert_eq!(val1["overwriteResult"], "actual output\r\nline 2\r\n");

    // 2. Malformed stdin JSON -> exit 0 + {}
    let mut cmd2 = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .arg("hook")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn hook 2");
    {
        let mut stdin = cmd2.stdin.take().unwrap();
        write!(stdin, "{{not valid json").unwrap();
    }
    let out2 = cmd2.wait_with_output().unwrap();
    assert!(out2.status.success());
    let val2: Value = serde_json::from_slice(&out2.stdout).unwrap();
    assert_eq!(val2, json!({}));
}

#[test]
fn session3_exec_verify_ship_and_pre_hook() {
    let dir = make_fixture("s3");
    let cwd = dir.to_string_lossy().to_string();

    // 1. run_bounded echoes cleanly without PS profile banner
    let r_ok = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {
            "name": "run_bounded",
            "arguments": { "command": "echo hello_bounded", "cwd": cwd }
        }
    })]);
    assert_eq!(r_ok[0]["result"]["isError"], false, "r_ok: {:?}", r_ok[0]);
    let ok_text = r_ok[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(ok_text.contains("hello_bounded"), "got: {ok_text}");
    assert!(!ok_text.contains("User    :"), "banner leaked: {ok_text}");

    // 2. run_bounded blocks destructive git push --force
    let r_blk = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {
            "name": "run_bounded",
            "arguments": { "command": "git push --force origin main", "cwd": cwd }
        }
    })]);
    assert_eq!(r_blk[0]["result"]["isError"], true);

    // 3. workspace_verify rejects unknown mode
    let r_ver = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 3, "method": "tools/call",
        "params": {
            "name": "workspace_verify",
            "arguments": { "mode": "bogus_mode", "cwd": cwd }
        }
    })]);
    assert_eq!(r_ver[0]["result"]["isError"], true);
    let ver_err = r_ver[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(ver_err.contains("cargo_test"), "got: {ver_err}");

    // 4. ship_plan detects minor bump from feat commit
    let git_dir = make_fixture("ship");
    fs::write(git_dir.join("package.json"), r#"{"name":"demo","version":"1.2.3"}"#).unwrap();
    for args in [
        vec!["init"],
        vec!["config", "user.email", "test@example.com"],
        vec!["config", "user.name", "test"],
        vec!["add", "package.json"],
        vec!["commit", "-m", "chore: init"],
        vec!["tag", "v1.2.3"],
    ] {
        let st = Command::new("git")
            .args(&args)
            .current_dir(&git_dir)
            .status()
            .expect("git step");
        assert!(st.success(), "git {:?} failed", args);
    }
    fs::write(git_dir.join("feat.txt"), "new feature\n").unwrap();
    for args in [vec!["add", "feat.txt"], vec!["commit", "-m", "feat: add native tool"]] {
        let st = Command::new("git")
            .args(&args)
            .current_dir(&git_dir)
            .status()
            .expect("git feat step");
        assert!(st.success(), "git {:?} failed", args);
    }
    let ship_res = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 4, "method": "tools/call",
        "params": {
            "name": "ship_plan",
            "arguments": { "cwd": git_dir.to_string_lossy() }
        }
    })]);
    assert_eq!(ship_res[0]["result"]["isError"], false, "ship: {:?}", ship_res[0]);
    let ship_text = ship_res[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        ship_text.contains("1.2.3 -> 1.3.0 (bump:minor)"),
        "unexpected ship_plan: {ship_text}"
    );

    // 5. hook pre-tool-use denies force push and allows git status
    let deny_payload = json!({
        "hookEventName": "PreToolUse",
        "toolCall": { "name": "run_command", "args": { "CommandLine": "git push --force origin main" } }
    });
    let mut h_deny = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .args(["hook", "pre-tool-use"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn pre-hook deny");
    write!(
        h_deny.stdin.take().unwrap(),
        "{}",
        serde_json::to_string(&deny_payload).unwrap()
    )
    .unwrap();
    let out_deny = h_deny.wait_with_output().unwrap();
    assert!(out_deny.status.success());
    let val_deny: Value = serde_json::from_slice(&out_deny.stdout).unwrap();
    assert_eq!(val_deny["decision"], "deny");

    let ok_payload = json!({
        "hookEventName": "PreToolUse",
        "toolCall": { "name": "run_command", "args": { "CommandLine": "git status" } }
    });
    let mut h_ok = Command::new(env!("CARGO_BIN_EXE_rpatch-native"))
        .args(["hook", "pre-tool-use"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn pre-hook ok");
    write!(
        h_ok.stdin.take().unwrap(),
        "{}",
        serde_json::to_string(&ok_payload).unwrap()
    )
    .unwrap();
    let out_ok = h_ok.wait_with_output().unwrap();
    assert!(out_ok.status.success());
    let val_ok: Value = serde_json::from_slice(&out_ok.stdout).unwrap();
    assert_eq!(val_ok, json!({}));

    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&git_dir);
}

#[test]
fn phase2_ast_outline_symbol_and_syntax_preflight() {
    let dir = make_fixture("ast");
    let cwd = dir.to_string_lossy().to_string();

    fs::write(
        dir.join("sample.ts"),
        "export interface Greeter { name: string; }\nexport function greet(name: string): string {\n  return name;\n}\nexport class App {\n  run() { return greet('hi'); }\n}\n",
    )
    .unwrap();
    fs::write(
        dir.join("sample.rs"),
        "pub struct Worker {}\nimpl Worker {\n    pub fn start(&self) {}\n}\n",
    )
    .unwrap();
    fs::write(
        dir.join("sample.py"),
        "class Helper:\n    def assist(self):\n        return 1\n",
    )
    .unwrap();

    // 1. code_outline on TS, Rust, Python
    let out_ts = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "code_outline", "arguments": { "path": "sample.ts", "cwd": cwd } }
    })]);
    assert_eq!(out_ts[0]["result"]["isError"], false, "{:?}", out_ts[0]);
    let ts_txt = out_ts[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(ts_txt.contains("syntaxErrors:0"), "got: {ts_txt}");
    assert!(ts_txt.contains("[interface] Greeter"), "got: {ts_txt}");
    assert!(ts_txt.contains("[fn] greet"), "got: {ts_txt}");
    assert!(ts_txt.contains("[class] App"), "got: {ts_txt}");
    assert!(ts_txt.contains("[method] run"), "got: {ts_txt}");

    let out_rs = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": { "name": "code_outline", "arguments": { "path": "sample.rs", "cwd": cwd } }
    })]);
    assert_eq!(out_rs[0]["result"]["isError"], false, "{:?}", out_rs[0]);
    let rs_txt = out_rs[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(rs_txt.contains("[struct] Worker"), "got: {rs_txt}");
    assert!(rs_txt.contains("[impl] Worker"), "got: {rs_txt}");
    assert!(rs_txt.contains("[fn] start"), "got: {rs_txt}");

    let out_py = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 3, "method": "tools/call",
        "params": { "name": "code_outline", "arguments": { "path": "sample.py", "cwd": cwd } }
    })]);
    assert_eq!(out_py[0]["result"]["isError"], false, "{:?}", out_py[0]);
    let py_txt = out_py[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(py_txt.contains("[class] Helper"), "got: {py_txt}");
    assert!(py_txt.contains("[def] assist"), "got: {py_txt}");

    // 2. code_symbol finds definitions across languages
    let sym_res = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 4, "method": "tools/call",
        "params": { "name": "code_symbol", "arguments": { "name": "greet", "cwd": cwd } }
    })]);
    assert_eq!(sym_res[0]["result"]["isError"], false, "{:?}", sym_res[0]);
    let sym_txt = sym_res[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(sym_txt.contains("sample.ts:2-4 [fn] greet"), "got: {sym_txt}");
    assert!(sym_txt.contains("sub/b.rs:1-1 [fn] greet"), "got: {sym_txt}");

    // 3. rpatch_tx strictSyntax blocks invalid TS create with 0 disk writes
    let tx_bad = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 5, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "ops": [{ "op": "create", "path": "broken.ts", "content": "export function bad( { " }]
            }
        }
    })]);
    assert_eq!(tx_bad[0]["result"]["isError"], true);
    let bad_msg = tx_bad[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(bad_msg.contains("Syntax error"), "got: {bad_msg}");
    assert!(!dir.join("broken.ts").exists());

    // 4. strictSyntax:false allows override
    let tx_override = run_mcp_session(&[json!({
        "jsonrpc": "2.0", "id": 6, "method": "tools/call",
        "params": {
            "name": "rpatch_tx",
            "arguments": {
                "cwd": cwd,
                "strictSyntax": false,
                "ops": [{ "op": "create", "path": "broken.ts", "content": "export function bad( { " }]
            }
        }
    })]);
    assert_eq!(tx_override[0]["result"]["isError"], false, "{:?}", tx_override[0]);
    assert!(dir.join("broken.ts").exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn phase2_receipts_and_durable_undo() {
    let dir = make_fixture("undo");
    let cwd = dir.to_string_lossy().to_string();
    let db_path = dir.join("test-receipts.redb");
    let orig_a = fs::read_to_string(dir.join("a.ts")).unwrap();

    // 1. Read a.ts to get line 2 anchor
    let read_res = run_mcp_session_with_db(
        &[json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "code_read", "arguments": { "path": "a.ts", "cwd": cwd } }
        })],
        &db_path,
    );
    let read_text = unfence(read_res[0]["result"]["content"][0]["text"].as_str().unwrap());
    let line2 = read_text.lines().nth(2).unwrap();
    let p: Vec<&str> = line2.splitn(3, '|').collect();
    let anchor2 = format!("{}|{}", p[0], p[1]);

    // 2. Run rpatch_tx (edit a.ts + create temp_added.txt) -> extract txId
    let tx_res = run_mcp_session_with_db(
        &[json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {
                "name": "rpatch_tx",
                "arguments": {
                    "cwd": cwd,
                    "ops": [
                        {
                            "op": "edit", "path": "a.ts",
                            "edits": [{ "start": anchor2, "mode": "replace", "content": "export const two = 200;" }]
                        },
                        { "op": "create", "path": "temp_added.txt", "content": "hi\n" }
                    ]
                }
            }
        })],
        &db_path,
    );
    assert_eq!(tx_res[0]["result"]["isError"], false, "{:?}", tx_res[0]);
    let tx_text = unfence(tx_res[0]["result"]["content"][0]["text"].as_str().unwrap());
    let tx_id = tx_text
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .find_map(|tok| tok.strip_prefix("txId:"))
        .expect("expected txId in rpatch_tx output")
        .to_string();

    // 3. rpatch_receipts list & inspect
    let rec_res = run_mcp_session_with_db(
        &[
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": { "name": "rpatch_receipts", "arguments": { "cwd": cwd } }
            }),
            json!({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": { "name": "rpatch_receipts", "arguments": { "txId": tx_id } }
            }),
        ],
        &db_path,
    );
    assert_eq!(rec_res[0]["result"]["isError"], false);
    assert!(rec_res[0]["result"]["content"][0]["text"].as_str().unwrap().contains(&tx_id));
    let detail = rec_res[1]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(detail.contains("a.ts") && detail.contains("temp_added.txt"), "got: {detail}");

    // 4. External modification triggers conflict on undo without force
    let saved_post = fs::read_to_string(dir.join("a.ts")).unwrap();
    fs::write(dir.join("a.ts"), "external edit\n").unwrap();
    let conflict_res = run_mcp_session_with_db(
        &[json!({
            "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": { "name": "rpatch_undo", "arguments": { "txId": tx_id, "cwd": cwd } }
        })],
        &db_path,
    );
    assert_eq!(conflict_res[0]["result"]["isError"], true);
    assert!(conflict_res[0]["result"]["content"][0]["text"].as_str().unwrap().contains("Conflict"));

    // 5. Restore post state and undo cleanly (without force)
    fs::write(dir.join("a.ts"), saved_post).unwrap();
    let undo_res = run_mcp_session_with_db(
        &[json!({
            "jsonrpc": "2.0", "id": 6, "method": "tools/call",
            "params": { "name": "rpatch_undo", "arguments": { "txId": tx_id, "cwd": cwd } }
        })],
        &db_path,
    );
    assert_eq!(undo_res[0]["result"]["isError"], false, "{:?}", undo_res[0]);
    assert_eq!(fs::read_to_string(dir.join("a.ts")).unwrap(), orig_a);
    assert!(!dir.join("temp_added.txt").exists());

    let _ = fs::remove_dir_all(&dir);
}
