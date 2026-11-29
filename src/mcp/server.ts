import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { applyPatches } from "../engine/apply.js";
import {
  runCheck,
  runGitCommitDiff,
  runGitDiff,
  stageGitFiles,
} from "../engine/checkRunner.js";
import {
  createBackupArchive,
  findLatestBackup,
  restoreBackupArchive,
  reversePatches,
} from "../engine/rollback.js";
import { verifyAndMaybeRollback } from "../engine/verify.js";
import { preprocessMarkdownInput } from "../parsers/detect.js";
import { buildSkeleton, parseDiagnostics } from "../parsers/diagnostics.js";
import { parseAnyPatches } from "../parsers/mixed.js";
import type { CheckTool, PathPolicy } from "../types.js";
import { DEFAULT_PROTECTED_PATHS, loadConfig } from "../utils/config.js";
import { RPATCH_PROMPT_SPEC } from "../utils/promptSpec.js";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MCP_TOOLS = [
  {
    name: "apply_patch",
    description:
      "Apply multi-file SEARCH/REPLACE, git unified diff, or mixed patches atomically with SHA-256 guards, optional backup, post-apply verification, rollback, and nearestMatch self-healing.",
    inputSchema: {
      type: "object",
      properties: {
        patch: {
          type: "string",
          description: "Patch text (SEARCH/REPLACE, unified diff, or mixed).",
        },
        cwd: {
          type: "string",
          description: "Target working directory (optional).",
        },
        dryRun: {
          type: "boolean",
          description: "Preview without writing files.",
        },
        exact: {
          type: "boolean",
          description: "Require exact line match (disable fuzzy whitespace).",
        },
        atomic: {
          type: "boolean",
          description: "Abort all writes if any block fails (default: true).",
        },
        reverse: {
          type: "boolean",
          description: "Reverse the patch before applying.",
        },
        backup: {
          type: "boolean",
          description: "Create a .tar.gz backup before writing.",
        },
        expectedHashes: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            "Optional map of relative path -> expected SHA-256 hex digest.",
        },
        verify: {
          type: "string",
          description:
            "Optional checker/command to run after apply (auto|bun|tsc|biome|test|ruff|mypy|pyright|dotnet or shell command).",
        },
        rollbackOnFail: {
          type: "boolean",
          description:
            "Automatically restore backup if post-apply verification fails.",
        },
        stage: {
          type: "boolean",
          description: "Run git add on successfully patched files.",
        },
        allowProtected: {
          type: "boolean",
          description: "Override protected path guardrails.",
        },
      },
      required: ["patch"],
    },
  },
  {
    name: "dry_run_patch",
    description:
      "Validate a multi-file patch in memory and return fileHash, matchType, and nearestMatch without writing to disk.",
    inputSchema: {
      type: "object",
      properties: {
        patch: { type: "string" },
        cwd: { type: "string" },
        exact: { type: "boolean" },
      },
      required: ["patch"],
    },
  },
  {
    name: "diagnostics_skeleton",
    description:
      "Run typecheck/lint/test (auto, bun, tsc, biome, test, ruff, mypy, pyright, dotnet) or parse raw diagnostics text to emit an editable SEARCH/REPLACE skeleton with SHA-256 hashes.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Checker tool (default: auto)." },
        diagnosticsText: {
          type: "string",
          description:
            "Optional raw diagnostics text instead of running a tool.",
        },
        cwd: { type: "string" },
        context: {
          type: "number",
          description: "Context radius around each diagnostic (default: 3).",
        },
      },
    },
  },
  {
    name: "undo_patch",
    description:
      "Restore files from the latest (or specified) rpatch .tar.gz backup archive.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        archivePath: {
          type: "string",
          description: "Optional path to backup archive.",
        },
      },
    },
  },
  {
    name: "get_git_diff",
    description:
      "Read unstaged git diff or a specific git commit diff in the target repository.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        commit: { type: "string", description: "Optional git ref/commit." },
      },
    },
  },
  {
    name: "get_patch_format_guide",
    description:
      "Return the compact rpatch protocol guide for generating flawless patches.",
    inputSchema: { type: "object", properties: {} },
  },
];

function toolResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
    isError,
  };
}

function resolveTargetCwd(cwdArg: unknown, defaultCwd: string): string {
  if (typeof cwdArg === "string" && cwdArg.trim()) {
    return resolve(defaultCwd, cwdArg.trim());
  }
  return defaultCwd;
}

async function executeApplyTool(
  args: Record<string, unknown>,
  defaultCwd: string,
  forceDryRun = false,
) {
  const patchInput = typeof args.patch === "string" ? args.patch : "";
  const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
  if (!existsSync(baseDir)) {
    return toolResult(
      { ok: false, error: `Target directory not found: ${baseDir}` },
      true,
    );
  }

  const text = preprocessMarkdownInput(patchInput);
  const parsed = parseAnyPatches(text);
  if (!parsed.format || parsed.patches.length === 0) {
    return toolResult(
      {
        ok: false,
        error: "No valid patch blocks could be parsed.",
        parseErrors: parsed.errors,
      },
      true,
    );
  }

  let patches = parsed.patches;
  const parseErrors = [...parsed.errors];
  if (args.reverse === true) {
    const rev = reversePatches(patches);
    patches = rev.patches;
    parseErrors.push(...rev.warnings);
  }

  const cfg = loadConfig(baseDir);
  const pathPolicy: PathPolicy = {
    protectedPaths: cfg.protectedPaths ?? [...DEFAULT_PROTECTED_PATHS],
    allowPaths: cfg.allowPaths,
    allowProtected: args.allowProtected === true,
  };

  const userHashes =
    args.expectedHashes && typeof args.expectedHashes === "object"
      ? (args.expectedHashes as Record<string, string>)
      : {};
  const expectedHashes = { ...parsed.embeddedHashes, ...userHashes };
  const exact = args.exact === true;
  const atomic = args.atomic !== false;
  const dryRun = forceDryRun || args.dryRun === true;

  const preview = applyPatches(patches, {
    write: false,
    approved: null,
    exact,
    baseDir,
    expectedHashes,
    pathPolicy,
  });
  const previewHasError = preview.some((r) => r.status === "error");

  if (dryRun || (atomic && previewHasError)) {
    const changed = preview.filter((f) => f.status === "changed").length;
    const failed = preview.filter((f) => f.status === "error").length;
    const skipped = preview.filter((f) => f.status === "skipped").length;
    return toolResult(
      {
        ok: failed === 0,
        mode: dryRun ? "dry-run" : "apply",
        format: parsed.format,
        atomic,
        aborted: !dryRun && atomic && previewHasError,
        parseErrors,
        summary: { changed, failed, skipped },
        files: preview,
      },
      failed > 0,
    );
  }

  const verifySpec =
    typeof args.verify === "string" && args.verify.trim()
      ? args.verify.trim()
      : undefined;
  const rollbackOnFail = args.rollbackOnFail === true;
  let backupPath: string | null = null;
  if (args.backup === true || (verifySpec && rollbackOnFail)) {
    const archivePath = join(baseDir, `.rpatch-backup-${Date.now()}.tar.gz`);
    const backup = await createBackupArchive(patches, baseDir, archivePath);
    backupPath = backup?.path ?? null;
  }

  const results = applyPatches(patches, {
    write: true,
    approved: null,
    exact,
    baseDir,
    expectedHashes,
    pathPolicy,
  });

  let verification;
  if (verifySpec) {
    verification = await verifyAndMaybeRollback({
      spec: verifySpec,
      baseDir,
      rollbackOnFail,
      backupPath,
    });
  }

  let staged: string[] | undefined;
  if (args.stage === true && (!verification || verification.ok)) {
    const touched = results
      .filter((r) => r.status === "changed")
      .flatMap((r) => (r.renamedTo ? [r.path, r.renamedTo] : [r.path]));
    if (touched.length > 0) {
      const st = stageGitFiles(touched, baseDir);
      if (st.ok) staged = touched;
    }
  }

  const changed = results.filter((f) => f.status === "changed").length;
  const failed = results.filter((f) => f.status === "error").length;
  const skipped = results.filter((f) => f.status === "skipped").length;
  const ok = failed === 0 && (!verification || verification.ok);

  return toolResult(
    {
      ok,
      mode: "apply",
      format: parsed.format,
      atomic,
      aborted: false,
      backupPath,
      parseErrors,
      summary: { changed, failed, skipped },
      files: results,
      ...(verification ? { verification } : {}),
      ...(staged ? { staged } : {}),
    },
    !ok,
  );
}

