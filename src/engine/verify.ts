import { buildSkeleton, parseDiagnostics } from "../parsers/diagnostics.js";
import type {
  CheckRunResult,
  CheckTool,
  VerificationReport,
} from "../types.js";
import { runCheck } from "./checkRunner.js";
import { restoreBackupArchive } from "./rollback.js";

const BUILTIN_TOOLS = new Set<CheckTool>([
  "auto",
  "bun",
  "tsc",
  "biome",
  "test",
  "ruff",
  "mypy",
  "pyright",
  "dotnet",
]);

function tokenizeCommand(raw: string): string[] | null {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && raw[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (
      ch === "|" ||
      ch === "&" ||
      ch === ";" ||
      ch === "<" ||
      ch === ">" ||
      ch === "`" ||
      ch === "\n"
    ) {
      return null;
    }
    if (ch === "$" && raw[i + 1] === "(") return null;
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote !== null) return null;
  if (hasToken) args.push(current);
  return args.length > 0 ? args : null;
}

export function runVerificationCommand(
  spec: string | true,
  baseDir = process.cwd(),
): CheckRunResult {
  const normalized = spec === true ? "auto" : spec.trim();
  if (BUILTIN_TOOLS.has(normalized as CheckTool)) {
    return runCheck(normalized as CheckTool, baseDir);
  }

  const directArgs = tokenizeCommand(normalized);
  const cmd =
    directArgs ??
    (process.platform === "win32"
      ? ["cmd", "/d", "/c", normalized]
      : ["sh", "-c", normalized]);
  const proc = Bun.spawnSync(cmd, {
    cwd: baseDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = [proc.stdout.toString(), proc.stderr.toString()]
    .filter(Boolean)
    .join("\n");
  return {
    ok: proc.exitCode === 0,
    command: normalized,
    output,
    exitCode: proc.exitCode,
  };
}

export async function verifyAndMaybeRollback(params: {
  spec: string | true;
  baseDir: string;
  rollbackOnFail: boolean;
  backupPath?: string | null;
  contextRadius?: number;
}): Promise<VerificationReport> {
  const check = runVerificationCommand(params.spec, params.baseDir);
  if (check.ok) {
    return {
      ok: true,
      command: check.command,
      exitCode: check.exitCode,
      rolledBack: false,
      output: check.output,
    };
  }

  let recoverySkeleton: string | undefined;
  const diags = parseDiagnostics(check.output);
  if (diags.length > 0) {
    const skel = buildSkeleton(
      diags,
      params.contextRadius ?? 3,
      params.baseDir,
    );
    if (skel.blocks > 0) recoverySkeleton = skel.skeleton;
  }

  let rolledBack = false;
  if (params.rollbackOnFail && params.backupPath) {
    const res = await restoreBackupArchive(params.backupPath, params.baseDir);
    rolledBack = res.ok;
  }

  return {
    ok: false,
    command: check.command,
    exitCode: check.exitCode,
    rolledBack,
    output: check.output,
    recoverySkeleton,
  };
}
