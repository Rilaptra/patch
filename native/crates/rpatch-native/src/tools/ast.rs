use std::fs;
use std::path::Path;

use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use serde_json::Value;
use tree_sitter::{Language, Node, Parser, Tree};

use super::{MAX_OUT, is_binary, line_hash2, rel_display, resolve_base, safe_join};

pub struct SymbolInfo {
    pub kind: &'static str,
    pub name: String,
    pub start_line: usize,
    pub end_line: usize,
    pub depth: usize,
    pub anchor: String,
    pub sig: String,
}

pub fn language_for_path(path: &Path) -> Option<(&'static str, Language)> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)?;
    match ext.as_str() {
        "ts" | "mts" | "cts" => Some(("ts", tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())),
        "tsx" | "jsx" | "js" | "mjs" | "cjs" => {
            Some(("tsx", tree_sitter_typescript::LANGUAGE_TSX.into()))
        }
        "rs" => Some(("rust", tree_sitter_rust::LANGUAGE.into())),
        "py" => Some(("python", tree_sitter_python::LANGUAGE.into())),
        _ => None,
    }
}

fn parse_with_lang(lang: Language, source: &str) -> Result<Tree, String> {
    let mut parser = Parser::new();
    parser
        .set_language(&lang)
        .map_err(|e| format!("Failed to load tree-sitter language: {e}"))?;
    parser
        .parse(source, None)
        .ok_or_else(|| "Tree-sitter failed to parse source".to_string())
}

fn collect_errors(node: Node<'_>, total: &mut usize, samples: &mut Vec<String>) {
    if node.is_error() || node.is_missing() {
        *total += 1;
        if samples.len() < 5 {
            let pos = node.start_position();
            samples.push(format!("{}:{}", pos.row + 1, pos.column + 1));
        }
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_errors(child, total, samples);
    }
}

pub fn count_syntax_errors(path: &Path, source: &str) -> Option<(usize, Vec<String>)> {
    let (_, lang) = language_for_path(path)?;
    let tree = parse_with_lang(lang, source).ok()?;
    let mut total = 0usize;
    let mut samples = Vec::new();
    collect_errors(tree.root_node(), &mut total, &mut samples);
    Some((total, samples))
}

fn node_text<'a>(node: Node<'_>, source: &'a str) -> &'a str {
    source.get(node.byte_range()).unwrap_or("")
}

fn truncate_chars(s: &str, max: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(max).collect();
        out.push_str("...");
        out
    }
}

fn make_symbol(
    kind: &'static str,
    name: String,
    node: Node<'_>,
    depth: usize,
    lines: &[&str],
) -> SymbolInfo {
    let start_line = node.start_position().row + 1;
    let end_line = node.end_position().row + 1;
    let raw_line = lines.get(start_line - 1).copied().unwrap_or("");
    let hh = line_hash2(raw_line);
    SymbolInfo {
        kind,
        name,
        start_line,
        end_line,
        depth,
        anchor: format!("{start_line}|{hh}"),
        sig: truncate_chars(raw_line.trim_end_matches('\r'), 100),
    }
}

fn match_ts_node(node: Node<'_>, source: &str) -> Option<(&'static str, String, bool)> {
    match node.kind() {
        "function_declaration" | "generator_function_declaration" => {
            let name = node.child_by_field_name("name")?;
            Some(("fn", node_text(name, source).to_string(), false))
        }
        "method_definition" => {
            let name = node.child_by_field_name("name")?;
            Some(("method", node_text(name, source).to_string(), false))
        }
        "class_declaration" | "abstract_class_declaration" => {
            let name = node.child_by_field_name("name")?;
            Some(("class", node_text(name, source).to_string(), true))
        }
        "interface_declaration" => {
            let name = node.child_by_field_name("name")?;
            Some(("interface", node_text(name, source).to_string(), true))
        }
        "type_alias_declaration" => {
            let name = node.child_by_field_name("name")?;
            Some(("type", node_text(name, source).to_string(), false))
        }
        "enum_declaration" => {
            let name = node.child_by_field_name("name")?;
            Some(("enum", node_text(name, source).to_string(), true))
        }
        "variable_declarator" => {
            let val = node.child_by_field_name("value")?;
            if matches!(val.kind(), "arrow_function" | "function_expression" | "function") {
                let name = node.child_by_field_name("name")?;
                return Some(("fn", node_text(name, source).to_string(), false));
            }
            None
        }
        _ => None,
    }
}

