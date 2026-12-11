# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-11

### 💥 Breaking Changes

- Deleted source/public module: src/engine/.42506067e574df0f0.tmp.

### ✨ Added

- Added new module/feature file: src/setup/agentSetup.ts.
- Added new public export `listBackups` in src/engine/rollback.ts.
- Added new public export `BackupArchiveInfo` in src/types.ts.

## [2.0.0] - 2026-11-29

### 💥 Breaking Changes

- Removed or renamed public export `createBackupArchive` in src/engine/apply.ts.

### ✨ Added

- Added new module/feature file: src/engine/.42506067e574df0f0.tmp.
- Added new module/feature file: src/engine/rollback.ts.
- Added new module/feature file: src/engine/verify.ts.
- Added new module/feature file: src/mcp/server.ts.
- Added new module/feature file: src/parsers/mixed.ts.
- Added new module/feature file: src/tui/interactive.ts.
- Added new module/feature file: src/utils/clipboard.ts.
- Added new module/feature file: src/utils/config.ts.
- Added new module/feature file: src/utils/promptSpec.ts.
- Added new public export `runGitCommitDiff` in src/engine/checkRunner.ts.

## [1.1.0] - 2026-11-29

### Added

- Interactive terminal UI integrated with `@rilaptra/tui` (`--tui` review mode, interactive home launcher, and `--notify` OS toast notifications).
- Built-in zero-dependency MCP server (`rpatch --mcp` / `rpatch mcp`) exposing bulk patch, dry-run, diagnostics skeleton, undo, git diff, and protocol guide tools.
- Mixed-format patch parser (`parseAnyPatches`) allowing `SEARCH/REPLACE` and Git Unified Diff blocks in the same input, plus automatic `// sha256:` header lock extraction.
- File `RENAME` / `MOVE` support (`>>>>>>> RENAME new/path`, `--- old -> new`, and git `rename from`/`rename to`).
- Instant rollback (`rpatch undo` / `--restore`) powered by `.rpatch-manifest.json` inside `Bun.Archive` backups, plus `--reverse` patch inversion.
- Closed-loop verification pipeline (`--verify` + `--rollback-on-fail`) with automatic rollback and fresh `recoverySkeleton` generation.
- Cross-platform clipboard integration (`--clipboard` / `-c` and `--copy`) and `--prompt` spec generator.
- Polyglot diagnostics parsing for `bun test`, Python (`ruff`, `mypy`, `pyright`), and C# (`dotnet`).
- Protected path guardrails (`.rpatchrc.json` / `package.json#rpatch` + `Bun.Glob`) and git helpers (`--stage`, `--from-commit`).
- Browser Review UI v2 with Side-by-Side toggle, keyboard shortcuts, word-level diff highlights, and inline hunk editing.

## [1.0.0] - 2026-11-29

### Added

- Initial standalone release of `@rilaptra/patch` (`rpatch` CLI & library) migrated from `diffReplacer`.
- Zero-dependency Bun-first (`>=1.4.5`) architecture with full TypeScript definitions.
- Auto-detection and parsing for `SEARCH/REPLACE` blocks, git unified diffs, and `tsc`/`biome` diagnostics.
- Markdown code-block extraction via `Bun.markdown.render` for full LLM responses containing prose.
- Native `Bun.stripANSI`, `Bun.color`, `Bun.enableANSIColors`, `Bun.wrapAnsi`, and `Bun.stringWidth` terminal rendering.
- Optimistic concurrency via `Bun.SHA256` (`fileHash`, `afterHash`, and `--expected-hash`).
- Actionable `nearestMatch` error recovery hints in `--agent` / `--json` / `--jsonl` output.
- Streaming NDJSON event mode (`--jsonl`) compatible with `Bun.JSONL`.
- Built-in `--from-check` (`auto`, `bun`, `tsc`, `biome`) and `--from-git` runners via `Bun.which` + `Bun.spawnSync`.
- Optional pre-apply `.tar.gz` snapshot backups via `--backup` using `Bun.Archive`.
- Self-contained browser Review UI via `Bun.serve()` with embedded HTML and `Bun.openInEditor()` integration (`POST /api/open`).

[1.1.0]: https://github.com/Rilaptra/patch/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Rilaptra/patch/releases/tag/v1.0.0
