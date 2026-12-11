# rpatch Global Workflow & Quota Rules

Use the `rpatch` MCP server by default across all projects for multi-file edits, refactors, file renames/deletes, and fixing compiler/linter/test errors.

## When to Use `rpatch` vs Native Single-File Edit

- **Use `rpatch` (`apply_patch`)**: editing **2+ files**, multi-hunk edits in a large file, any `create`/`rename`/`delete` combo, or fixing diagnostics.
- **Use native edit**: trivial isolated 1-file edit that needs no verification or backup.

## Quota-Saving Rules (Follow Strictly)

1. **1-Call Batching**: Combine all related edits into **ONE** `apply_patch` call. Do **NOT** call `dry_run_patch` before `apply_patch` unless the user explicitly asks for a preview — `atomic: true` (default) already previews in memory and aborts with zero disk writes + `nearestMatch` hints on error.
2. **Inline Verification**: Pass `verify` (`"auto"`, `"test"`, `"tsc"`, `"biome"`, `"ruff"`, `"mypy"`, `"pyright"`, `"dotnet"`) and `rollbackOnFail: true` inside `apply_patch` instead of running separate verify shell turns.
3. **2-Call Diagnostics Autofix**: Call `diagnostics_skeleton` once -> keep `---`, `// sha256:`, and `SEARCH` verbatim, edit only `REPLACE` -> call `apply_patch(..., verify, rollbackOnFail: true)`.
4. **Always Pass `cwd`**: Set `cwd` to the active workspace root path on every `rpatch` MCP call.
5. **No Redundant Guide Lookups**: Use this inline protocol directly (do not call `get_patch_format_guide`):
   - Modify: `--- rel/path.ts` + optional `// sha256: <hex>` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`
   - Create: leave `SEARCH` empty
   - Delete: `--- rel/path.ts` + `>>>>>>> DELETE`
   - Rename: `--- old/path.ts` + `>>>>>>> RENAME new/path.ts`
   - Literal markers in content (e.g. README/tests): use Git Unified Diff (`--- a/...`, `+++ b/...`, `@@ ... @@`); mixed format is supported in one payload.
