import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  applyPatches,
  createBackupArchive,
  handleMcpRequest,
  hashContent,
  isPathProtected,
  parseAnyPatches,
  parseDiagnostics,
  runAgentSetup,
  safeAbsPath,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rpatch-mcp-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.RPATCH_MCP_RESTRICT_VERIFY;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MCP server v2 capabilities, notifications, resources, and prompts", () => {
  test("initialize returns package version and tools/resources/prompts capabilities", async () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf-8"),
    ) as { version: string };
    const res = await handleMcpRequest({ id: 1, method: "initialize" });
    const result = res?.result as {
      capabilities: Record<string, unknown>;
      serverInfo: { name: string; version: string };
    };
    expect(result.serverInfo.name).toBe("@rilaptra/patch");
    expect(result.serverInfo.version).toBe(pkg.version);
    expect(result.capabilities).toEqual({
      tools: {},
      resources: {},
      prompts: {},
    });
  });

  test("JSON-RPC notifications return null without error", async () => {
    expect(
      await handleMcpRequest({ method: "notifications/initialized" }),
    ).toBeNull();
    expect(
      await handleMcpRequest({ method: "notifications/cancelled" }),
    ).toBeNull();
    expect(await handleMcpRequest({ method: "ping" })).toBeNull();
  });

  test("tools/list exposes all 10 tools with annotations", async () => {
    const res = await handleMcpRequest({ id: 2, method: "tools/list" });
    const tools = (
      res?.result as {
        tools: Array<{
          name: string;
          annotations: { readOnlyHint: boolean; destructiveHint: boolean };
        }>;
      }
    ).tools;

    expect(tools.map((t) => t.name)).toEqual([
      "apply_patch",
      "dry_run_patch",
      "diagnostics_skeleton",
      "undo_patch",
      "get_git_diff",
      "get_patch_format_guide",
      "get_file_hashes",
      "list_backups",
      "verify_workspace",
      "get_rpatch_config",
    ]);

    const applyTool = tools.find((t) => t.name === "apply_patch");
    const dryRunTool = tools.find((t) => t.name === "dry_run_patch");
    expect(applyTool?.annotations.readOnlyHint).toBe(false);
    expect(applyTool?.annotations.destructiveHint).toBe(true);
    expect(dryRunTool?.annotations.readOnlyHint).toBe(true);
    expect(dryRunTool?.annotations.destructiveHint).toBe(false);
  });

  test("get_file_hashes, get_rpatch_config, and dry_run_patch work together", async () => {
    const dir = createTempDir();
    const srcContent = "export const count = 1;\n";
    writeFileSync(join(dir, "src.ts"), srcContent);
    writeFileSync(join(dir, ".env"), "SECRET=1\n");
    writeFileSync(
      join(dir, ".rpatchrc.json"),
      JSON.stringify({ protectedPaths: [".env", "secrets/**"] }),
    );

    const cfgRes = await handleMcpRequest(
      {
        id: 3,
        method: "tools/call",
        params: { name: "get_rpatch_config", arguments: { cwd: dir } },
      },
      dir,
    );
    const cfgPayload = JSON.parse(
      (cfgRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { effectiveProtectedPaths: string[] };
    expect(cfgPayload.effectiveProtectedPaths).toContain("secrets/**");

    const hashRes = await handleMcpRequest(
      {
        id: 4,
        method: "tools/call",
        params: {
          name: "get_file_hashes",
          arguments: { cwd: dir, paths: ["src.ts", ".env", "missing.ts"] },
        },
      },
      dir,
    );
    const hashPayload = JSON.parse(
      (hashRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as {
      files: Record<
        string,
        {
          exists: boolean;
          sha256?: string;
          lines?: number;
          protected: boolean;
          policyError?: string;
        }
      >;
    };
    expect(hashPayload.files["src.ts"]).toMatchObject({
      exists: true,
      sha256: hashContent(srcContent),
      lines: 1,
      protected: false,
    });
    expect(hashPayload.files[".env"].protected).toBe(true);
    expect(hashPayload.files[".env"].policyError).toContain("Blocked");
    expect(hashPayload.files["missing.ts"].exists).toBe(false);

    const dryRes = await handleMcpRequest(
      {
        id: 5,
        method: "tools/call",
        params: {
          name: "dry_run_patch",
          arguments: {
            cwd: dir,
            ignoreHash: true,
            patch: [
              "--- src.ts",
              "// sha256: 0000000000000000000000000000000000000000000000000000000000000000",
              "<<<<<<< SEARCH",
              "export const count = 1;",
              "=======",
              "export const count = 2;",
              ">>>>>>> REPLACE",
            ].join("\n"),
          },
        },
      },
      dir,
    );
    const dryPayload = JSON.parse(
      (dryRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { ok: boolean; mode: string };
    expect(dryPayload.ok).toBe(true);
    expect(dryPayload.mode).toBe("dry-run");
  });

  test("list_backups, verify_workspace, and RPATCH_MCP_RESTRICT_VERIFY", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "app.ts"), "export const x = 1;\n");
    const parsed = parseAnyPatches(
      [
        "--- app.ts",
        "<<<<<<< SEARCH",
        "export const x = 1;",
        "=======",
        "export const x = 2;",
        ">>>>>>> REPLACE",
      ].join("\n"),
    );
    const archivePath = join(dir, `.rpatch-backup-${Date.now()}.tar.gz`);
    await createBackupArchive(parsed.patches, dir, archivePath);
    applyPatches(parsed.patches, { write: true, approved: null, baseDir: dir });

    const listRes = await handleMcpRequest(
      {
        id: 6,
        method: "tools/call",
        params: { name: "list_backups", arguments: { cwd: dir } },
      },
      dir,
    );
    const listPayload = JSON.parse(
      (listRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { backups: Array<{ manifest: { modified: string[] } | null }> };
    expect(listPayload.backups.length).toBe(1);
    expect(listPayload.backups[0].manifest?.modified).toEqual(["app.ts"]);

    const defaultBlockedVerify = await handleMcpRequest(
      {
        id: 61,
        method: "tools/call",
        params: {
          name: "verify_workspace",
          arguments: { cwd: dir, spec: "echo blocked" },
        },
      },
      dir,
    );
    expect((defaultBlockedVerify?.result as { isError: boolean }).isError).toBe(
      true,
    );

    process.env.RPATCH_MCP_RESTRICT_VERIFY = "0";
    const okVerify = await handleMcpRequest(
      {
        id: 7,
        method: "tools/call",
        params: {
          name: "verify_workspace",
          arguments: {
            cwd: dir,
            spec: `"${process.execPath}" -e "process.exit(0)"`,
          },
        },
      },
      dir,
    );
    expect((okVerify?.result as { isError: boolean }).isError).toBe(false);

    const failVerify = await handleMcpRequest(
      {
        id: 8,
        method: "tools/call",
        params: {
          name: "verify_workspace",
          arguments: {
            cwd: dir,
            generateSkeleton: true,
            spec: `"${process.execPath}" -e "console.log('app.ts(1,1): error TS2322: bad'); process.exit(1)"`,
          },
        },
      },
      dir,
    );
    const failPayload = JSON.parse(
      (failVerify?.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ) as { ok: boolean; recoverySkeleton?: string };
    expect(failPayload.ok).toBe(false);
    expect(failPayload.recoverySkeleton).toContain("--- app.ts");

    process.env.RPATCH_MCP_RESTRICT_VERIFY = "1";
    const blockedVerify = await handleMcpRequest(
      {
        id: 9,
        method: "tools/call",
        params: {
          name: "verify_workspace",
          arguments: { cwd: dir, spec: "echo blocked" },
        },
      },
      dir,
    );
    expect((blockedVerify?.result as { isError: boolean }).isError).toBe(true);
  });

  test("undo_patch rejects archivePath outside target dir", async () => {
    const dir = createTempDir();
    const res = await handleMcpRequest(
      {
        id: 91,
        method: "tools/call",
        params: {
          name: "undo_patch",
          arguments: { cwd: dir, archivePath: "../outside.tar.gz" },
        },
      },
      dir,
    );
    expect((res?.result as { isError: boolean }).isError).toBe(true);
  });

  test("Windows bun-test stack, case-insensitive protected path, and ..foo.ts", () => {
    const diags = parseDiagnostics(
      [
        "(fail) sample > works",
        "  at <anonymous> (C:\\path\\to\\app.test.ts:12:5)",
      ].join("\n"),
    );
    expect(diags.length).toBe(1);
    expect(diags[0].path).toBe("C:/path/to/app.test.ts");
    expect(diags[0].line).toBe(12);
    expect(diags[0].col).toBe(5);

    if (process.platform === "win32") {
      expect(isPathProtected(".ENV")).toBe(true);
    }
    const dir = createTempDir();
    expect(safeAbsPath("..foo.ts", dir)).toBe(join(dir, "..foo.ts"));
  });

  test("diagnostics_skeleton supports paths filter and maxBlocks", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "a.ts"), "const a = 1;\n");
    writeFileSync(join(dir, "b.ts"), "const b = 2;\n");
    const rawDiag = [
      "a.ts(1,1): error TS1000: Err A",
      "b.ts(1,1): error TS1001: Err B",
    ].join("\n");

    const res = await handleMcpRequest(
      {
        id: 10,
        method: "tools/call",
        params: {
          name: "diagnostics_skeleton",
          arguments: {
            cwd: dir,
            diagnosticsText: rawDiag,
            paths: ["a.ts"],
            maxBlocks: 1,
          },
        },
      },
      dir,
    );
    const payload = JSON.parse(
      (res?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { diagnostics: number; skeleton: string; truncated: boolean };
    expect(payload.diagnostics).toBe(1);
    expect(payload.truncated).toBe(false);
    expect(payload.skeleton).toContain("--- a.ts");
    expect(payload.skeleton).not.toContain("--- b.ts");
  });

  test("resources/list, resources/read, prompts/list, and prompts/get", async () => {
    const dir = createTempDir();
    const resList = await handleMcpRequest(
      { id: 11, method: "resources/list" },
      dir,
    );
    const resources = (resList?.result as { resources: Array<{ uri: string }> })
      .resources;
    expect(resources.map((r) => r.uri)).toEqual([
      "rpatch://protocol/spec",
      "rpatch://config",
      "rpatch://backups",
    ]);

    const specRead = await handleMcpRequest(
      {
        id: 12,
        method: "resources/read",
        params: { uri: "rpatch://protocol/spec" },
      },
      dir,
    );
    const specText = (specRead?.result as { contents: Array<{ text: string }> })
      .contents[0].text;
    expect(specText).toContain("SEARCH/REPLACE");

    const promptsList = await handleMcpRequest(
      { id: 13, method: "prompts/list" },
      dir,
    );
    const prompts = (
      promptsList?.result as { prompts: Array<{ name: string }> }
    ).prompts;
    expect(prompts.map((p) => p.name)).toEqual([
      "atomic-refactor",
      "fix-diagnostics",
      "revert-changes",
    ]);

    const promptGet = await handleMcpRequest(
      {
        id: 14,
        method: "prompts/get",
        params: { name: "atomic-refactor", arguments: { goal: "Rename API" } },
      },
      dir,
    );
    const msgText = (
      promptGet?.result as {
        messages: Array<{ content: { text: string } }>;
      }
    ).messages[0].content.text;
    expect(msgText).toContain("Rename API");
  });
});

describe("CLI mixed format & rpatch setup", () => {
  const cliPath = join(process.cwd(), "src", "cli.ts");

  test("CLI applies mixed SEARCH/REPLACE + Unified Diff in --agent mode", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, "b.ts"), "export const b = 1;\n");

    const mixed = [
      "--- a.ts",
      "<<<<<<< SEARCH",
      "export const a = 1;",
      "=======",
      "export const a = 2;",
      ">>>>>>> REPLACE",
      "",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1,1 +1,1 @@",
      "-export const b = 1;",
      "+export const b = 2;",
    ].join("\n");

    const proc = Bun.spawnSync([process.execPath, cliPath, "-", "--agent"], {
      cwd: dir,
      stdin: new TextEncoder().encode(mixed),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const report = JSON.parse(proc.stdout.toString()) as {
      ok: boolean;
      format: string;
    };
    expect(report.ok).toBe(true);
    expect(report.format).toBe("mixed");
    expect(readFileSync(join(dir, "a.ts"), "utf-8")).toBe(
      "export const a = 2;\n",
    );
    expect(readFileSync(join(dir, "b.ts"), "utf-8")).toBe(
      "export const b = 2;\n",
    );
  });

  test("rpatch setup installs valid Antigravity plugin locally and uninstalls cleanly", () => {
    const dir = createTempDir();

    const dry = runAgentSetup({
      target: "antigravity",
      local: true,
      dryRun: true,
      cwd: dir,
      nativeBinPath: null,
    });
    expect(dry.ok).toBe(true);
    expect(dry.written.length).toBe(8);
    expect(existsSync(join(dir, ".agents/plugins/rpatch/plugin.json"))).toBe(
      false,
    );

    const installed = runAgentSetup({
      target: "antigravity",
      local: true,
      cwd: dir,
      nativeBinPath: null,
    });
    expect(installed.ok).toBe(true);
    const pluginDir = join(dir, ".agents", "plugins", "rpatch");
    const pluginJson = JSON.parse(
      readFileSync(join(pluginDir, "plugin.json"), "utf-8"),
    ) as Record<string, unknown>;
    expect(Object.keys(pluginJson).sort()).toEqual([
      "author",
      "description",
      "displayName",
      "homepage",
      "name",
      "repository",
      "suggestedPrompts",
      "version",
    ]);

    const agentsMd = readFileSync(
      join(pluginDir, "rules", "AGENTS.md"),
      "utf-8",
    );
    expect(agentsMd.startsWith("---")).toBe(false);

    const mcpJson = JSON.parse(
      readFileSync(join(pluginDir, "mcp_config.json"), "utf-8"),
    ) as { mcpServers: { rpatch: { command: string; args: string[] } } };
    expect(mcpJson.mcpServers.rpatch.args).toContain("mcp");

    for (const skill of [
      "rpatch-atomic-edit",
      "rpatch-diagnostics-autofix",
      "rpatch-safe-rollback",
      "rpatch-review-workflow",
    ]) {
      expect(existsSync(join(pluginDir, "skills", skill, "SKILL.md"))).toBe(
        true,
      );
    }

    const nativeBin = "C:\\path\\to\\rpatch-native.exe";
    const nativeInstalled = runAgentSetup({
      target: "antigravity",
      local: true,
      cwd: dir,
      nativeBinPath: nativeBin,
    });
    expect(nativeInstalled.ok).toBe(true);
    expect(nativeInstalled.written.length).toBe(9);
    const nativeMcpJson = JSON.parse(
      readFileSync(join(pluginDir, "mcp_config.json"), "utf-8"),
    ) as {
      mcpServers: {
        rpatch: { command: string; args: string[] };
        "rpatch-native": { command: string; args: string[] };
      };
    };
    expect(nativeMcpJson.mcpServers["rpatch-native"]).toEqual({
      command: nativeBin,
      args: [],
    });
    const hooksJson = JSON.parse(
      readFileSync(join(pluginDir, "hooks.json"), "utf-8"),
    ) as {
      "rpatch-native-safety": {
        PreToolUse: Array<{
          matcher: string;
          hooks: Array<{ type: string; command: string; timeout: number }>;
        }>;
      };
    };
    expect(hooksJson["rpatch-native-safety"].PreToolUse[0].matcher).toBe(
      "run_command",
    );
    expect(
      hooksJson["rpatch-native-safety"].PreToolUse[0].hooks[0].command,
    ).toBe(`${nativeBin} hook pre-tool-use`);

    const cliRes = Bun.spawnSync(
      [process.execPath, cliPath, "setup", "antigravity", "--local", "--json"],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
    expect(cliRes.exitCode).toBe(0);
    const cliReport = JSON.parse(cliRes.stdout.toString()) as { ok: boolean };
    expect(cliReport.ok).toBe(true);

    const uninstalled = runAgentSetup({
      target: "antigravity",
      local: true,
      uninstall: true,
      cwd: dir,
    });
    expect(uninstalled.ok).toBe(true);
    expect(existsSync(pluginDir)).toBe(false);
  });
});
