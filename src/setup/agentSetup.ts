import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RPATCH_PROMPT_SPEC } from "../utils/promptSpec.js";

export type SetupTarget = "antigravity" | "claude" | "cursor" | "all";
export type SetupLaunchMode = "auto" | "dev" | "bunx";

export interface McpLaunchConfig {
  command: string;
  args: string[];
  note?: string;
}

export interface AgentSetupOptions {
  target?: SetupTarget;
  local?: boolean;
  mode?: SetupLaunchMode;
  uninstall?: boolean;
  dryRun?: boolean;
  cwd?: string;
  cliPath?: string;
  homeDir?: string;
  nativeBinPath?: string | null;
}

export interface AgentSetupResult {
  ok: boolean;
  target: SetupTarget;
  local: boolean;
  uninstall: boolean;
  dryRun: boolean;
  mcp: McpLaunchConfig;
  written: string[];
  removed: string[];
  notes: string[];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function getPackageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const rel of ["../package.json", "../../package.json"]) {
      const candidate = resolve(here, rel);
      if (existsSync(candidate)) {
        const pkg = JSON.parse(readFileSync(candidate, "utf-8")) as {
          name?: string;
          version?: string;
        };
        if (pkg.name === "@rilaptra/patch" && pkg.version) {
          return pkg.version;
        }
      }
    }
  } catch {
    // Fallback below
  }
  return "2.0.1";
}

function resolveDefaultCliPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const distCli = resolve(here, "../cli.js");
  if (existsSync(distCli)) return toPosix(distCli);
  const srcCli = resolve(here, "../cli.ts");
  if (existsSync(srcCli)) return toPosix(srcCli);
  return toPosix(resolve(process.cwd(), "src/cli.ts"));
}

