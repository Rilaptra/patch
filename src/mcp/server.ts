import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  listBackups,
  restoreBackupArchive,
  reversePatches,
} from "../engine/rollback.js";
import {
  runVerificationCommand,
  verifyAndMaybeRollback,
} from "../engine/verify.js";
import { preprocessMarkdownInput } from "../parsers/detect.js";
import { buildSkeleton, parseDiagnostics } from "../parsers/diagnostics.js";
import { parseAnyPatches } from "../parsers/mixed.js";
import type { CheckTool, PathPolicy } from "../types.js";
import {
  checkPathPolicy,
  DEFAULT_PROTECTED_PATHS,
  isPathProtected,
  loadConfig,
} from "../utils/config.js";
import {
  detectEol,
  hashContent,
  normalizePath,
  safeAbsPath,
} from "../utils/path.js";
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

const BUILTIN_VERIFY_TOOLS = new Set<string>([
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

function getServerVersion(): string {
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
  return "3.0.0";
}

function isVerifyRestricted(): boolean {
  return process.env.RPATCH_MCP_RESTRICT_VERIFY !== "0";
}

function validateVerifySpec(spec: string): string | null {
  if (!isVerifyRestricted()) return null;
  if (!BUILTIN_VERIFY_TOOLS.has(spec.trim().toLowerCase())) {
    return `Custom shell verify command is disabled by default (set RPATCH_MCP_RESTRICT_VERIFY=0 to allow custom commands). Allowed: ${[...BUILTIN_VERIFY_TOOLS].join(", ")}`;
  }
  return null;
}

function truncateText(
  text: string,
  maxChars = 6000,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const MUTATIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const MCP_TOOLS = [
  {
    name: "apply_patch",
    description:
      "Apply multi-file SEARCH/REPLACE, git unified diff, or mixed patches atomically with SHA-256 guards, optional backup, post-apply verification, rollback, and nearestMatch self-healing. atomic: true (default) previews in memory and aborts cleanly with zero disk writes on error, so you can apply multi-file edits directly in 1 call without a separate dry_run_patch.",
    annotations: MUTATIVE_ANNOTATIONS,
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
        ignoreHash: {
          type: "boolean",
          description: "Ignore embedded // sha256: comments in patch text.",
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
        contextRadius: {
          type: "number",
          description:
            "Context lines for recoverySkeleton if verification fails (default: 3).",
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
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        patch: { type: "string" },
        cwd: { type: "string" },
        exact: { type: "boolean" },
        expectedHashes: {
          type: "object",
          additionalProperties: { type: "string" },
        },
        reverse: { type: "boolean" },
        allowProtected: { type: "boolean" },
        ignoreHash: { type: "boolean" },
      },
      required: ["patch"],
    },
  },
  {
    name: "diagnostics_skeleton",
    description:
      "Run typecheck/lint/test (auto, bun, tsc, biome, test, ruff, mypy, pyright, dotnet) or parse raw diagnostics text to emit an editable SEARCH/REPLACE skeleton with SHA-256 hashes.",
    annotations: READ_ONLY_ANNOTATIONS,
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
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional relative path/prefix filter.",
        },
        maxBlocks: {
          type: "number",
          description: "Maximum skeleton blocks to emit (token saver).",
        },
      },
    },
  },
  {
    name: "undo_patch",
    description:
      "Restore files from the latest (or specified) rpatch .tar.gz backup archive.",
    annotations: MUTATIVE_ANNOTATIONS,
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
      "Read unstaged/staged git diff or a specific git commit diff in the target repository.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        commit: { type: "string", description: "Optional git ref/commit." },
        staged: {
          type: "boolean",
          description: "Read staged diff (`git diff --cached`).",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional path filter for git diff.",
        },
      },
    },
  },
  {
    name: "get_patch_format_guide",
    description:
      "Return the compact rpatch protocol guide for generating flawless patches.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_file_hashes",
    description:
      "Batch-inspect target files for SHA-256 hash, line count, EOL style, and protected-path status before composing an optimistic-locked patch.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Relative file paths to inspect.",
        },
        cwd: { type: "string" },
      },
      required: ["paths"],
    },
  },
  {
    name: "list_backups",
    description:
      "List available .rpatch-backup-*.tar.gz archives and their .rpatch-manifest.json metadata.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        limit: {
          type: "number",
          description: "Maximum number of backups to return (default: 10).",
        },
      },
    },
  },
  {
    name: "verify_workspace",
    description:
      "Run a verification checker or command standalone and optionally generate a recoverySkeleton on failure.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        spec: {
          type: "string",
          description:
            "Checker tool (auto|bun|tsc|biome|test|ruff|mypy|pyright|dotnet) or shell command (default: auto).",
        },
        cwd: { type: "string" },
        generateSkeleton: {
          type: "boolean",
          description: "Emit recoverySkeleton from diagnostics on failure.",
        },
        context: {
          type: "number",
          description: "Context radius for recoverySkeleton (default: 3).",
        },
      },
    },
  },
  {
    name: "get_rpatch_config",
    description:
      "Return effective rpatch configuration (.rpatchrc.json / package.json#rpatch) and protected path rules.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
      },
    },
  },
];

