import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative } from "node:path";

import type {
  ApplyOptions,
  FileApplyResult,
  FilePatch,
  MatchType,
  NearestMatch,
  OpResult,
  ReplaceOp,
} from "../types.js";
import { checkPathPolicy } from "../utils/config.js";
import { detectEol, hashContent, opId, safeAbsPath } from "../utils/path.js";

export { createBackupArchive } from "./rollback.js";

export type EqFn = (a: string, b: string) => boolean;

export const eqExact: EqFn = (a, b) => a === b;
export const eqTrimmed: EqFn = (a, b) => a.trim() === b.trim();
export const eqCollapsed: EqFn = (a, b) =>
  a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

export function findPositions(
  hay: string[],
  needle: string[],
  eq: EqFn,
): number[] {
  const res: number[] = [];
  if (needle.length === 0 || hay.length < needle.length) return res;
  outer: for (let p = 0; p <= hay.length - needle.length; p++) {
    for (let i = 0; i < needle.length; i++) {
      if (!eq(hay[p + i], needle[i])) continue outer;
    }
    res.push(p);
  }
  return res;
}

function lineSimilarity(a: string, b: string): number {
  const ta = a.trim();
  const tb = b.trim();
  if (ta === tb) return 1;
  if (!ta || !tb) return 0;
  const tokA = new Set(ta.split(/\s+/));
  const tokB = new Set(tb.split(/\s+/));
  let overlap = 0;
  for (const tok of tokA) {
    if (tokB.has(tok)) overlap++;
  }
  const union = tokA.size + tokB.size - overlap;
  return union === 0 ? 0 : overlap / union;
}

export function findNearestMatch(
  hay: string[],
  needle: string[],
): NearestMatch | undefined {
  if (hay.length === 0 || needle.length === 0) return undefined;
  const winSize = Math.min(needle.length, hay.length);
  const maxStart = Math.max(0, hay.length - winSize);

  let bestPos = -1;
  let bestScore = 0;

  for (let p = 0; p <= maxStart; p++) {
    let sum = 0;
    for (let i = 0; i < winSize; i++) {
      sum += lineSimilarity(hay[p + i], needle[i]);
    }
    const score = sum / needle.length;
    if (score > bestScore) {
      bestScore = score;
      bestPos = p;
    }
  }

  if (bestPos === -1 || bestScore < 0.25) return undefined;

  const snippetStart = Math.max(0, bestPos - 1);
  const snippetEnd = Math.min(hay.length, bestPos + Math.min(winSize, 10) + 1);
  return {
    line: bestPos + 1,
    score: Number(bestScore.toFixed(2)),
    snippet: hay.slice(snippetStart, snippetEnd),
  };
}

export function applyReplaceOp(
  fileLines: string[],
  op: ReplaceOp,
  displayPath: string,
  exact = false,
): {
  ok: boolean;
  error?: string;
  matchType?: MatchType;
  nearestMatch?: NearestMatch;
} {
  if (op.search.length === 0) {
    if (op.lineHint === undefined) {
      return {
        ok: false,
        error: "Empty SEARCH block — only valid when creating a new file",
      };
    }
    const at = Math.max(0, Math.min(op.lineHint, fileLines.length));
    fileLines.splice(at, 0, ...op.replace);
    return { ok: true };
  }

  const strategies: Array<{ type: MatchType; eq: EqFn }> = exact
    ? [{ type: "exact", eq: eqExact }]
    : [
        { type: "exact", eq: eqExact },
        { type: "trimmed", eq: eqTrimmed },
        { type: "collapsed", eq: eqCollapsed },
      ];

  for (const st of strategies) {
    const positions = findPositions(fileLines, op.search, st.eq);
    if (positions.length === 0) continue;
    let pos = positions[0];
    if (positions.length > 1) {
      if (op.lineHint !== undefined) {
        pos = positions.reduce(
          (best, p) =>
            Math.abs(p - op.lineHint!) < Math.abs(best - op.lineHint!)
              ? p
              : best,
          positions[0],
        );
      } else {
        return {
          ok: false,
          error: `SEARCH matched at ${positions.length} locations (lines ${positions.map((p) => p + 1).join(", ")}) — add more context lines to make it unique`,
        };
      }
    }
    let replacement = op.replace;
    if (st.type === "trimmed" || st.type === "collapsed") {
      const idx = op.search.findIndex((line) => line.trim().length > 0);
      if (idx !== -1) {
        const targetIndent = fileLines[pos + idx].match(/^\s*/)?.[0] ?? "";
        const searchIndent = op.search[idx].match(/^\s*/)?.[0] ?? "";
        if (targetIndent !== searchIndent) {
          replacement = op.replace.map((line) => {
            if (!line.trim()) return line;
            if (line.startsWith(searchIndent)) {
              return targetIndent + line.slice(searchIndent.length);
            }
            return targetIndent + line.trimStart();
          });
        }
      }
    }
    fileLines.splice(pos, op.search.length, ...replacement);
    return { ok: true, matchType: st.type };
  }

  return {
    ok: false,
    error: `SEARCH block not found in ${displayPath}`,
    nearestMatch: findNearestMatch(fileLines, op.search),
  };
}

