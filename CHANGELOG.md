# Changelog

All notable changes to `@rilaptra/patch` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.0.0]: https://github.com/Rilaptra/patch/releases/tag/v1.0.0
