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
  checkPathPolicy,
  createBackupArchive,
  DEFAULT_PROTECTED_PATHS,
  detectFormat,
  handleMcpRequest,
  hashContent,
  isPathProtected,
  loadConfig,
  parseAnyPatches,
  parseDiagnostics,
  restoreBackupArchive,
  reversePatches,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rpatch-adv-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("mixed format, RENAME, embedded SHA-256 & reversePatches", () => {
  test("parses mixed SEARCH/REPLACE + Unified Diff and extracts embedded sha256", () => {
    const dir = createTempDir();
    const aOrig = "export const a = 1;\n";
    const bOrig = "export const b = 1;\n";
    writeFileSync(join(dir, "a.ts"), aOrig);
    writeFileSync(join(dir, "b.ts"), bOrig);

    const mixedInput = [
      "--- a.ts",
      `// sha256: ${hashContent(aOrig)}`,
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

    expect(detectFormat(mixedInput)).toBe("mixed");
    const parsed = parseAnyPatches(mixedInput);
    expect(parsed.format).toBe("mixed");
    expect(parsed.errors).toEqual([]);
    expect(parsed.embeddedHashes["a.ts"]).toBe(hashContent(aOrig));
    expect(parsed.patches.map((p) => p.path)).toEqual(["a.ts", "b.ts"]);

    const applied = applyPatches(parsed.patches, {
      write: true,
      approved: null,
      baseDir: dir,
      expectedHashes: parsed.embeddedHashes,
    });
    expect(applied.every((r) => r.status === "changed")).toBe(true);
    expect(readFileSync(join(dir, "a.ts"), "utf-8")).toBe(
      "export const a = 2;\n",
    );
    expect(readFileSync(join(dir, "b.ts"), "utf-8")).toBe(
      "export const b = 2;\n",
    );

    const { patches: rev } = reversePatches(parsed.patches);
    const undone = applyPatches(rev, {
      write: true,
      approved: null,
      baseDir: dir,
    });
    expect(undone.every((r) => r.status === "changed")).toBe(true);
    expect(readFileSync(join(dir, "a.ts"), "utf-8")).toBe(aOrig);
    expect(readFileSync(join(dir, "b.ts"), "utf-8")).toBe(bOrig);
  });

  test("supports RENAME in SEARCH/REPLACE and git unified diff + manifest rollback", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "old.ts"), "export const x = 1;\n");
    writeFileSync(join(dir, "drop.ts"), "export const drop = true;\n");

    const patchText = [
      "--- old.ts",
      ">>>>>>> RENAME moved/new.ts",
      "<<<<<<< SEARCH",
      "export const x = 1;",
      "=======",
      "export const x = 42;",
      ">>>>>>> REPLACE",
      "",
      "--- fresh.ts",
      "<<<<<<< SEARCH",
      "=======",
      "export const fresh = true;",
      ">>>>>>> REPLACE",
      "",
      "--- drop.ts",
      ">>>>>>> DELETE",
    ].join("\n");

    const { patches, errors } = parseAnyPatches(patchText);
    expect(errors).toEqual([]);

    const archivePath = join(dir, ".rpatch-backup-test.tar.gz");
    const backup = await createBackupArchive(patches, dir, archivePath);
    expect(backup).not.toBeNull();

    const res = applyPatches(patches, {
      write: true,
      approved: null,
      baseDir: dir,
    });
    expect(res.every((r) => r.status === "changed")).toBe(true);
    expect(existsSync(join(dir, "old.ts"))).toBe(false);
    expect(readFileSync(join(dir, "moved/new.ts"), "utf-8")).toBe(
      "export const x = 42;\n",
    );
    expect(existsSync(join(dir, "fresh.ts"))).toBe(true);
    expect(existsSync(join(dir, "drop.ts"))).toBe(false);

    const restored = await restoreBackupArchive(archivePath, dir);
    expect(restored.ok).toBe(true);
    expect(readFileSync(join(dir, "old.ts"), "utf-8")).toBe(
      "export const x = 1;\n",
    );
    expect(readFileSync(join(dir, "drop.ts"), "utf-8")).toBe(
      "export const drop = true;\n",
    );
    expect(existsSync(join(dir, "moved/new.ts"))).toBe(false);
    expect(existsSync(join(dir, "fresh.ts"))).toBe(false);
  });
});

