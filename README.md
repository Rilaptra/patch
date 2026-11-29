# @rilaptra/patch (`rpatch`)

Bun-first (`>=1.4.5`) bulk patch engine, MCP server, polyglot diagnostics skeleton generator, lightweight `@rilaptra/tui` terminal reviewer, and browser Review UI built for humans and AI agents.

## Features

- **Auto-Detected Formats**
  - `SEARCH/REPLACE` blocks (modify, create, delete, `>>>>>>> RENAME`)
  - Git unified diffs (`--- a/...`, `+++ b/...`, `@@ ... @@`, `rename from`/`rename to`)
  - **Mixed-format support**: mix `SEARCH/REPLACE` and Unified Diff in a single AI reply without marker collisions
  - Full LLM Markdown responses (fenced blocks extracted natively via `Bun.markdown.render`)
  - **Polyglot Diagnostics -> Skeleton**: `bun check`, `tsc`, `biome`, `bun test`, Python (`ruff`, `mypy`, `pyright`), and C# (`dotnet`)
- **AI-Agent Native**
  - **Built-in MCP Server (`rpatch mcp` / `--mcp`)**: zero-dep JSON-RPC stdio server for Claude Code, Cursor, Antigravity, and local agents
  - `--agent` preset: headless, `--atomic` all-or-nothing writes, structured JSON output
  - `--jsonl`: streaming NDJSON event output compatible with `Bun.JSONL`
  - **Closed-Loop Verification (`--verify` + `--rollback-on-fail`)**: runs typecheck/tests after apply, auto-restores backup on failure, and returns a fresh `recoverySkeleton`
  - **Optimistic Concurrency (`Bun.SHA256`)**: auto-validates `// sha256:` comments and `--expected-hash` before modifying disk
  - **Protected Path Guardrails**: blocks `.env`, lockfiles, and custom `.rpatchrc.json` globs unless `--allow-protected` is passed
  - **Self-Healing Error Recovery**: failed `SEARCH` blocks include `nearestMatch` (line number, similarity score, and snippet)
- **Dual Interactive UX (Low-RAM Friendly)**
  - **Default Terminal TUI (`@rilaptra/tui`)**: interactive launcher + hunk inspector/toggler directly in your terminal without launching a heavy browser
  - **Browser Review UI v2 (`--ui`)**: side-by-side vs unified toggle, word-level diff highlights, keyboard shortcuts (`j`/`k`/`Space`/`v`/`Enter`/`Esc`), inline hunk editing, and `Bun.openInEditor()`
  - **Instant Rollback & Clipboard**: `rpatch undo` restores `Bun.Archive` manifest backups, `rpatch -c` reads directly from clipboard, `--copy` copies skeletons to clipboard, `--notify` triggers OS toast notifications

## Install

```bash
bun add -g @rilaptra/patch
# or project-local
bun add -d @rilaptra/patch
```

## CLI Usage

```bash
# Launch interactive @rilaptra/tui home menu
rpatch

# Review & apply a patch directly in terminal TUI (low RAM) or browser UI v2
rpatch patch.md
rpatch patch.md --ui

# Apply directly from OS clipboard (web AI copy-paste workflow)
rpatch -c

# Headless AI agent: atomic apply + backup + verify + auto-rollback + git stage
cat patch.md | rpatch - --agent --verify=auto --rollback-on-fail --stage

# Instant rollback from latest backup archive, or invert a patch
rpatch undo
rpatch patch.md --reverse --yes

# Dry-run preview with SHA-256 hashes and NDJSON streaming
rpatch patch.md --dry-run --jsonl

# Run checker (bun/tsc/biome/test/ruff/mypy/pyright/dotnet) & copy skeleton to clipboard
rpatch --from-check=auto --copy

# Start built-in Model Context Protocol (MCP) server over stdio
rpatch mcp

# Print compact AI prompt specification (great for @rilaptra/digester / prompter)
rpatch prompt --copy

# Review unstaged git diff or a specific git commit
rpatch --from-git
rpatch --from-commit=HEAD --ui
```

## Supported Patch Formats

### 1. SEARCH/REPLACE

```text
--- src/example.ts
<<<<<<< SEARCH
export const value = 1;
=======
export const value = 2;
>>>>>>> REPLACE
```

- Empty `SEARCH` creates a new file.
- `>>>>>>> DELETE` removes a file.

### 2. Git Unified Diff

Standard `git diff` / `--- a/path` / `+++ b/path` / `@@ ... @@` hunks, including `/dev/null` creates and deletes.

### 3. Diagnostics -> Skeleton

Pipe `bun check`, `tsc`, or `biome check` output (or pass `--from-check`) to emit unique-context `SEARCH/REPLACE` skeletons annotated with each file's SHA-256 hash.

## Programmatic API

```ts
import {
  applyPatches,
  buildSkeleton,
  createBackupArchive,
  detectFormat,
  parseDiagnostics,
  parseSearchReplace,
  parseUnified,
  preprocessMarkdownInput,
} from "@rilaptra/patch";

const text = preprocessMarkdownInput(rawInput);
const format = detectFormat(text);
if (format === "search-replace") {
  const { patches } = parseSearchReplace(text.split("\n"));
  const results = applyPatches(patches, {
    write: true,
    approved: null,
    baseDir: process.cwd(),
  });
  console.log(results);
}
```

## Development

```bash
bun install
bun run format:check
bun run typecheck
bun test --parallel
bun run build
bun run compile
```

## License

MIT © Rilaptra