const MCP_RESOURCES = [
  {
    uri: "rpatch://protocol/spec",
    name: "rpatch Patch Protocol",
    description:
      "Compact SEARCH/REPLACE, Unified Diff, Mixed, and SHA-256 locking rules.",
    mimeType: "text/markdown",
  },
  {
    uri: "rpatch://config",
    name: "rpatch Effective Config",
    description: "Active .rpatchrc.json / package.json#rpatch and path policy.",
    mimeType: "application/json",
  },
  {
    uri: "rpatch://backups",
    name: "rpatch Backup Archives",
    description: "Recent .rpatch-backup-*.tar.gz archives and manifests.",
    mimeType: "application/json",
  },
];

const MCP_PROMPTS = [
  {
    name: "atomic-refactor",
    description:
      "Plan and apply a multi-file refactor atomically in a single rpatch apply_patch call with verify and rollbackOnFail.",
    arguments: [
      {
        name: "goal",
        description: "Refactoring goal or change summary.",
        required: true,
      },
      {
        name: "cwd",
        description: "Target repository working directory.",
        required: false,
      },
    ],
  },
  {
    name: "fix-diagnostics",
    description:
      "Run diagnostics_skeleton, edit only REPLACE blocks, and apply atomically with verify + rollbackOnFail.",
    arguments: [
      {
        name: "tool",
        description:
          "Checker tool (auto, bun, tsc, biome, test, ruff, mypy, pyright, dotnet).",
        required: false,
      },
      {
        name: "cwd",
        description: "Target repository working directory.",
        required: false,
      },
    ],
  },
  {
    name: "revert-changes",
    description:
      "Inspect rpatch backup archives or invert a git commit diff safely.",
    arguments: [
      {
        name: "commit",
        description: "Optional git ref/commit to invert if no backup exists.",
        required: false,
      },
      {
        name: "cwd",
        description: "Target repository working directory.",
        required: false,
      },
    ],
  },
];

function toolResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data),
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

  const verifySpec =
    typeof args.verify === "string" && args.verify.trim()
      ? args.verify.trim()
      : undefined;
  if (!forceDryRun && verifySpec) {
    const verifyErr = validateVerifySpec(verifySpec);
    if (verifyErr) {
      return toolResult({ ok: false, error: verifyErr }, true);
    }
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
  const ignoreHash = args.ignoreHash === true;
  const expectedHashes = ignoreHash
    ? userHashes
    : { ...parsed.embeddedHashes, ...userHashes };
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

  const contextRadius =
    typeof args.contextRadius === "number" && args.contextRadius > 0
      ? args.contextRadius
      : 3;

  let verification;
  if (verifySpec) {
    const rawVer = await verifyAndMaybeRollback({
      spec: verifySpec,
      baseDir,
      rollbackOnFail,
      backupPath,
      contextRadius,
    });
    const capped = truncateText(rawVer.output);
    verification = capped.truncated
      ? { ...rawVer, output: capped.text, outputTruncated: true }
      : rawVer;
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
  if (req.id === undefined || req.method.startsWith("notifications/")) {
    return null;
  }
  const id = req.id ?? null;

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
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: "@rilaptra/patch", version: getServerVersion() },
      },
    };
  }

  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === "resources/list") {
    return { jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } };
  }

  if (req.method === "resources/read") {
    const uri = String(req.params?.uri ?? "");
    if (uri === "rpatch://protocol/spec") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            { uri, mimeType: "text/markdown", text: RPATCH_PROMPT_SPEC },
          ],
        },
      };
    }
    if (uri === "rpatch://config") {
      const cfg = loadConfig(defaultCwd);
      const effectiveProtectedPaths = cfg.protectedPaths ?? [
        ...DEFAULT_PROTECTED_PATHS,
      ];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(
                {
                  cwd: defaultCwd,
                  config: cfg,
                  effectiveProtectedPaths,
                  allowPaths: cfg.allowPaths ?? [],
                },
                null,
                2,
              ),
            },
          ],
        },
      };
    }
    if (uri === "rpatch://backups") {
      const backups = await listBackups(defaultCwd, 10);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify({ cwd: defaultCwd, backups }, null, 2),
            },
          ],
        },
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: `Unknown resource URI: ${uri}` },
    };
  }

  if (req.method === "prompts/list") {
    return { jsonrpc: "2.0", id, result: { prompts: MCP_PROMPTS } };
  }

  if (req.method === "prompts/get") {
    const name = String(req.params?.name ?? "");
    const pArgs = (req.params?.arguments ?? {}) as Record<string, string>;
    const cwdHint = pArgs.cwd ? ` (cwd: ${pArgs.cwd})` : "";

    if (name === "atomic-refactor") {
      const goal = pArgs.goal ?? "Apply requested multi-file refactor";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: "Single-call atomic multi-file refactor using rpatch",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Refactor goal${cwdHint}: ${goal}\n1. If needed, call get_file_hashes once for target paths.\n2. Combine all edits into ONE apply_patch call (atomic: true, backup: true, verify: "auto", rollbackOnFail: true).\n3. Do not call dry_run_patch first unless explicitly requested.`,
              },
            },
          ],
        },
      };
    }

    if (name === "fix-diagnostics") {
      const tool = pArgs.tool ?? "auto";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: "Closed-loop diagnostics autofix workflow",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Fix diagnostics${cwdHint} using tool="${tool}":\n1. Call diagnostics_skeleton(tool: "${tool}", maxBlocks: 20).\n2. Keep --- headers, // sha256:, and SEARCH blocks verbatim; edit only REPLACE.\n3. Call apply_patch(patch, atomic: true, verify: "${tool}", rollbackOnFail: true).`,
              },
            },
          ],
        },
      };
    }

    if (name === "revert-changes") {
      const commit = pArgs.commit;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: "Safe rollback via backup archive or patch inversion",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: commit
                  ? `Revert commit ${commit}${cwdHint}: call get_git_diff(commit: "${commit}") then apply_patch(patch, reverse: true, backup: true, verify: "auto", rollbackOnFail: true).`
                  : `Revert latest rpatch changes${cwdHint}: call list_backups first, then undo_patch with the chosen archivePath.`,
              },
            },
          ],
        },
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: `Unknown prompt: ${name}` },
    };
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
      let diags = parseDiagnostics(rawDiag);
      if (Array.isArray(args.paths) && args.paths.length > 0) {
        const filters = args.paths
          .map((p) => normalizePath(String(p)))
          .filter(Boolean);
        diags = diags.filter((d) =>
          filters.some((f) => d.path === f || d.path.startsWith(`${f}/`)),
        );
      }
      const totalDiagnostics = diags.length;
      const maxBlocks =
        typeof args.maxBlocks === "number" && args.maxBlocks > 0
          ? Math.floor(args.maxBlocks)
          : undefined;
      let truncated = false;
      if (maxBlocks !== undefined && diags.length > maxBlocks) {
        diags = diags.slice(0, maxBlocks);
        truncated = true;
      }
      const radius = typeof args.context === "number" ? args.context : 3;
      const skel = buildSkeleton(diags, radius, baseDir);
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({
          ok: true,
          diagnostics: diags.length,
          totalDiagnostics,
          truncated,
          ...skel,
        }),
      };
    }

    if (name === "undo_patch") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      let target: string | null;
      if (typeof args.archivePath === "string" && args.archivePath.trim()) {
        const rawArchive = args.archivePath.trim();
        const safe = safeAbsPath(rawArchive, baseDir);
        if (!safe || !safe.toLowerCase().endsWith(".tar.gz")) {
          return {
            jsonrpc: "2.0",
            id,
            result: toolResult(
              {
                ok: false,
                error:
                  "Invalid archivePath: must be a .tar.gz file inside target directory.",
              },
              true,
            ),
          };
        }
        target = safe;
      } else {
        target = findLatestBackup(baseDir);
      }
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
      const remainingBackups = (await listBackups(baseDir, 50)).length;
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({ ...res, remainingBackups }, !res.ok),
      };
    }

    if (name === "get_git_diff") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const commit =
        typeof args.commit === "string" && args.commit.trim()
          ? args.commit.trim()
          : null;
      const paths = Array.isArray(args.paths)
        ? args.paths.map(String).filter(Boolean)
        : undefined;
      const staged = args.staged === true;
      const res = commit
        ? runGitCommitDiff(commit, baseDir)
        : runGitDiff(baseDir, { staged, paths });
      const cappedOutput = truncateText(res.output);
      const payload = cappedOutput.truncated
        ? { ...res, output: cappedOutput.text, outputTruncated: true }
        : res;
      return { jsonrpc: "2.0", id, result: toolResult(payload, !res.ok) };
    }

    if (name === "get_patch_format_guide") {
      return { jsonrpc: "2.0", id, result: toolResult(RPATCH_PROMPT_SPEC) };
    }

    if (name === "get_file_hashes") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      if (!existsSync(baseDir)) {
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult(
            { ok: false, error: `Target directory not found: ${baseDir}` },
            true,
          ),
        };
      }
      const rawPaths = Array.isArray(args.paths) ? args.paths.map(String) : [];
      const cfg = loadConfig(baseDir);
      const policy: PathPolicy = {
        protectedPaths: cfg.protectedPaths ?? [...DEFAULT_PROTECTED_PATHS],
        allowPaths: cfg.allowPaths,
        allowProtected: false,
      };
      const files: Record<
        string,
        {
          exists: boolean;
          sha256?: string;
          lines?: number;
          eol?: "\n" | "\r\n";
          protected: boolean;
          policyError?: string;
        }
      > = {};

      for (const rawPath of rawPaths) {
        const rel = normalizePath(rawPath) || rawPath;
        const abs = safeAbsPath(rel, baseDir);
        const protectedFlag = isPathProtected(rel, policy.protectedPaths);
        const policyError = checkPathPolicy(rel, policy) ?? undefined;
        if (!abs || !existsSync(abs)) {
          files[rel] = {
            exists: false,
            protected: protectedFlag,
            ...(policyError ? { policyError } : {}),
          };
          continue;
        }
        const raw = readFileSync(abs, "utf-8");
        const norm = raw.replace(/\r\n/g, "\n");
        const lineArr = norm.split("\n");
        if (norm.endsWith("\n")) lineArr.pop();
        files[rel] = {
          exists: true,
          sha256: hashContent(raw),
          lines: lineArr.length,
          eol: detectEol(raw),
          protected: protectedFlag,
          ...(policyError ? { policyError } : {}),
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({ ok: true, cwd: baseDir, files }),
      };
    }

    if (name === "list_backups") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const limit = typeof args.limit === "number" ? args.limit : 10;
      const backups = await listBackups(baseDir, limit);
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({ ok: true, cwd: baseDir, backups }),
      };
    }

    if (name === "verify_workspace") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      if (!existsSync(baseDir)) {
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult(
            { ok: false, error: `Target directory not found: ${baseDir}` },
            true,
          ),
        };
      }
      const spec =
        typeof args.spec === "string" && args.spec.trim()
          ? args.spec.trim()
          : "auto";
      const verifyErr = validateVerifySpec(spec);
      if (verifyErr) {
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult({ ok: false, error: verifyErr }, true),
        };
      }
      const check = runVerificationCommand(spec, baseDir);
      let recoverySkeleton: string | undefined;
      if (!check.ok && args.generateSkeleton === true) {
        const diags = parseDiagnostics(check.output);
        if (diags.length > 0) {
          const skel = buildSkeleton(
            diags,
            typeof args.context === "number" ? args.context : 3,
            baseDir,
          );
          if (skel.blocks > 0) recoverySkeleton = skel.skeleton;
        }
      }
      const capped = truncateText(check.output);
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult(
          {
            ...check,
            output: capped.text,
            ...(capped.truncated ? { outputTruncated: true } : {}),
            ...(recoverySkeleton ? { recoverySkeleton } : {}),
          },
          !check.ok,
        ),
      };
    }

    if (name === "get_rpatch_config") {
      const baseDir = resolveTargetCwd(args.cwd, defaultCwd);
      const config = loadConfig(baseDir);
      const effectiveProtectedPaths = config.protectedPaths ?? [
        ...DEFAULT_PROTECTED_PATHS,
      ];
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({
          ok: true,
          cwd: baseDir,
          config,
          effectiveProtectedPaths,
          allowPaths: config.allowPaths ?? [],
        }),
      };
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
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  for await (const chunk of process.stdin) {
    buffer +=
      typeof chunk === "string"
        ? chunk
        : decoder.decode(chunk as Uint8Array, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        let req: JsonRpcRequest;
        try {
          req = JSON.parse(line) as JsonRpcRequest;
        } catch (err) {
          const parseErr: JsonRpcResponse = {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32700,
              message:
                err instanceof Error ? err.message : "Invalid JSON-RPC payload",
            },
          };
          process.stdout.write(`${JSON.stringify(parseErr)}\n`);
          nl = buffer.indexOf("\n");
          continue;
        }
        try {
          const res = await handleMcpRequest(req, defaultCwd);
          if (res) {
            process.stdout.write(`${JSON.stringify(res)}\n`);
          }
        } catch (err) {
          if (req.id !== undefined) {
            const internalErr: JsonRpcResponse = {
              jsonrpc: "2.0",
              id: req.id ?? null,
              error: {
                code: -32603,
                message:
                  err instanceof Error ? err.message : "Internal MCP error",
              },
            };
            process.stdout.write(`${JSON.stringify(internalErr)}\n`);
          }
        }
      }
      nl = buffer.indexOf("\n");
    }
  }
}
