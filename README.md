# @rilaptra/patch (`rpatch`)

Zero-dependency, Bun-first (`>=1.4.5`) bulk patch engine, diagnostics skeleton generator, and interactive browser Review UI built for humans and AI agents.

## Features

- **Auto-Detected Formats**
  - `SEARCH/REPLACE` blocks (modify, create, delete)
  - Git unified diffs (`--- a/...`, `+++ b/...`, `@@ ... @@`)
  - Full LLM Markdown responses (fenced blocks extracted natively via `Bun.markdown.render`)
  - TypeScript (`tsc` / `bun check`) and Biome diagnostics -> generates editable `SEARCH/REPLACE` skeletons
- **AI-Agent Native**
  - `--agent` preset: headless, `--atomic` all-or-nothing writes, structured JSON output
  - `--jsonl`: streaming NDJSON event output compatible with `Bun.JSONL`
  - **Optimistic Concurrency (`Bun.SHA256`)**: returns `fileHash` & `afterHash` and validates `--expected-hash` before modifying disk
  - **Self-Healing Error Recovery**: failed `SEARCH` blocks include `nearestMatch` (line number, similarity score, and snippet)
- **Bun v1.4.5+ Built-ins Everywhere**
  - `Bun.stripANSI`, `Bun.color`, `Bun.enableANSIColors`, `Bun.wrapAnsi`, `Bun.stringWidth`
  - `Bun.Archive` pre-apply `.tar.gz` backups (`--backup`)
  - `Bun.which` + `Bun.spawnSync` built-in `--from-check` and `--from-git` runners
  - `Bun.serve()` + `Bun.openInEditor()` interactive browser Review UI (self-contained single-file bundle)

## Install

```bash
bun add -g @rilaptra/patch
# or project-local
bun add -d @rilaptra/patch
```

## CLI Usage

```bash
# Review & apply a patch interactively in your browser
rpatch patch.md

# Pipe an AI patch directly in headless agent mode (atomic + JSON)
cat patch.md | rpatch - --agent

# Dry-run preview with SHA-256 hashes and NDJSON streaming
rpatch patch.md --dry-run --jsonl

# Optimistic concurrency guard + .tar.gz backup before writing
rpatch patch.md --agent --expected-hash=src/app.ts:<sha256> --backup

# Generate an editable SEARCH/REPLACE skeleton directly from typecheck/lint
rpatch --from-check --out=fix.patch.md

# Review unstaged git diff in the browser UI
rpatch --from-git --ui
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
