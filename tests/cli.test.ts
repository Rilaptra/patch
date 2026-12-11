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

import { hashContent, parseArgs, shouldRunHeadless } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rpatch-cli-test-"));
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

describe("CLI flags & headless decision", () => {
  test("parseArgs supports all flags including --jsonl, --expected-hash, --backup, --from-check, --from-git", () => {
    const agentParsed = parseArgs(["patch.md", "--agent"]);
    expect(agentParsed.input).toBe("patch.md");
    expect(agentParsed.flags.agent).toBe(true);
    expect(agentParsed.flags.yes).toBe(true);
    expect(agentParsed.flags.json).toBe(true);
    expect(agentParsed.flags.atomic).toBe(true);

    const granular = parseArgs([
      "-",
      "--dry-run",
      "--jsonl",
      "--exact",
      "--ui",
      "--cwd=/tmp/worktree",
      "--expected-hash=src/a.ts:abc123",
      "--backup=snap.tar.gz",
      "--from-check=tsc",
      "--from-git",
    ]);
    expect(granular.input).toBe("-");
    expect(granular.flags.dryRun).toBe(true);
    expect(granular.flags.jsonl).toBe(true);
    expect(granular.flags.exact).toBe(true);
    expect(granular.flags.ui).toBe(true);
    expect(granular.flags.cwd).toBe("/tmp/worktree");
    expect(granular.flags.expectedHash).toEqual({ "src/a.ts": "abc123" });
    expect(granular.flags.backup).toBe("snap.tar.gz");
    expect(granular.flags.fromCheck).toBe("tsc");
    expect(granular.flags.fromGit).toBe(true);
  });

  test("shouldRunHeadless handles TTY, non-TTY, agent env vars, and --ui override", () => {
    const baseFlags = parseArgs(["patch.md"]).flags;
    expect(shouldRunHeadless(baseFlags, {}, true)).toBe(false);
    expect(shouldRunHeadless(baseFlags, {}, false)).toBe(true);
    expect(shouldRunHeadless(baseFlags, { AGENT: "1" }, true)).toBe(true);
    expect(shouldRunHeadless(baseFlags, { ERZYSH_AI_AGENT: "1" }, true)).toBe(
      true,
    );
    expect(shouldRunHeadless(baseFlags, { PATCH_AGENT: "1" }, true)).toBe(true);
    expect(shouldRunHeadless(baseFlags, { CI: "true" }, true)).toBe(true);

    const uiForced = parseArgs(["patch.md", "--ui"]).flags;
    expect(shouldRunHeadless(uiForced, { AGENT: "1", CI: "true" }, false)).toBe(
      false,
    );

    const jsonlFlags = parseArgs(["patch.md", "--jsonl"]).flags;
    expect(shouldRunHeadless(jsonlFlags, {}, true)).toBe(true);
  });
});

