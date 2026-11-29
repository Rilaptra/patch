import type { FilePatch, ParseOutcome } from "../types.js";
import { normalizePath } from "../utils/path.js";

export const RE_HUNK = /^@@ -(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))? @@/;

export function parseUnified(lines: string[]): ParseOutcome {
  const patches: FilePatch[] = [];
  const byPath = new Map<string, FilePatch>();
  const errors: string[] = [];

  const getFile = (path: string): FilePatch => {
    let file = byPath.get(path);
    if (!file) {
      file = { path, ops: [], format: "unified" };
      patches.push(file);
      byPath.set(path, file);
    }
    return file;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i].replace(/\r$/, "");
    const trimmed = line.trim();

    if (
      trimmed === "" ||
      /^```/.test(trimmed) ||
      /^diff --git /.test(line) ||
      /^(index|old mode|new mode|new file mode|deleted file mode|similarity index|dissimilarity index|rename from|rename to)\b/.test(
        line,
      ) ||
      /^Binary files /.test(line) ||
      trimmed === "GIT binary patch"
    ) {
      i++;
      continue;
    }

    const oldHeader = /^--- (\S+)/.exec(line);
    if (!oldHeader) {
      i++;
      continue;
    }
    const plusLine = lines[i + 1]?.replace(/\r$/, "") ?? "";
    const newHeader = /^\+\+\+ (\S+)/.exec(plusLine);
    if (!newHeader) {
      errors.push(`Header --- without matching +++ (line ${i + 1}) — skipped`);
      i++;
      continue;
    }

    const oldIsNull = oldHeader[1] === "/dev/null";
    const newIsNull = newHeader[1] === "/dev/null";
    if (oldIsNull && newIsNull) {
      errors.push(`Patch /dev/null -> /dev/null (line ${i + 1}) — ignored`);
      i += 2;
      continue;
    }

    const target = normalizePath(newIsNull ? oldHeader[1] : newHeader[1]);
    if (!target) {
      errors.push(`Invalid target path (line ${i + 2})`);
      i += 2;
      continue;
    }
    const file = getFile(target);
    i += 2;

    if (oldIsNull) {
      const content: string[] = [];
      while (i < lines.length && RE_HUNK.test(lines[i])) {
        i++;
        while (i < lines.length) {
          const cl = lines[i].replace(/\r$/, "");
          if (cl.startsWith("+")) {
            content.push(cl.slice(1));
            i++;
          } else if (cl.startsWith("\\")) {
            i++;
          } else {
            break;
          }
        }
      }
      if (content.length === 0) {
        errors.push(`New file ${target} has empty content — skipped`);
      } else {
        file.ops.push({ kind: "create", content });
      }
      continue;
    }

    if (newIsNull) {
      file.ops.push({ kind: "delete" });
      continue;
    }

    while (i < lines.length) {
      const l = lines[i].replace(/\r$/, "");
      const h = RE_HUNK.exec(l);
      if (!h) break;
      const oldStart = Number.parseInt(h[1], 10);
      const oldCount = h[2] ? Number.parseInt(h[2], 10) : 1;
      const newCount = h[4] ? Number.parseInt(h[4], 10) : 1;
      i++;

      const oldSeg: string[] = [];
      const newSeg: string[] = [];
      let remaining = oldCount + newCount;
      while (i < lines.length && remaining > 0) {
        const cl = lines[i].replace(/\r$/, "");
        if (/^(diff --git |--- |\+\+\+ )/.test(cl) || RE_HUNK.test(cl)) break;
        if (cl.startsWith("+")) {
          newSeg.push(cl.slice(1));
          remaining--;
        } else if (cl.startsWith("-")) {
          oldSeg.push(cl.slice(1));
          remaining--;
        } else if (cl.startsWith(" ")) {
          oldSeg.push(cl.slice(1));
          newSeg.push(cl.slice(1));
          remaining -= 2;
        } else if (cl === "") {
          // Handle missing leading space on blank context lines from LLM copy-paste
          oldSeg.push("");
          newSeg.push("");
          remaining -= 2;
        } else if (cl.startsWith("\\")) {
          // "\ No newline at end of file" — ignored
        } else {
          break;
        }
        i++;
      }
      file.ops.push({
        kind: "replace",
        search: oldSeg,
        replace: newSeg,
        lineHint: oldStart - 1,
        headerText: l.trim(),
      });
    }
  }

  return { patches: patches.filter((p) => p.ops.length > 0), errors };
}