describe("protected path guardrails & polyglot diagnostics", () => {
  test("blocks protected files while honoring negation and .rpatchrc.json", () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, ".rpatchrc.json"),
      JSON.stringify({
        protectedPaths: [".env", ".env.*", "!.env.example", "secrets/**"],
      }),
    );
    const cfg = loadConfig(dir);
    expect(isPathProtected(".env", DEFAULT_PROTECTED_PATHS)).toBe(true);
    expect(isPathProtected(".env.local", DEFAULT_PROTECTED_PATHS)).toBe(true);
    expect(isPathProtected(".env.example", DEFAULT_PROTECTED_PATHS)).toBe(
      false,
    );
    expect(isPathProtected("bun.lock", DEFAULT_PROTECTED_PATHS)).toBe(true);

    const err = checkPathPolicy("secrets/key.txt", {
      protectedPaths: cfg.protectedPaths,
      allowProtected: false,
    });
    expect(err).toContain("Blocked protected path");

    const overridden = checkPathPolicy("secrets/key.txt", {
      protectedPaths: cfg.protectedPaths,
      allowProtected: true,
    });
    expect(overridden).toBeNull();
  });

  test("parses ruff, mypy, pyright, dotnet C#, and bun test diagnostics", () => {
    const raw = [
      "app/main.py:12:5: F401 `os` imported but unused",
      "app/types.py:20: error: Incompatible return value type [return-value]",
      '  app/check.py:8:3 - error: Argument of type "int" cannot be assigned (reportArgumentType)',
      "Program.cs(14,9): error CS0103: The name 'foo' does not exist in the current context [App.csproj]",
      "(fail) math adds numbers [1.20ms]",
      "error: expect(received).toBe(expected)",
      "    at tests/math.test.ts:9:17",
    ].join("\n");

    const diags = parseDiagnostics(raw);
    expect(diags.map((d) => d.source)).toEqual([
      "ruff",
      "mypy",
      "pyright",
      "dotnet",
      "bun-test",
    ]);
    expect(diags[0]).toMatchObject({
      path: "app/main.py",
      line: 12,
      rule: "F401",
    });
    expect(diags[3]).toMatchObject({
      path: "Program.cs",
      line: 14,
      rule: "CS0103",
    });
    expect(diags[4]).toMatchObject({ path: "tests/math.test.ts", line: 9 });
  });
});

describe("MCP server protocol & CLI v1.1 flags", () => {
  const cliPath = join(process.cwd(), "src", "cli.ts");

  test("handles initialize, tools/list, apply_patch, and undo_patch via handleMcpRequest", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "mcp.ts"), "export const v = 1;\n");

    const initRes = await handleMcpRequest(
      { id: 1, method: "initialize" },
      dir,
    );
    expect(
      (initRes?.result as { serverInfo: { name: string } }).serverInfo.name,
    ).toBe("@rilaptra/patch");

    const listRes = await handleMcpRequest(
      { id: 2, method: "tools/list" },
      dir,
    );
    const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toContain("apply_patch");
    expect(tools.map((t) => t.name)).toContain("undo_patch");

    const applyRes = await handleMcpRequest(
      {
        id: 3,
        method: "tools/call",
        params: {
          name: "apply_patch",
          arguments: {
            cwd: dir,
            backup: true,
            patch: [
              "--- mcp.ts",
              "<<<<<<< SEARCH",
              "export const v = 1;",
              "=======",
              "export const v = 2;",
              ">>>>>>> REPLACE",
            ].join("\n"),
          },
        },
      },
      dir,
    );
    expect((applyRes?.result as { isError: boolean }).isError).toBe(false);
    expect(readFileSync(join(dir, "mcp.ts"), "utf-8")).toBe(
      "export const v = 2;\n",
    );

    const undoRes = await handleMcpRequest(
      {
        id: 4,
        method: "tools/call",
        params: { name: "undo_patch", arguments: { cwd: dir } },
      },
      dir,
    );
    expect((undoRes?.result as { isError: boolean }).isError).toBe(false);
    expect(readFileSync(join(dir, "mcp.ts"), "utf-8")).toBe(
      "export const v = 1;\n",
    );
  });

  test("CLI --verify + --rollback-on-fail rolls back automatically on failure", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "calc.ts"), "export const ok = true;\n");

    const patchText = [
      "--- calc.ts",
      "<<<<<<< SEARCH",
      "export const ok = true;",
      "=======",
      "export const ok = false;",
      ">>>>>>> REPLACE",
    ].join("\n");

    const proc = Bun.spawnSync(
      [
        process.execPath,
        cliPath,
        "-",
        "--agent",
        `--verify="${process.execPath}" -e "process.exit(1)"`,
        "--rollback-on-fail",
      ],
      {
        cwd: dir,
        stdin: new TextEncoder().encode(patchText),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(1);
    const report = JSON.parse(proc.stdout.toString()) as {
      ok: boolean;
      verification: { ok: boolean; rolledBack: boolean };
    };
    expect(report.ok).toBe(false);
    expect(report.verification.ok).toBe(false);
    expect(report.verification.rolledBack).toBe(true);
    expect(readFileSync(join(dir, "calc.ts"), "utf-8")).toBe(
      "export const ok = true;\n",
    );
  });
});