export function resolveNativeBinaryPath(opts?: {
  nativeBinPath?: string | null;
  cwd?: string;
}): string | null {
  if (opts?.nativeBinPath === null) return null;
  if (typeof opts?.nativeBinPath === "string" && opts.nativeBinPath.trim()) {
    return opts.nativeBinPath.trim();
  }
  if (Bun.which("rpatch-native")) return "rpatch-native";
  const binName =
    process.platform === "win32" ? "rpatch-native.exe" : "rpatch-native";
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../native/target/release", binName),
    resolve(here, "../native/target/release", binName),
    ...(opts?.cwd ? [resolve(opts.cwd, "native/target/release", binName)] : []),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveMcpLaunchConfig(opts?: {
  mode?: SetupLaunchMode;
  cliPath?: string;
}): McpLaunchConfig {
  const mode = opts?.mode ?? "auto";
  const cliPath = toPosix(opts?.cliPath ?? resolveDefaultCliPath());

  if (mode === "dev") {
    return {
      command: "bun",
      args: ["run", cliPath, "mcp"],
    };
  }
  if (mode === "bunx") {
    return {
      command: "bunx",
      args: ["@rilaptra/patch", "mcp"],
    };
  }

  const globalBin = Bun.which("rpatch");
  if (globalBin) {
    return {
      command: "rpatch",
      args: ["mcp"],
    };
  }

  return {
    command: "bun",
    args: ["run", cliPath, "mcp"],
    note: "`rpatch` was not found on PATH; configured `bun run <cli> mcp`. Run `bun add -g @rilaptra/patch` (or `bun link`) for portable `rpatch mcp`.",
  };
}

const AGENTS_RULES_MD = `# rpatch Global Workflow & Quota Rules

Use the \`rpatch\` MCP server by default across all projects for multi-file edits, refactors, file renames/deletes, and fixing compiler/linter/test errors.

## When to Use \`rpatch\` vs Native Single-File Edit
- **Use \`rpatch\` (\`apply_patch\`)**: editing **2+ files**, multi-hunk edits in a large file, any \`create\`/\`rename\`/\`delete\` combo, or fixing diagnostics.
- **Use native edit**: trivial isolated 1-file edit that needs no verification or backup.

## Quota-Saving Rules (Follow Strictly)
1. **1-Call Batching**: Combine all related edits into **ONE** \`apply_patch\` call. Do **NOT** call \`dry_run_patch\` before \`apply_patch\` unless the user explicitly asks for a preview — \`atomic: true\` (default) already previews in memory and aborts with zero disk writes + \`nearestMatch\` hints on error.
2. **Inline Verification**: Pass \`verify\` (\`"auto"\`, \`"test"\`, \`"tsc"\`, \`"biome"\`, \`"ruff"\`, \`"mypy"\`, \`"pyright"\`, \`"dotnet"\`) and \`rollbackOnFail: true\` inside \`apply_patch\` instead of running separate verify shell turns.
3. **2-Call Diagnostics Autofix**: Call \`diagnostics_skeleton\` once -> keep \`---\`, \`// sha256:\`, and \`SEARCH\` verbatim, edit only \`REPLACE\` -> call \`apply_patch(..., verify, rollbackOnFail: true)\`.
4. **Always Pass \`cwd\`**: Set \`cwd\` to the active workspace root path on every \`rpatch\` MCP call.
5. **No Redundant Guide Lookups**: Use this inline protocol directly (do not call \`get_patch_format_guide\`):
   - Modify: \`--- rel/path.ts\` + optional \`// sha256: <hex>\` + \`<<<<<<< SEARCH\` / \`=======\` / \`>>>>>>> REPLACE\`
   - Create: leave \`SEARCH\` empty
   - Delete: \`--- rel/path.ts\` + \`>>>>>>> DELETE\`
   - Rename: \`--- old/path.ts\` + \`>>>>>>> RENAME new/path.ts\`
   - Literal markers in content (e.g. README/tests): use Git Unified Diff (\`--- a/...\`, \`+++ b/...\`, \`@@ ... @@\`); mixed format is supported in one payload.

## \`rpatch-native\` Rust MCP Tools (10 Tools)

Prefer \`rpatch-native\` for fast, bounded, deterministic operations:
- Search & Read: \`code_query\`, \`code_read\` (blake3 + per-line hashline anchors), \`code_outline\` (TS/JS/Rust/Python AST), \`code_symbol\` (cross-workspace definitions).
- Edit & Undo: \`rpatch_tx\` (hashline-anchored atomic edits + syntax-regression preflight + \`txId\` receipt), \`rpatch_receipts\`, \`rpatch_undo\` (durable \`redb\` rollback with conflict detection).
- Verify & Ship: \`workspace_verify\` (allowlisted checks), \`run_bounded\` (no-profile shell + timeout + ANSI strip), \`ship_plan\` (deterministic SemVer & git blocker plan).

## Personal Workflow & Safety Guardrails

- **Auto-Commit & Push (\`main\`)**: In repos using \`rpatch\`/\`rship\`, once verification passes, automatically commit (Conventional Commits) and push to \`main\` (never \`master\`, never force-push) unless the user asks not to.
- **Quota Guardrail (\`<= 5%\`)**: Stop immediately and report if any \`[quota]\` warning shows \`<= 5%\` remaining. Prefer \`rpatch-native\` (\`run_bounded\`, \`code_query\`, \`code_read\`, \`rpatch_tx\`, \`workspace_verify\`) to minimize token overhead, and never start \`/swarm\` unless explicitly requested.
- **Windows Native Rebuild & Portable Templates**: If \`rpatch-native.exe\` is locked by a running MCP server during \`cargo build --release\`, rename it to \`rpatch-native.old.<ts>.exe\` first. Keep committed \`plugins/rpatch/{mcp_config,hooks}.json\` portable (\`rpatch-native\`); use absolute paths only in \`~/.gemini/config/plugins/rpatch/\`.
`;

const SKILL_ATOMIC_EDIT = `---
name: rpatch-atomic-edit
description: >-
  Apply multi-file refactors, combined create/modify/rename/delete operations, or
  SHA-256 locked edits in a single atomic MCP call. Use when editing 2+ files or
  making risky cross-file changes to save tool calls and guarantee all-or-nothing writes.
---

# rpatch Atomic Edit

## Procedure
1. **Optional hash lock**: Call \`get_file_hashes\` once only if files may have changed or you need \`// sha256:\` locks.
2. **Compose one unified patch**:
   - Default to \`SEARCH/REPLACE\` (\`--- rel/path\`, \`<<<<<<< SEARCH\`, \`=======\`, \`>>>>>>> REPLACE\`).
   - Use \`>>>>>>> DELETE\` and \`>>>>>>> RENAME new/path\` when removing or moving files.
   - Use Unified Diff (or Mixed format) for files containing literal \`<<<<<<< SEARCH\` markers.
   - Never use placeholders like \`// ... existing code\`. See [patch-protocol.md](./references/patch-protocol.md) only if you need edge-case syntax.
3. **Apply in 1 call**: Call \`apply_patch\` with \`cwd\`, \`atomic: true\`, \`backup: true\`, and \`verify\` + \`rollbackOnFail: true\` when a checker applies. Skip \`dry_run_patch\` unless preview-only was requested.
4. **Self-heal on error**: If a block fails, use \`nearestMatch.line\` and \`nearestMatch.snippet\` from the response to fix the \`SEARCH\` block without re-reading the whole file.

## Native Rust Fast Path (\`rpatch-native\`)
- **Locate & read**: Use \`code_query\`, \`code_outline\`, \`code_symbol\`, and \`code_read\` (returns \`blake3\` + \`<line>|<2hex>|\` hashline anchors).
- **Atomic edit**: Call \`rpatch_tx\` with hashline-anchored \`ops\` (\`edit\`/\`create\`/\`delete\`/\`rename\`); Tree-sitter syntax-regression preflight (\`strictSyntax: true\`) aborts with 0 disk writes on new syntax errors and records a durable \`txId\`.
- **Verify**: Call \`workspace_verify\` (allowlisted checks) or \`run_bounded\` (no-profile shell, timeout, bounded output).
`;

const SKILL_PATCH_PROTOCOL_REF = RPATCH_PROMPT_SPEC;

const SKILL_DIAGNOSTICS_AUTOFIX = `---
name: rpatch-diagnostics-autofix
description: >-
  Fix TypeScript, Bun, Biome, bun test, Python (ruff/mypy/pyright), or C# (dotnet)
  errors in a closed 2-call loop using rpatch diagnostics_skeleton and apply_patch.
  Use when fixing lint, typecheck, build, or test failures.
---

# rpatch Diagnostics Autofix

## Procedure
1. **Generate skeleton (1 call)**: Call \`diagnostics_skeleton\` with \`cwd\`, \`tool\` (\`auto|bun|tsc|biome|test|ruff|mypy|pyright|dotnet\`) or \`diagnosticsText\`, and \`maxBlocks: 20\` if errors may be large.
2. **Edit only REPLACE**: Keep \`--- path\`, \`// sha256: ...\`, and every \`<<<<<<< SEARCH\` block 100% verbatim. Modify only the lines between \`=======\` and \`>>>>>>> REPLACE\`.
3. **Apply & verify (1 call)**: Call \`apply_patch\` with \`cwd\`, \`atomic: true\`, \`verify: "<tool>"\`, and \`rollbackOnFail: true\`.
4. **Iterate if needed**: If \`verification.ok\` is false, use \`verification.recoverySkeleton\` directly for the next patch (max 3 cycles before asking the user).
`;

const SKILL_SAFE_ROLLBACK = `---
name: rpatch-safe-rollback
description: >-
  Inspect rpatch .tar.gz backup archives, restore previous file states with undo_patch,
  or safely invert a git commit diff. Use when reverting changes or recovering from a bad edit.
---

# rpatch Safe Rollback

## Procedure
1. **Restore from rpatch backup**:
   - Call \`list_backups\` with \`cwd\` to inspect available \`.rpatch-backup-*.tar.gz\` archives and their \`.rpatch-manifest.json\` (\`modified\`, \`created\`, \`deleted\`, \`renamed\`).
   - Call \`undo_patch\` with \`cwd\` (and \`archivePath\` if restoring an older snapshot).
2. **Invert a commit or patch without backup**:
   - Call \`get_git_diff\` with \`cwd\` and \`commit\` (or \`staged: true\`).
   - Call \`apply_patch\` with \`reverse: true\`, \`backup: true\`, \`atomic: true\`, and \`verify: "auto"\`.

## Native Durable Rollback (\`rpatch-native\`)
- Call \`rpatch_receipts\` to list recent \`rpatch_tx\` transactions stored in \`%LOCALAPPDATA%\\rpatch-native\\receipts.redb\`.
- Call \`rpatch_undo\` with \`txId: "latest"\` (or a specific \`txId\`) to reverse the transaction cleanly with conflict detection (\`force: true\` to override).
`;

const SKILL_REVIEW_WORKFLOW = `---
name: rpatch-review-workflow
description: >-
  Prepare patches for human-in-the-loop review via rpatch Terminal TUI, Browser
  Review UI v2, or OS clipboard workflows. Use when the user asks to review diffs
  interactively before applying or wants clipboard-based patching.
---

# rpatch Review Workflow

## Procedure
1. Validate the patch with \`dry_run_patch\` (\`cwd\`, \`patch\`) so all blocks match cleanly.
2. Write the patch to a file (e.g. \`patch.md\`) or inform the user of the exact command:
   - **Low-RAM Terminal TUI**: \`rpatch patch.md\` (or \`rpatch --from-git\`)
   - **Browser Review UI v2**: \`rpatch patch.md --ui\` (or \`rpatch --from-commit=HEAD --ui\`)
   - **Clipboard**: \`rpatch -c\` (apply from clipboard) or \`rpatch --from-check=auto --copy\`
`;

export function buildRpatchPluginFiles(
  mcp: McpLaunchConfig,
  version = getPackageVersion(),
  nativeBinPath: string | null = null,
): Record<string, string> {
  const pluginJson = {
    name: "rpatch",
    displayName: "rpatch (@rilaptra/patch)",
    version,
    description:
      "Zero-dependency atomic bulk patch engine, polyglot diagnostics autofix, and instant rollback MCP for quota-efficient AI coding.",
    author: "Rilaptra",
    homepage: "https://github.com/Rilaptra/patch#readme",
    repository: "https://github.com/Rilaptra/patch",
    suggestedPrompts: [
      "Fix all typecheck and lint errors in this repo using rpatch diagnostics_skeleton",
      "Refactor these files atomically in one rpatch apply_patch call with verify and rollbackOnFail",
      "List recent rpatch backups and restore the latest snapshot safely",
    ],
  };

  const mcpServers: Record<string, { command: string; args: string[] }> = {
    rpatch: {
      command: mcp.command,
      args: mcp.args,
    },
  };
  if (nativeBinPath) {
    mcpServers["rpatch-native"] = {
      command: nativeBinPath,
      args: [],
    };
  }
  const mcpConfig = { mcpServers };

  const files: Record<string, string> = {
    "plugin.json": `${JSON.stringify(pluginJson, null, 2)}\n`,
    "mcp_config.json": `${JSON.stringify(mcpConfig, null, 2)}\n`,
    "rules/AGENTS.md": AGENTS_RULES_MD,
    "skills/rpatch-atomic-edit/SKILL.md": SKILL_ATOMIC_EDIT,
    "skills/rpatch-atomic-edit/references/patch-protocol.md":
      SKILL_PATCH_PROTOCOL_REF,
    "skills/rpatch-diagnostics-autofix/SKILL.md": SKILL_DIAGNOSTICS_AUTOFIX,
    "skills/rpatch-safe-rollback/SKILL.md": SKILL_SAFE_ROLLBACK,
    "skills/rpatch-review-workflow/SKILL.md": SKILL_REVIEW_WORKFLOW,
  };

  if (nativeBinPath) {
    const quotedBin = nativeBinPath.includes(" ")
      ? `"${nativeBinPath}"`
      : nativeBinPath;
    const hooksJson = {
      "rpatch-native-safety": {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [
              {
                type: "command",
                command: `${quotedBin} hook pre-tool-use`,
                timeout: 5,
              },
            ],
          },
        ],
      },
    };
    files["hooks.json"] = `${JSON.stringify(hooksJson, null, 2)}\n`;
  }

  return files;
}

