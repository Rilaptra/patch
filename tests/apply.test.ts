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
  hashContent,
  parseSearchReplace,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rpatch-apply-test-"));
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

describe("applyPatches engine", () => {
  test("supports modify (exact & fuzzy), create, delete, and exact rejection", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "sample.ts"), "const   x = 1;\nconst y = 2;\n");
    writeFileSync(join(dir, "remove.ts"), "export const gone = true;\n");

    const patchText = [
      "--- sample.ts",
      "<<<<<<< SEARCH",
      "const x = 1;",
      "=======",
      "const x = 10;",
      ">>>>>>> REPLACE",
      "",
      "--- created.ts",
      "<<<<<<< SEARCH",
      "=======",
      "export const created = true;",
      ">>>>>>> REPLACE",
      "",
      "--- remove.ts",
      ">>>>>>> DELETE",
    ].join("\n");

    const { patches, errors } = parseSearchReplace(patchText.split("\n"));
    expect(errors).toEqual([]);

    const exactPreview = applyPatches(patches, {
      write: false,
      approved: null,
      exact: true,
      baseDir: dir,
    });
    expect(exactPreview[0]?.status).toBe("error");
    expect(exactPreview[0]?.ops[0]?.nearestMatch?.line).toBe(1);

    const applied = applyPatches(patches, {
      write: true,
      approved: null,
      exact: false,
      baseDir: dir,
    });
    expect(applied.map((r) => r.status)).toEqual([
      "changed",
      "changed",
      "changed",
    ]);
    expect(applied[0]?.fileHash).toBe(
      hashContent("const   x = 1;\nconst y = 2;\n"),
    );
    expect(applied[0]?.afterHash).toBe(
      hashContent("const x = 10;\nconst y = 2;\n"),
    );
    expect(readFileSync(join(dir, "sample.ts"), "utf-8")).toBe(
      "const x = 10;\nconst y = 2;\n",
    );
    expect(readFileSync(join(dir, "created.ts"), "utf-8")).toBe(
      "export const created = true;\n",
    );
    expect(existsSync(join(dir, "remove.ts"))).toBe(false);
  });

  test("enforces optimistic concurrency via Bun.SHA256 expectedHashes", () => {
    const dir = createTempDir();
    const original = "export const version = 1;\n";
    writeFileSync(join(dir, "ver.ts"), original);

    const patchText = [
      "--- ver.ts",
      "<<<<<<< SEARCH",
      "export const version = 1;",
      "=======",
      "export const version = 2;",
      ">>>>>>> REPLACE",
    ].join("\n");
    const { patches } = parseSearchReplace(patchText.split("\n"));

    const conflict = applyPatches(patches, {
      write: true,
      approved: null,
      baseDir: dir,
      expectedHashes: { "ver.ts": "0".repeat(64) },
    });
    expect(conflict[0]?.status).toBe("error");
    expect(conflict[0]?.error).toContain("SHA-256 conflict");
    expect(readFileSync(join(dir, "ver.ts"), "utf-8")).toBe(original);

    const ok = applyPatches(patches, {
      write: true,
      approved: null,
      baseDir: dir,
      expectedHashes: { "ver.ts": hashContent(original) },
    });
    expect(ok[0]?.status).toBe("changed");
    expect(readFileSync(join(dir, "ver.ts"), "utf-8")).toBe(
      "export const version = 2;\n",
    );
  });

  test("creates a valid gzip tarball backup via Bun.Archive", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    const { patches } = parseSearchReplace([
      "--- a.ts",
      "<<<<<<< SEARCH",
      "export const a = 1;",
      "=======",
      "export const a = 2;",
      ">>>>>>> REPLACE",
    ]);

    const backupFile = join(dir, "backup.tar.gz");
    const backup = await createBackupArchive(patches, dir, backupFile);
    expect(backup).not.toBeNull();
    expect(backup?.files).toEqual(["a.ts"]);
    expect(existsSync(backupFile)).toBe(true);

    const bytes = await Bun.file(backupFile).bytes();
    const extracted = await new Bun.Archive(bytes).files();
    const entry = extracted.get("a.ts");
    expect(entry).toBeDefined();
    expect(await entry!.text()).toBe("export const a = 1;\n");
  });
});
