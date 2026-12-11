import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type {
  BackupArchiveInfo,
  BackupManifest,
  BackupResult,
  FilePatch,
  Op,
  RestoreResult,
} from "../types.js";
import { safeAbsPath } from "../utils/path.js";

export const BACKUP_MANIFEST_NAME = ".rpatch-manifest.json";

export async function createBackupArchive(
  patches: FilePatch[],
  baseDir: string,
  outPath: string,
): Promise<BackupResult | null> {
  const entries: Record<string, Uint8Array | string> = {};
  const files: string[] = [];
  const manifest: BackupManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    modified: [],
    deleted: [],
    created: [],
    renamed: [],
  };

  for (const patch of patches) {
    const abs = safeAbsPath(patch.path, baseDir);
    if (!abs) continue;

    const isCreate = patch.ops.some((o) => o.kind === "create");
    const isDelete = patch.ops.some((o) => o.kind === "delete");
    const renameOp = patch.ops.find((o) => o.kind === "rename");

    if (isCreate && !existsSync(abs)) {
      manifest.created.push(patch.path);
      continue;
    }

    if (existsSync(abs)) {
      entries[patch.path] = new Uint8Array(readFileSync(abs));
      files.push(patch.path);
      if (renameOp && renameOp.kind === "rename") {
        manifest.renamed.push({ from: patch.path, to: renameOp.to });
      } else if (isDelete) {
        manifest.deleted.push(patch.path);
      } else {
        manifest.modified.push(patch.path);
      }
    }
  }

  if (files.length === 0 && manifest.created.length === 0) return null;

  entries[BACKUP_MANIFEST_NAME] = JSON.stringify(manifest, null, 2);
  mkdirSync(dirname(outPath), { recursive: true });
  const archive = new Bun.Archive(entries, { compress: "gzip" });
  const bytes = await archive.bytes();
  await Bun.write(outPath, bytes);
  return { path: outPath, files };
}

export function findLatestBackup(baseDir = process.cwd()): string | null {
  if (!existsSync(baseDir)) return null;
  const candidates = readdirSync(baseDir)
    .filter((name) => /^\.rpatch-backup-.*\.tar\.gz$/.test(name))
    .map((name) => {
      const full = join(baseDir, name);
      return { full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.full ?? null;
}

export async function listBackups(
  baseDir = process.cwd(),
  limit = 10,
): Promise<BackupArchiveInfo[]> {
  if (!existsSync(baseDir)) return [];
  const entries = readdirSync(baseDir)
    .filter((name) => /^\.rpatch-backup-.*\.tar\.gz$/.test(name))
    .map((name) => {
      const full = join(baseDir, name);
      const st = statSync(full);
      return { name, full, sizeBytes: st.size, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(1, limit));

  const results: BackupArchiveInfo[] = [];
  for (const item of entries) {
    let manifest: BackupManifest | null = null;
    try {
      const bytes = await Bun.file(item.full).bytes();
      const fileMap = await new Bun.Archive(bytes).files();
      const mf = fileMap.get(BACKUP_MANIFEST_NAME);
      if (mf) {
        manifest = JSON.parse(await mf.text()) as BackupManifest;
      }
    } catch {
      manifest = null;
    }
    results.push({
      path: item.full,
      name: item.name,
      sizeBytes: item.sizeBytes,
      mtime: new Date(item.mtimeMs).toISOString(),
      manifest,
    });
  }
  return results;
}

export async function restoreBackupArchive(
  archivePath: string,
  baseDir = process.cwd(),
): Promise<RestoreResult> {
  const restored: string[] = [];
  const removed: string[] = [];
  const errors: string[] = [];

  if (!existsSync(archivePath)) {
    return {
      ok: false,
      archivePath,
      restored,
      removed,
      errors: [`Backup archive not found: ${archivePath}`],
    };
  }

  const bytes = await Bun.file(archivePath).bytes();
  const fileMap = await new Bun.Archive(bytes).files();

  const manifestFile = fileMap.get(BACKUP_MANIFEST_NAME);
  let manifest: BackupManifest | null = null;
  if (manifestFile) {
    try {
      manifest = JSON.parse(await manifestFile.text()) as BackupManifest;
    } catch {
      errors.push(
        "Failed to parse backup manifest — restoring archive entries only",
      );
    }
  }

  if (manifest) {
    for (const createdRel of manifest.created) {
      const abs = safeAbsPath(createdRel, baseDir);
      if (!abs) {
        errors.push(`Skipped unsafe created path: ${createdRel}`);
        continue;
      }
      if (existsSync(abs)) {
        rmSync(abs);
        removed.push(createdRel);
      }
    }
    for (const moved of manifest.renamed) {
      const toAbs = safeAbsPath(moved.to, baseDir);
      if (toAbs && existsSync(toAbs)) {
        rmSync(toAbs);
        removed.push(moved.to);
      }
    }
  }

  for (const [relPath, entry] of fileMap) {
    if (relPath === BACKUP_MANIFEST_NAME) continue;
    const abs = safeAbsPath(relPath, baseDir);
    if (!abs) {
      errors.push(`Skipped unsafe archive entry: ${relPath}`);
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, new Uint8Array(await entry.arrayBuffer()));
    restored.push(relPath);
  }

  return {
    ok: errors.length === 0,
    archivePath,
    restored,
    removed,
    errors,
  };
}

export function reversePatches(patches: FilePatch[]): {
  patches: FilePatch[];
  warnings: string[];
} {
  const reversed: FilePatch[] = [];
  const warnings: string[] = [];

  for (const patch of [...patches].reverse()) {
    const revOps: Op[] = [];
    let targetPath = patch.path;

    for (const op of [...patch.ops].reverse()) {
      if (op.kind === "replace") {
        revOps.push({
          kind: "replace",
          search: [...op.replace],
          replace: [...op.search],
          lineHint: op.lineHint,
          headerText: op.headerText ? `${op.headerText} (reversed)` : undefined,
        });
      } else if (op.kind === "create") {
        revOps.push({ kind: "delete" });
      } else if (op.kind === "rename") {
        revOps.push({ kind: "rename", to: patch.path });
        targetPath = op.to;
      } else if (op.kind === "delete") {
        warnings.push(
          `Cannot reverse DELETE for ${patch.path} without a backup archive`,
        );
      }
    }

    if (revOps.length > 0) {
      reversed.push({ path: targetPath, ops: revOps, format: patch.format });
    }
  }

  return { patches: reversed, warnings };
}
