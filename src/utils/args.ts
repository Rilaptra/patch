import type { CheckTool, Flags } from "../types.js";
import { c, write } from "./logger.js";
import { normalizePath } from "./path.js";

export const AGENT_ENV_KEYS = [
  "CI",
  "AGENT",
  "AI_AGENT",
  "PATCH_AGENT",
  "ERZYSH_AI_AGENT",
  "CLAUDECODE",
  "ANTIGRAVITY",
  "CURSOR_AGENT",
  "CODEX_CI",
] as const;

export function shouldRunHeadless(
  flags: Flags,
  env: Record<string, string | undefined> = process.env,
  isStdoutTTY = Boolean(process.stdout.isTTY),
): boolean {
  if (flags.ui || flags.tui) return false;
  if (flags.yes || flags.agent || flags.json || flags.jsonl) return true;
  if (!isStdoutTTY) return true;
  return AGENT_ENV_KEYS.some((key) => {
    const val = env[key]?.trim().toLowerCase();
    return Boolean(val && val !== "0" && val !== "false");
  });
}

function parseExpectedHashEntry(
  raw: string,
  target: Record<string, string>,
): void {
  const val = raw.trim();
  if (!val) return;
  const idx = val.lastIndexOf(":");
  if (idx > 0) {
    const left = normalizePath(val.slice(0, idx));
    const right = val
      .slice(idx + 1)
      .trim()
      .toLowerCase();
    if (left && right) {
      target[left] = right;
      return;
    }
  }
  target["*"] = val.toLowerCase();
}

function parseCheckTool(raw: string): CheckTool {
  const v = raw.trim().toLowerCase();
  if (
    v === "bun" ||
    v === "tsc" ||
    v === "biome" ||
    v === "test" ||
    v === "ruff" ||
    v === "mypy" ||
    v === "pyright" ||
    v === "dotnet" ||
    v === "auto"
  ) {
    return v;
  }
  return "auto";
}

function parseSetupTarget(
  raw: string | undefined,
): "antigravity" | "claude" | "cursor" | "all" {
  const v = raw?.trim().toLowerCase();
  if (v === "claude" || v === "cursor" || v === "all") return v;
  return "antigravity";
}

export function parseArgs(argv: string[]): {
  input: string | null;
  flags: Flags;
} {
  const flags: Flags = {
    dryRun: false,
    yes: false,
    agent: false,
    json: false,
    jsonl: false,
    atomic: false,
    exact: false,
    ui: false,
    tui: false,
    noOpen: false,
    help: false,
    port: 0,
    context: 3,
    expectedHash: {},
    fromGit: false,
    clipboard: false,
    copy: false,
    reverse: false,
    undo: false,
    rollbackOnFail: false,
    stage: false,
    allowProtected: false,
    ignoreHash: false,
    mcp: false,
    prompt: false,
    notify: false,
    setup: false,
    setupTarget: "antigravity",
    setupLocal: false,
    setupMode: "auto",
    setupUninstall: false,
  };
  let input: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (i === 0 && arg === "undo") {
      flags.undo = true;
      if (argv[i + 1] && !argv[i + 1].startsWith("-"))
        flags.restore = argv[++i];
      continue;
    }
    if (i === 0 && arg === "mcp") {
      flags.mcp = true;
      continue;
    }
    if (i === 0 && arg === "prompt") {
      flags.prompt = true;
      continue;
    }
    if (i === 0 && arg === "setup") {
      flags.setup = true;
      if (argv[i + 1] && !argv[i + 1].startsWith("-")) {
        flags.setupTarget = parseSetupTarget(argv[++i]);
      }
      continue;
    }
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--agent") {
      flags.agent = true;
      flags.yes = true;
      flags.json = true;
      flags.atomic = true;
    } else if (arg === "--json") flags.json = true;
    else if (arg === "--jsonl") flags.jsonl = true;
    else if (arg === "--atomic") flags.atomic = true;
    else if (arg === "--exact" || arg === "--no-fuzzy") flags.exact = true;
    else if (arg === "--ui" || arg === "--review") flags.ui = true;
    else if (arg === "--tui") flags.tui = true;
    else if (arg === "--no-open") flags.noOpen = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--from-git") flags.fromGit = true;
    else if (arg.startsWith("--from-commit=")) flags.fromCommit = arg.slice(14);
    else if (arg === "--from-commit" && argv[i + 1])
      flags.fromCommit = argv[++i];
    else if (arg === "--from-check") flags.fromCheck = "auto";
    else if (arg.startsWith("--from-check=")) {
      flags.fromCheck = parseCheckTool(arg.slice(13));
    } else if (arg === "--backup") flags.backup = true;
    else if (arg.startsWith("--backup=")) flags.backup = arg.slice(9) || true;
    else if (arg === "--clipboard" || arg === "-c") flags.clipboard = true;
    else if (arg === "--copy") flags.copy = true;
    else if (arg === "--reverse") flags.reverse = true;
    else if (arg === "--undo") flags.undo = true;
    else if (arg === "--restore") flags.restore = true;
    else if (arg.startsWith("--restore="))
      flags.restore = arg.slice(10) || true;
    else if (arg === "--verify") flags.verify = true;
    else if (arg.startsWith("--verify=")) flags.verify = arg.slice(9) || true;
    else if (arg === "--rollback-on-fail") flags.rollbackOnFail = true;
    else if (arg === "--stage") flags.stage = true;
    else if (arg === "--allow-protected") flags.allowProtected = true;
    else if (arg === "--ignore-hash") flags.ignoreHash = true;
    else if (arg === "--mcp") flags.mcp = true;
    else if (arg === "--prompt") flags.prompt = true;
    else if (arg === "--notify") flags.notify = true;
    else if (arg === "--local") flags.setupLocal = true;
    else if (arg === "--dev") flags.setupMode = "dev";
    else if (arg === "--bunx") flags.setupMode = "bunx";
    else if (arg === "--uninstall") flags.setupUninstall = true;
    else if (arg.startsWith("--port=")) {
      flags.port = Number.parseInt(arg.slice(7), 10) || 0;
    } else if (arg.startsWith("--context=")) {
      const n = Number.parseInt(arg.slice(10), 10);
      if (n > 0 && n <= 20) flags.context = n;
    } else if (arg.startsWith("--out=")) flags.out = arg.slice(6);
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg.startsWith("--cwd=")) flags.cwd = arg.slice(6);
    else if (arg === "--cwd" && argv[i + 1]) flags.cwd = argv[++i];
    else if (arg.startsWith("--expected-hash=")) {
      parseExpectedHashEntry(arg.slice(16), flags.expectedHash);
    } else if (arg === "--expected-hash" && argv[i + 1]) {
      parseExpectedHashEntry(argv[++i], flags.expectedHash);
    } else if (!arg.startsWith("-")) input = arg;
    else if (arg === "-") input = "-";
  }
  return { input, flags };
}