fn match_rust_node(node: Node<'_>, source: &str) -> Option<(&'static str, String, bool)> {
    match node.kind() {
        "function_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("fn", node_text(name, source).to_string(), false))
        }
        "struct_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("struct", node_text(name, source).to_string(), true))
        }
        "enum_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("enum", node_text(name, source).to_string(), true))
        }
        "trait_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("trait", node_text(name, source).to_string(), true))
        }
        "impl_item" => {
            let ty = node.child_by_field_name("type")?;
            let ty_text = node_text(ty, source).trim();
            let label = if let Some(tr) = node.child_by_field_name("trait") {
                format!("{} for {ty_text}", node_text(tr, source).trim())
            } else {
                ty_text.to_string()
            };
            Some(("impl", label, true))
        }
        "type_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("type", node_text(name, source).to_string(), false))
        }
        "mod_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("mod", node_text(name, source).to_string(), true))
        }
        "const_item" | "static_item" => {
            let name = node.child_by_field_name("name")?;
            Some(("const", node_text(name, source).to_string(), false))
        }
        _ => None,
    }
}

fn match_python_node(node: Node<'_>, source: &str) -> Option<(&'static str, String, bool)> {
    match node.kind() {
        "function_definition" => {
            let name = node.child_by_field_name("name")?;
            Some(("def", node_text(name, source).to_string(), false))
        }
        "class_definition" => {
            let name = node.child_by_field_name("name")?;
            Some(("class", node_text(name, source).to_string(), true))
        }
        _ => None,
    }
}

fn walk_symbols(
    lang_name: &str,
    node: Node<'_>,
    source: &str,
    lines: &[&str],
    depth: usize,
    max_depth: usize,
    out: &mut Vec<SymbolInfo>,
) {
    let matched = match lang_name {
        "ts" | "tsx" => match_ts_node(node, source),
        "rust" => match_rust_node(node, source),
        "python" => match_python_node(node, source),
        _ => None,
    };

    let mut next_depth = depth;
    if let Some((kind, name, is_container)) = matched {
        if depth < max_depth {
            out.push(make_symbol(kind, name, node, depth, lines));
        }
        if is_container {
            next_depth = depth + 1;
            if next_depth >= max_depth {
                return;
            }
        } else {
            return;
        }
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        walk_symbols(lang_name, child, source, lines, next_depth, max_depth, out);
    }
}

fn extract_symbols(lang_name: &str, tree: &Tree, source: &str, max_depth: usize) -> Vec<SymbolInfo> {
    let lines: Vec<&str> = source.split('\n').collect();
    let mut out = Vec::new();
    walk_symbols(lang_name, tree.root_node(), source, &lines, 0, max_depth, &mut out);
    out
}