function writeTextIfAllowed(
  absPath: string,
  content: string,
  dryRun: boolean,
  written: string[],
): void {
  written.push(absPath);
  if (dryRun) return;
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, content, "utf-8");
}

function mergeMcpJsonFile(
  jsonPath: string,
  mcp: McpLaunchConfig,
  dryRun: boolean,
  written: string[],
  nativeBinPath: string | null = null,
): void {
  let root: Record<string, unknown> = {};
  if (existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      root = {};
    }
  }
  const existingServers =
    root.mcpServers &&
    typeof root.mcpServers === "object" &&
    !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : {};
  const nextServers: Record<string, unknown> = {
    ...existingServers,
    rpatch: {
      command: mcp.command,
      args: mcp.args,
    },
  };
  if (nativeBinPath) {
    nextServers["rpatch-native"] = {
      command: nativeBinPath,
      args: [],
    };
  }
  root.mcpServers = nextServers;
  writeTextIfAllowed(
    jsonPath,
    `${JSON.stringify(root, null, 2)}\n`,
    dryRun,
    written,
  );
}

function removeMcpEntryFromJsonFile(
  jsonPath: string,
  dryRun: boolean,
  removed: string[],
): void {
  if (!existsSync(jsonPath)) return;
  try {
    const parsed = JSON.parse(readFileSync(jsonPath, "utf-8")) as Record<
      string,
      unknown
    >;
    const servers = parsed.mcpServers as Record<string, unknown> | undefined;
    if (!servers) return;
    let changed = false;
    for (const key of ["rpatch", "rpatch-native"]) {
      if (key in servers) {
        delete servers[key];
        removed.push(`${jsonPath}#mcpServers.${key}`);
        changed = true;
      }
    }
    if (!changed) return;
    if (!dryRun) {
      writeFileSync(jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf-8");
    }
  } catch {
    // Ignore malformed JSON
  }
}

export function runAgentSetup(opts: AgentSetupOptions = {}): AgentSetupResult {
  const target: SetupTarget = opts.target ?? "antigravity";
  const local = opts.local === true;
  const uninstall = opts.uninstall === true;
  const dryRun = opts.dryRun === true;
  const cwd = opts.cwd ? resolve(opts.cwd) : process.cwd();
  const home = opts.homeDir ?? homedir();
  const mcp = resolveMcpLaunchConfig({
    mode: opts.mode,
    cliPath: opts.cliPath,
  });

  const written: string[] = [];
  const removed: string[] = [];
  const notes: string[] = mcp.note ? [mcp.note] : [];
  const nativeBinPath = resolveNativeBinaryPath({
    nativeBinPath: opts.nativeBinPath,
    cwd,
  });
  const pluginFiles = buildRpatchPluginFiles(mcp, undefined, nativeBinPath);

  const installAntigravity = target === "antigravity" || target === "all";
  const installClaude = target === "claude" || target === "all";
  const installCursor = target === "cursor" || target === "all";

  if (installAntigravity) {
    const pluginDir = local
      ? join(cwd, ".agents", "plugins", "rpatch")
      : join(home, ".gemini", "config", "plugins", "rpatch");
    if (uninstall) {
      if (existsSync(pluginDir)) {
        removed.push(pluginDir);
        if (!dryRun) rmSync(pluginDir, { recursive: true, force: true });
      }
    } else {
      for (const [rel, content] of Object.entries(pluginFiles)) {
        writeTextIfAllowed(join(pluginDir, rel), content, dryRun, written);
      }
    }
  }

  if (installClaude) {
    const skillsBase = local
      ? join(cwd, ".claude", "skills")
      : join(home, ".claude", "skills");
    const mcpJsonPath = local
      ? join(cwd, ".mcp.json")
      : join(home, ".claude.json");
    const skillDirs = [
      "rpatch-atomic-edit",
      "rpatch-diagnostics-autofix",
      "rpatch-safe-rollback",
      "rpatch-review-workflow",
    ];
    if (uninstall) {
      for (const dirName of skillDirs) {
        const sDir = join(skillsBase, dirName);
        if (existsSync(sDir)) {
          removed.push(sDir);
          if (!dryRun) rmSync(sDir, { recursive: true, force: true });
        }
      }
      removeMcpEntryFromJsonFile(mcpJsonPath, dryRun, removed);
    } else {
      for (const [rel, content] of Object.entries(pluginFiles)) {
        if (rel.startsWith("skills/")) {
          writeTextIfAllowed(
            join(skillsBase, rel.slice("skills/".length)),
            content,
            dryRun,
            written,
          );
        }
      }
      mergeMcpJsonFile(mcpJsonPath, mcp, dryRun, written, nativeBinPath);
    }
  }

  if (installCursor) {
    const cursorBase = local ? join(cwd, ".cursor") : join(home, ".cursor");
    const mcpJsonPath = join(cursorBase, "mcp.json");
    const rulePath = join(cursorBase, "rules", "rpatch.mdc");
    if (uninstall) {
      if (existsSync(rulePath)) {
        removed.push(rulePath);
        if (!dryRun) rmSync(rulePath, { force: true });
      }
      removeMcpEntryFromJsonFile(mcpJsonPath, dryRun, removed);
    } else {
      mergeMcpJsonFile(mcpJsonPath, mcp, dryRun, written, nativeBinPath);
      const mdc = `---\ndescription: Use rpatch MCP for atomic multi-file patches, diagnostics autofix, and rollback\nalwaysApply: true\n---\n\n${AGENTS_RULES_MD}`;
      writeTextIfAllowed(rulePath, mdc, dryRun, written);
    }
  }

  return {
    ok: true,
    target,
    local,
    uninstall,
    dryRun,
    mcp,
    written,
    removed,
    notes,
  };
}
