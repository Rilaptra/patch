import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSkeleton, hashContent, parseDiagnostics } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rpatch-skeleton-test-"));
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

describe("diagnostics skeleton generator", () => {
  test("merges adjacent diagnostics, widens ambiguous windows, and includes SHA-256 hash", () => {
    const dir = createTempDir();
    const content = [
      "export function demo() {",
      "  const x = 1;",
      "  return x;",
      "}",
      "",
      "export function demoTwo() {",
      "  const x = 1;",
      "  return x;",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, "demo.ts"), content);

    const diagText = [
      "demo.ts(2,9): error TS6133: 'x' is declared but never read.",
      "demo.ts(3,10): error TS2322: Type mismatch.",
      "missing.ts(1,1): error TS2307: Missing module.",
    ].join("\n");

    const diags = parseDiagnostics(diagText);
    const res = buildSkeleton(diags, 1, dir);

    expect(res.files).toBe(1);
    expect(res.blocks).toBe(1);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain("File not found: missing.ts");
    expect(res.fileHashes["demo.ts"]).toBe(hashContent(content));
    expect(res.skeleton).toContain("--- demo.ts");
    expect(res.skeleton).toContain(`// sha256: ${hashContent(content)}`);
    expect(res.skeleton).toContain("<<<<<<< SEARCH");
    expect(res.skeleton).toContain("export function demo() {");
    expect(res.skeleton).toContain(">>>>>>> REPLACE");
  });
});
