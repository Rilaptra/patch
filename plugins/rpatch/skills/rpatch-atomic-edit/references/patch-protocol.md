# rpatch (@rilaptra/patch) Patch Protocol

Output code edits directly in rpatch format so they can be applied atomically in one pass.

## 1. Default Format: SEARCH/REPLACE

- Header: `--- relative/posix/path.ts` (no leading `./`)
- Optional optimistic lock: `// sha256: <64-hex-sha256>` right below the header
- Modify:
  ```text
  --- path/to/file.ts
  <<<<<<< SEARCH
  exact verbatim lines with unique surrounding context
  =======
  exact replacement lines
  >>>>>>> REPLACE
  ```
- Create new file (leave SEARCH empty):
  ```text
  --- path/to/new.ts
  <<<<<<< SEARCH
  =======
  full file contents
  >>>>>>> REPLACE
  ```
- Delete file:
  ```text
  --- path/to/old.ts
  >>>>>>> DELETE
  ```
- Rename / Move file:
  ```text
  --- old/path.ts
  >>>>>>> RENAME new/path.ts
  ```

## 2. Unified Diff & Mixed Format

- If a file's content contains literal SEARCH/REPLACE markers (e.g. README.md or parser tests),
  use standard Git Unified Diff (`--- /dev/null` / `+++ b/path` / `@@ -0,0 +1,N @@` or `--- a/path` / `+++ b/path`).
- rpatch supports both pure Unified Diff and mixed SEARCH/REPLACE + Unified Diff in one input.

## 3. Strict Rules

- ZERO placeholders (`// ... existing code` is forbidden).
- Include enough unique context in SEARCH to pass `rpatch --exact`.
- For `rpatch --from-check` skeletons, keep every SEARCH block 100% verbatim and edit only REPLACE.
- On `rpatch --agent` failure, use `nearestMatch.line` and `nearestMatch.snippet` to self-heal.
