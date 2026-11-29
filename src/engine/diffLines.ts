import { existsSync, readFileSync } from "node:fs";

import type {
  DiffLine,
  FileApplyResult,
  FilePatch,
  HunkView,
  Payload,
} from "../types.js";
import { c, getTerminalWidth, wrapTerminalLine } from "../utils/logger.js";
import { opId, safeAbsPath } from "../utils/path.js";

export function diffLines(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [
      ...a.map((s) => ({ t: "del" as const, s })),
      ...b.map((s) => ({ t: "add" as const, s })),
    ];
  }
  const dp = new Int32Array((n + 1) * (m + 1));
  const idx = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[idx(i, j)] =
        a[i] === b[j]
          ? dp[idx(i + 1, j + 1)] + 1
          : Math.max(dp[idx(i + 1, j)], dp[idx(i, j + 1)]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: "ctx", s: a[i] });
      i++;
      j++;
    } else if (dp[idx(i + 1, j)] >= dp[idx(i, j + 1)]) {
      out.push({ t: "del", s: a[i] });
      i++;
    } else {
      out.push({ t: "add", s: b[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ t: "del", s: a[i] });
    i++;
  }
  while (j < m) {
    out.push({ t: "add", s: b[j] });
    j++;
  }
  return out;
}

export function buildPayload(
  patches: FilePatch[],
  preview: FileApplyResult[],
  baseDir = process.cwd(),
): Payload {
  const files = patches.map((patch, fileIdx) => {
    const pr = preview[fileIdx];
    const hunks: HunkView[] = patch.ops.map((op, opIdx) => {
      const id = opId(fileIdx, opIdx);
      const opr = pr.ops.find((o) => o.id === id);
      let lines: DiffLine[];
      let header: string;
      let line: number | undefined;
      if (op.kind === "create") {
        lines = op.content.map((s) => ({ t: "add" as const, s }));
        header = "New file";
        line = 1;
      } else if (op.kind === "delete") {
        const abs = safeAbsPath(patch.path, baseDir);
        const raw =
          abs && existsSync(abs)
            ? readFileSync(abs, "utf-8").replace(/\r\n/g, "\n").split("\n")
            : [];
        if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();
        lines = raw.map((s) => ({ t: "del" as const, s }));
        header = "Delete file";
        line = 1;
      } else if (op.kind === "rename") {
        lines = [
          { t: "del", s: patch.path },
          { t: "add", s: op.to },
        ];
        header = `Rename -> ${op.to}`;
        line = 1;
      } else {
        lines = diffLines(op.search, op.replace);
        header = op.headerText ?? `Block ${opIdx + 1}`;
        line =
          op.lineHint !== undefined ? op.lineHint + 1 : opr?.nearestMatch?.line;
      }
      const replaceLines = op.kind === "replace" ? [...op.replace] : undefined;
      return {
        id,
        header,
        status: opr?.ok ? "ok" : "error",
        error: opr?.error,
        matchType: opr?.matchType,
        line,
        lines,
        replaceLines,
      };
    });
    const flat = hunks.flatMap((h) => h.lines);
    return {
      path: patch.path,
      status: pr.status,
      action: pr.action,
      error: pr.error,
      fileHash: pr.fileHash,
      adds: flat.filter((l) => l.t === "add").length,
      dels: flat.filter((l) => l.t === "del").length,
      hunks,
    };
  });
  return { files };
}

function colorDiffLine(l: DiffLine): string {
  if (l.t === "add") return c.green(`+ ${l.s}`);
  if (l.t === "del") return c.red(`- ${l.s}`);
  return c.gray(`  ${l.s}`);
}

export function formatDryRun(
  patches: FilePatch[],
  preview: FileApplyResult[],
  baseDir = process.cwd(),
  maxWidth = getTerminalWidth(),
): string {
  const payload = buildPayload(patches, preview, baseDir);
  const out: string[] = [""];

  for (const file of payload.files) {
    const icon =
      file.status === "error"
        ? c.red("✗")
        : file.status === "skipped"
          ? c.gray("○")
          : c.green("✓");
    const actionLabel =
      file.action === "create"
        ? c.cyanBold("[create]")
        : file.action === "delete"
          ? c.cyanBold("[delete]")
          : file.action === "rename"
            ? c.cyanBold("[rename]")
            : "";
    const head = `${icon} ${c.bold(file.path)} ${actionLabel} ${c.green(`+${file.adds}`)} ${c.red(`-${file.dels}`)}`;
    out.push(wrapTerminalLine(head, maxWidth));
    if (file.error) {
      out.push(wrapTerminalLine(c.red(`   ${file.error}`), maxWidth));
    }
    for (const hunk of file.hunks) {
      const mark =
        hunk.status === "ok" ? c.gray(hunk.header) : c.red(hunk.header);
      const fuzzy =
        hunk.matchType && hunk.matchType !== "exact"
          ? c.yellow(` [${hunk.matchType} match]`)
          : "";
      out.push(wrapTerminalLine(`   ${mark}${fuzzy}`, maxWidth));
      if (hunk.error) {
        out.push(wrapTerminalLine(c.red(`   ⚠ ${hunk.error}`), maxWidth));
      }
      for (const l of hunk.lines) {
        out.push(wrapTerminalLine(`   ${colorDiffLine(l)}`, maxWidth));
      }
    }
    out.push("");
  }

  return `${out.join("\n")}\n`;
}
