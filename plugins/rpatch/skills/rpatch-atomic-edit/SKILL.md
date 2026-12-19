---
name: rpatch-atomic-edit
description: >-
  Apply multi-file refactors, combined create/modify/rename/delete operations, or
  SHA-256 locked edits in a single atomic MCP call. Use when editing 2+ files or
  making risky cross-file changes to save tool calls and guarantee all-or-nothing writes.
---

# rpatch Atomic Edit

## Procedure

1. **Optional hash lock**: Call `get_file_hashes` once only if files may have changed or you need `// sha256:` locks.
2. **Compose one unified patch**:
   - Default to `SEARCH/REPLACE` (`--- rel/path`, `<<<<<<< SEARCH`, `=======`, `>>>>>>> REPLACE`).
   - Use `>>>>>>> DELETE` and `>>>>>>> RENAME new/path` when removing or moving files.
   - Use Unified Diff (or Mixed format) for files containing literal `<<<<<<< SEARCH` markers.
   - Never use placeholders like `// ... existing code`. See [patch-protocol.md](./references/patch-protocol.md) only if you need edge-case syntax.
3. **Apply in 1 call**: Call `apply_patch` with `cwd`, `atomic: true`, `backup: true`, and `verify` + `rollbackOnFail: true` when a checker applies. Skip `dry_run_patch` unless preview-only was requested.
4. **Self-heal on error**: If a block fails, use `nearestMatch.line` and `nearestMatch.snippet` from the response to fix the `SEARCH` block without re-reading the whole file.

## Native Rust Fast Path (`rpatch-native`)

- **Locate & read**: Use `code_query`, `code_outline`, `code_symbol`, and `code_read` (returns `blake3` + `<line>|<2hex>|` hashline anchors).
- **Atomic edit**: Call `rpatch_tx` with hashline-anchored `ops` (`edit`/`create`/`delete`/`rename`); Tree-sitter syntax-regression preflight (`strictSyntax: true`) aborts with 0 disk writes on new syntax errors and records a durable `txId`.
- **Verify**: Call `workspace_verify` (allowlisted checks) or `run_bounded` (no-profile shell, timeout, bounded output).