export async function handleMcpRequest(
  req: JsonRpcRequest,
  defaultCwd = process.cwd(),
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  if (req.method === "notifications/initialized") {
    return null;
  }
  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (req.method === "initialize") {
    const clientVer =
      typeof req.params?.protocolVersion === "string"
        ? req.params.protocolVersion
        : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: clientVer,
        capabilities: { tools: {} },
        serverInfo: { name: "@rilaptra/patch", version: "1.1.0" },
      },
    };
  }
  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }
  if (req.method === "tools/call") {
    const name = String(req.params?.name ?? "");
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

    if (name === "apply_patch") {
      return {
        jsonrpc: "2.0",
        id,
        result: await executeApplyTool(args, defaultCwd, false),
      };
    }
    if (name === "dry_run_patch") {
      return {
        jsonrpc: "2.0",
        id,
        result: await executeApplyTool(args, defaultCwd, true),
      };
    }
    if (name === "diagnostics_skeleton") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const rawDiag =
        typeof args.diagnosticsText === "string" && args.diagnosticsText.trim()
          ? args.diagnosticsText
          : runCheck(((args.tool as CheckTool) || "auto") as CheckTool, baseDir)
              .output;
      const diags = parseDiagnostics(rawDiag);
      const radius = typeof args.context === "number" ? args.context : 3;
      const skel = buildSkeleton(diags, radius, baseDir);
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({ ok: true, diagnostics: diags.length, ...skel }),
      };
    }
    if (name === "undo_patch") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const target =
        typeof args.archivePath === "string" && args.archivePath.trim()
          ? resolve(baseDir, args.archivePath.trim())
          : findLatestBackup(baseDir);
      if (!target) {
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult(
            { ok: false, error: "No rpatch backup archive found." },
            true,
          ),
        };
      }
      const res = await restoreBackupArchive(target, baseDir);
      return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
    }
    if (name === "get_git_diff") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const commit =
        typeof args.commit === "string" && args.commit.trim()
          ? args.commit.trim()
          : null;
      const res = commit
        ? runGitCommitDiff(commit, baseDir)
        : runGitDiff(baseDir);
      return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
    }
    if (name === "get_patch_format_guide") {
      return { jsonrpc: "2.0", id, result: toolResult(RPATCH_PROMPT_SPEC) };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unknown tool: ${name}` },
    };
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

export async function startMcpServer(
  defaultCwd = process.cwd(),
): Promise<void> {
  let buffer = "";
  for await (const chunk of process.stdin) {
    buffer +=
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk as Uint8Array).toString("utf-8");
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        try {
          const req = JSON.parse(line) as JsonRpcRequest;
          const res = await handleMcpRequest(req, defaultCwd);
          if (res) {
            process.stdout.write(`${JSON.stringify(res)}\n`);
          }
        } catch (err) {
          const errorRes: JsonRpcResponse = {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32700,
              message:
                err instanceof Error ? err.message : "Invalid JSON-RPC payload",
            },
          };
          process.stdout.write(`${JSON.stringify(errorRes)}\n`);
        }
      }
      nl = buffer.indexOf("\n");
    }
  }
}