pub fn run_outline(args: &Value) -> Result<String, String> {
    let rel_arg = args
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Missing required argument: path".to_string())?;
    let max_depth = args
        .get("maxDepth")
        .and_then(Value::as_u64)
        .unwrap_or(2)
        .clamp(1, 4) as usize;
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;
    let target = safe_join(&base, rel_arg)?;
    if !target.is_file() {
        return Err(format!("File not found: {rel_arg}"));
    }
    let (lang_name, lang) = language_for_path(&target)
        .ok_or_else(|| format!("Unsupported language for AST outline: {rel_arg}"))?;

    let bytes = fs::read(&target).map_err(|e| format!("Failed to read file: {e}"))?;
    if is_binary(&bytes) {
        return Err(format!("Refusing to parse binary file: {rel_arg}"));
    }
    let hash8 = blake3::hash(&bytes).to_hex().as_str()[..8].to_string();
    let source = String::from_utf8_lossy(&bytes);
    let total_lines = source.lines().count();
    let tree = parse_with_lang(lang, &source)?;

    let mut err_count = 0usize;
    let mut err_samples = Vec::new();
    collect_errors(tree.root_node(), &mut err_count, &mut err_samples);

    let symbols = extract_symbols(lang_name, &tree, &source, max_depth);
    let rel = rel_display(&base, &target);
    let header = format!(
        "{rel} lang:{lang_name} blake3:{hash8} lines:{total_lines} symbols:{} syntaxErrors:{err_count}",
        symbols.len()
    );
    let mut out = vec![header];
    let mut out_bytes = out[0].len() + 1;

    for sym in symbols {
        let indent = "  ".repeat(sym.depth);
        let line = format!(
            "{indent}{}-{} [{}] {} | {}|{}",
            sym.start_line, sym.end_line, sym.kind, sym.name, sym.anchor, sym.sig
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

pub fn run_symbol(args: &Value) -> Result<String, String> {
    let name_arg = args
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing required argument: name".to_string())?;
    let exact = args.get("exact").and_then(Value::as_bool).unwrap_or(false);
    let kind_filter = args
        .get("kind")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let max_results = args
        .get("maxResults")
        .and_then(Value::as_u64)
        .unwrap_or(30)
        .clamp(1, 100) as usize;
    let base = resolve_base(args.get("cwd").and_then(Value::as_str))?;

    let mut walker = WalkBuilder::new(&base);
    walker.require_git(false);
    if let Some(globs) = args.get("glob").and_then(Value::as_array) {
        let mut ov = OverrideBuilder::new(&base);
        for g in globs.iter().filter_map(Value::as_str) {
            ov.add(g).map_err(|e| format!("Invalid glob '{g}': {e}"))?;
        }
        let built = ov.build().map_err(|e| format!("Failed to build globs: {e}"))?;
        walker.overrides(built);
    }

    let needle_lower = name_arg.to_ascii_lowercase();
    let mut results = Vec::new();
    let mut out_bytes = 0usize;
    let mut truncated = false;

    for entry in walker.build().flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let path = entry.path();
        let Some((lang_name, lang)) = language_for_path(path) else {
            continue;
        };
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        if is_binary(&bytes) {
            continue;
        }
        let source = String::from_utf8_lossy(&bytes);
        if !source.to_ascii_lowercase().contains(&needle_lower) {
            continue;
        }
        let Ok(tree) = parse_with_lang(lang, &source) else {
            continue;
        };
        let rel = rel_display(&base, path);
        let symbols = extract_symbols(lang_name, &tree, &source, 4);
        for sym in symbols {
            if let Some(ref kf) = kind_filter
                && sym.kind != kf.as_str()
            {
                continue;
            }
            let matched = if exact {
                sym.name == name_arg
            } else {
                sym.name.to_ascii_lowercase().contains(&needle_lower)
            };
            if !matched {
                continue;
            }
            let line = format!(
                "{rel}:{}-{} [{}] {} | {}|{}",
                sym.start_line, sym.end_line, sym.kind, sym.name, sym.anchor, sym.sig
            );
            if out_bytes + line.len() + 1 > MAX_OUT || results.len() >= max_results {
                truncated = true;
                break;
            }
            out_bytes += line.len() + 1;
            results.push(line);
        }
        if truncated {
            break;
        }
    }

    if results.is_empty() {
        return Ok(format!("No symbols found matching '{name_arg}'"));
    }
    if truncated {
        results.push("-- truncated".into());
    }
    Ok(results.join("\n"))
}