export function applyPatches(
  patches: FilePatch[],
  opts: ApplyOptions,
): FileApplyResult[] {
  const results: FileApplyResult[] = [];
  const baseDir = opts.baseDir ?? process.cwd();
  const expectedHashes = opts.expectedHashes;

  patches.forEach((patch, fileIdx) => {
    const action: FileApplyResult["action"] = patch.ops.some(
      (o) => o.kind === "create",
    )
      ? "create"
      : patch.ops.some((o) => o.kind === "delete")
        ? "delete"
        : patch.ops.some((o) => o.kind === "rename")
          ? "rename"
          : "modify";

    const abs = safeAbsPath(patch.path, baseDir);
    if (!abs) {
      results.push({
        path: patch.path,
        status: "error",
        ops: [],
        action,
        error: "Invalid path or outside target root directory",
      });
      return;
    }

    const relForPolicy = relative(baseDir, abs).replace(/\\/g, "/");
    const policyErr = checkPathPolicy(relForPolicy, opts.pathPolicy);
    if (policyErr) {
      results.push({
        path: patch.path,
        status: "error",
        ops: [],
        action,
        error: policyErr,
      });
      return;
    }

    let lines: string[] | null = null;
    let eol: "\r\n" | "\n" = "\n";
    let endsNL = true;
    let failed = false;
    let deleteFlag = false;
    let renameTarget: string | null = null;
    let fileHash: string | undefined;
    let rawOnDisk: string | null = null;
    const opResults: OpResult[] = [];

    const expected =
      expectedHashes?.[patch.path] ??
      (patches.length === 1 ? expectedHashes?.["*"] : undefined);

    if (existsSync(abs)) {
      rawOnDisk = readFileSync(abs, "utf-8");
      fileHash = hashContent(rawOnDisk);
      if (expected && fileHash !== expected.toLowerCase()) {
        results.push({
          path: patch.path,
          status: "error",
          ops: [],
          action,
          fileHash,
          error: `SHA-256 conflict: expected ${expected.toLowerCase()}, found ${fileHash}`,
        });
        return;
      }
    } else if (expected) {
      results.push({
        path: patch.path,
        status: "error",
        ops: [],
        action,
        error: `SHA-256 conflict: expected ${expected.toLowerCase()}, but file does not exist`,
      });
      return;
    }

    const ensureLoaded = (): boolean => {
      if (lines !== null) return true;
      if (rawOnDisk === null) {
        if (!existsSync(abs)) return false;
        rawOnDisk = readFileSync(abs, "utf-8");
      }
      const raw = rawOnDisk;
      eol = detectEol(raw);
      const norm = raw.replace(/\r\n/g, "\n");
      endsNL = norm.endsWith("\n");
      lines = norm.split("\n");
      if (endsNL) lines.pop();
      return true;
    };

    patch.ops.forEach((op, opIdx) => {
      const id = opId(fileIdx, opIdx);
      if (opts.approved !== null && !opts.approved.has(id)) return;
      if (failed) {
        opResults.push({
          id,
          ok: false,
          error: "Skipped: a previous block in this file failed",
        });
        return;
      }

      if (op.kind === "create") {
        if (lines !== null || existsSync(abs)) {
          opResults.push({
            id,
            ok: false,
            error: "File already exists — create aborted",
          });
          failed = true;
          return;
        }
        lines = [...op.content];
        eol = "\n";
        endsNL = true;
        opResults.push({ id, ok: true });
        return;
      }

      if (op.kind === "delete") {
        if (!existsSync(abs)) {
          opResults.push({ id, ok: false, error: "File not found" });
          failed = true;
          return;
        }
        deleteFlag = true;
        opResults.push({ id, ok: true });
        return;
      }

      if (op.kind === "rename") {
        if (!existsSync(abs)) {
          opResults.push({ id, ok: false, error: "File not found" });
          failed = true;
          return;
        }
        const destAbs = safeAbsPath(op.to, baseDir);
        if (!destAbs) {
          opResults.push({
            id,
            ok: false,
            error: "Invalid rename destination path",
          });
          failed = true;
          return;
        }
        const destRelForPolicy = relative(baseDir, destAbs).replace(/\\/g, "/");
        const destPolicyErr = checkPathPolicy(
          destRelForPolicy,
          opts.pathPolicy,
        );
        if (destPolicyErr) {
          opResults.push({ id, ok: false, error: destPolicyErr });
          failed = true;
          return;
        }
        const isCaseOnlyRename =
          process.platform === "win32" &&
          destAbs.toLowerCase() === abs.toLowerCase() &&
          destAbs !== abs;
        if (existsSync(destAbs) && destAbs !== abs && !isCaseOnlyRename) {
          opResults.push({
            id,
            ok: false,
            error: `Destination already exists: ${op.to}`,
          });
          failed = true;
          return;
        }
        renameTarget = op.to;
        opResults.push({ id, ok: true });
        return;
      }

      if (!ensureLoaded()) {
        opResults.push({ id, ok: false, error: "File not found" });
        failed = true;
        return;
      }
      const r = applyReplaceOp(lines!, op, patch.path, Boolean(opts.exact));
      opResults.push({
        id,
        ok: r.ok,
        error: r.error,
        matchType: r.matchType,
        nearestMatch: r.nearestMatch,
      });
      if (!r.ok) failed = true;
    });

    if (opResults.length === 0) {
      results.push({
        path: patch.path,
        status: "skipped",
        ops: [],
        action,
        fileHash,
      });
      return;
    }
    if (failed) {
      results.push({
        path: patch.path,
        status: "error",
        ops: opResults,
        action,
        fileHash,
        error: "One or more blocks failed — file was not modified",
      });
      return;
    }

    let afterHash: string | undefined;
    const finalAbs = renameTarget
      ? (safeAbsPath(renameTarget, baseDir) ?? abs)
      : abs;

    const isCaseOnlyRename =
      Boolean(renameTarget) &&
      process.platform === "win32" &&
      finalAbs.toLowerCase() === abs.toLowerCase() &&
      finalAbs !== abs;

    if (!deleteFlag && lines !== null) {
      const body = (lines as string[]).join("\n") + (endsNL ? "\n" : "");
      const finalText =
        (eol as "\r\n" | "\n") === "\r\n" ? body.replace(/\n/g, "\r\n") : body;
      afterHash = hashContent(finalText);
      if (opts.write) {
        mkdirSync(dirname(finalAbs), { recursive: true });
        const tmpAbs = `${finalAbs}.rpatch.tmp.${process.pid}.${Date.now()}`;
        try {
          writeFileSync(tmpAbs, finalText);
          if (isCaseOnlyRename && existsSync(abs)) {
            rmSync(abs);
          }
          renameSync(tmpAbs, finalAbs);
        } catch (err) {
          if (existsSync(tmpAbs)) rmSync(tmpAbs, { force: true });
          throw err;
        }
        if (
          renameTarget &&
          finalAbs !== abs &&
          !isCaseOnlyRename &&
          existsSync(abs)
        ) {
          rmSync(abs);
        }
      }
    } else if (renameTarget && !deleteFlag) {
      afterHash = fileHash;
      if (opts.write && finalAbs !== abs && existsSync(abs)) {
        mkdirSync(dirname(finalAbs), { recursive: true });
        if (isCaseOnlyRename) {
          const tmpAbs = `${finalAbs}.rpatch.tmp.${process.pid}.${Date.now()}`;
          renameSync(abs, tmpAbs);
          renameSync(tmpAbs, finalAbs);
        } else {
          renameSync(abs, finalAbs);
        }
      }
    } else if (deleteFlag && opts.write && existsSync(abs)) {
      rmSync(abs);
    }

    results.push({
      path: patch.path,
      status: "changed",
      ops: opResults,
      action,
      fileHash,
      afterHash,
      ...(renameTarget ? { renamedTo: renameTarget } : {}),
    });
  });

  return results;
}