describe("rpatch CLI end-to-end", () => {
  const cliPath = join(process.cwd(), "src", "cli.ts");

  test("applies patch in --agent mode, emits fileHash in --dry-run --json, and supports --backup", () => {
    const dir = createTempDir();
    const targetFile = join(dir, "hello.ts");
    const initial = "export const msg = 'old';\n";
    writeFileSync(targetFile, initial);

    const patchFile = join(dir, "ok.patch.md");
    writeFileSync(
      patchFile,
      [
        "--- hello.ts",
        "<<<<<<< SEARCH",
        "export const msg = 'old';",
        "=======",
        "export const msg = 'new';",
        ">>>>>>> REPLACE",
      ].join("\n"),
    );

    const dryProc = Bun.spawnSync(
      [process.execPath, cliPath, patchFile, "--dry-run", "--json"],
      {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(dryProc.exitCode).toBe(0);
    const dryJson = JSON.parse(dryProc.stdout.toString()) as {
      ok: boolean;
      mode: string;
      summary: { changed: number; failed: number };
      files: Array<{ fileHash: string }>;
    };
    expect(dryJson.ok).toBe(true);
    expect(dryJson.mode).toBe("dry-run");
    expect(dryJson.summary.changed).toBe(1);
    expect(dryJson.files[0]?.fileHash).toBe(hashContent(initial));
    expect(readFileSync(targetFile, "utf-8")).toBe(initial);

    const backupPath = join(dir, "before.tar.gz");
    const applyProc = Bun.spawnSync(
      [
        process.execPath,
        cliPath,
        patchFile,
        "--agent",
        `--backup=${backupPath}`,
      ],
      {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(applyProc.exitCode).toBe(0);
    const applyJson = JSON.parse(applyProc.stdout.toString()) as {
      ok: boolean;
      mode: string;
      atomic: boolean;
      aborted: boolean;
      backupPath: string;
      summary: { changed: number; failed: number };
    };
    expect(applyJson.ok).toBe(true);
    expect(applyJson.mode).toBe("apply");
    expect(applyJson.atomic).toBe(true);
    expect(applyJson.aborted).toBe(false);
    expect(applyJson.backupPath).toBe(backupPath);
    expect(existsSync(backupPath)).toBe(true);
    expect(readFileSync(targetFile, "utf-8")).toBe(
      "export const msg = 'new';\n",
    );
  });

  test("aborts atomically in --agent mode and returns nearestMatch on failure", () => {
    const dir = createTempDir();
    const firstFile = join(dir, "first.ts");
    const secondFile = join(dir, "second.ts");
    writeFileSync(firstFile, "export const a = 1;\n");
    writeFileSync(secondFile, "export const betaValue = 2;\n");

    const patchFile = join(dir, "atomic-fail.patch.md");
    writeFileSync(
      patchFile,
      [
        "--- first.ts",
        "<<<<<<< SEARCH",
        "export const a = 1;",
        "=======",
        "export const a = 999;",
        ">>>>>>> REPLACE",
        "",
        "--- second.ts",
        "<<<<<<< SEARCH",
        "export const betaValue = 999;",
        "=======",
        "export const betaValue = 3;",
        ">>>>>>> REPLACE",
      ].join("\n"),
    );

    const proc = Bun.spawnSync(
      [process.execPath, cliPath, patchFile, "--agent"],
      {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(1);
    const report = JSON.parse(proc.stdout.toString()) as {
      ok: boolean;
      atomic: boolean;
      aborted: boolean;
      summary: { changed: number; failed: number };
      files: Array<{
        ops: Array<{ nearestMatch?: { line: number; snippet: string[] } }>;
      }>;
    };
    expect(report.ok).toBe(false);
    expect(report.atomic).toBe(true);
    expect(report.aborted).toBe(true);
    expect(report.summary.changed).toBe(1);
    expect(report.summary.failed).toBe(1);
    expect(report.files[1]?.ops[0]?.nearestMatch?.line).toBe(1);
    expect(readFileSync(firstFile, "utf-8")).toBe("export const a = 1;\n");
  });

  test("streams valid NDJSON via --jsonl (parsed with Bun.JSONL) and supports stdin + --cwd", () => {
    const workDir = createTempDir();
    const targetDir = createTempDir();
    writeFileSync(
      join(targetDir, "worker.ts"),
      "export const state = 'idle';\n",
    );

    const stdinPatch = [
      "--- worker.ts",
      "<<<<<<< SEARCH",
      "export const state = 'idle';",
      "=======",
      "export const state = 'done';",
      ">>>>>>> REPLACE",
    ].join("\n");

    const proc = Bun.spawnSync(
      [
        process.execPath,
        cliPath,
        "-",
        "--yes",
        "--jsonl",
        `--cwd=${targetDir}`,
      ],
      {
        cwd: workDir,
        stdin: new TextEncoder().encode(stdinPatch),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(0);

    const events = Bun.JSONL.parse(proc.stdout.toString()) as Array<{
      event: string;
      ok?: boolean;
    }>;
    expect(events.map((e) => e.event)).toEqual(["start", "file", "summary"]);
    expect(events[2]?.ok).toBe(true);
    expect(readFileSync(join(targetDir, "worker.ts"), "utf-8")).toBe(
      "export const state = 'done';\n",
    );
  });
});