export function printHelp(): void {
  write(`
${c.bold("rpatch")} (@rilaptra/patch) — Bun-first bulk patch engine & AI agent diff toolkit

${c.bold("Usage:")}
  rpatch [patchFile|-] [flags]
  rpatch undo [archive.tar.gz]
  rpatch mcp
  rpatch prompt
  rpatch setup [antigravity|claude|cursor|all] [--local] [--dev|--bunx] [--uninstall]

${c.bold("Input:")}
  patchFile              Read patch or diagnostics from a file
  -                      Read from stdin (pipe)
  (empty)                Interactive paste mode (TTY) or stdin (pipe)

${c.bold("Flags:")}
  --agent                AI agent mode: headless apply + atomic + JSON report
  --cwd=DIR              Target root directory for applying patches (default: cwd)
  --yes, -y              Apply all blocks directly without Review UI
  --json                 Print structured JSON report to stdout
  --jsonl                Stream newline-delimited JSON events (NDJSON) to stdout
  --atomic               All-or-nothing: abort all writes if any block fails
  --exact                Require exact line match (disable fuzzy whitespace fallback)
  --expected-hash=SPEC   Optimistic SHA-256 guard (PATH:SHA256 or SHA256; repeatable)
  --ignore-hash          Ignore embedded // sha256: comments in patches
  --backup[=FILE]        Save a .tar.gz backup of modified/deleted files before apply
  --undo / --restore[=F] Restore files from latest (or specified) backup archive
  --reverse              Invert SEARCH <-> REPLACE (and CREATE <-> DELETE) before apply
  --verify[=CMD|TOOL]    Run verification command/checker after apply
  --rollback-on-fail     Auto-restore backup if --verify fails
  --stage                Run \`git add\` on successfully patched files
  --clipboard, -c        Read patch/diagnostics directly from OS clipboard
  --copy                 Copy generated diagnostics skeleton or prompt to clipboard
  --allow-protected      Override protected path guardrails (.env, lockfiles, .rpatchrc.json)
  --from-check[=TOOL]    Run checker (auto|bun|tsc|biome|test|ruff|mypy|pyright|dotnet)
  --from-git             Read patch directly from 'git diff' in target directory
  --from-commit=REF      Read patch from \`git show REF\`
  --dry-run              Preview changes without writing any files
  --tui                  Force lightweight terminal Review UI (@rilaptra/tui)
  --ui                   Force browser Review UI (side-by-side + inline edit)
  --no-open              Do not open the browser automatically in Review UI mode
  --port=N               Port for Review UI server (default: random)
  --notify               Send native OS toast notification on completion
  --mcp                  Run zero-dep Model Context Protocol (MCP) server over stdio
  --prompt               Print compact rpatch AI system-prompt protocol
  --out=FILE             Diagnostics mode: write generated skeleton to a file
  --context=N            Diagnostics mode: context radius per error (1-20, default: 3)
  --help, -h             Show this help message

${c.bold("Supported formats (auto-detected):")}
  1. SEARCH/REPLACE blocks   (modify, create, delete, rename + optional // sha256:)
  2. Git unified diffs       (including /dev/null and rename from/to)
  3. Mixed patches           (SEARCH/REPLACE + unified diff in the same input)
  4. Diagnostics             (bun/tsc/biome/test/ruff/mypy/pyright/dotnet -> skeleton)
`);
}
