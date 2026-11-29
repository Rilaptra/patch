import type { FilePatch, ParseOutcome } from "../types.js";
import { normalizePath } from "../utils/path.js";

export const RE_SEARCH = /^<{7}\s*SEARCH/i;
export const RE_REPLACE = /^>{7}\s*REPLACE/i;
export const RE_DELETE = /^>{7}\s*DELETE/i;
export const RE_RENAME = /^>{7}\s*RENAME\s+(.+?)\s*$/i;
export const RE_SEPARATOR = /^={7,}$/;
export const RE_HEADER = /^-{3,}\s+(.+?)\s*$/;
export const RE_SHA256_COMMENT = /^\/\/\s*sha256:\s*([a-f0-9]{64})\s*$/i;

export function extractEmbeddedHashes(text: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  const lines = text.replace(/\r/g, "").split("\n");
  let lastPath: string | null = null;
  for (const line of lines) {
    const header = RE_HEADER.exec(line);
    if (header) {
      const rawTarget = header[1].split(/\s+->\s+/)[0];
      lastPath = normalizePath(rawTarget);
      continue;
    }
    const sha = RE_SHA256_COMMENT.exec(line.trim());
    if (sha && lastPath) {
      hashes[lastPath] = sha[1].toLowerCase();
    }
  }
  return hashes;
}

export function parseSearchReplace(lines: string[]): ParseOutcome {
  const patches: FilePatch[] = [];
  const byPath = new Map<string, FilePatch>();
  const errors: string[] = [];

  let pendingHeader: string | null = null;
  let current: FilePatch | null = null;
  let mode: "idle" | "search" | "replace" = "idle";
  let searchBuf: string[] = [];
  let replaceBuf: string[] = [];

  const flush = (): void => {
    if (mode === "idle") return;
    if (mode === "search") {
      if (current) {
        errors.push(`Unclosed SEARCH block in ${current.path} — skipped`);
      }
      mode = "idle";
      searchBuf = [];
      replaceBuf = [];
      return;
    }
    if (current) {
      if (searchBuf.length === 0 && replaceBuf.length === 0) {
        errors.push(`Empty block for ${current.path} — skipped`);
      } else if (searchBuf.length === 0) {
        current.ops.push({ kind: "create", content: replaceBuf });
      } else {
        current.ops.push({
          kind: "replace",
          search: searchBuf,
          replace: replaceBuf,
        });
      }
    }
    mode = "idle";
    searchBuf = [];
    replaceBuf = [];
  };

  const resolveCurrent = (): boolean => {
    if (!pendingHeader) return current !== null;
    let file = byPath.get(pendingHeader);
    if (!file) {
      file = { path: pendingHeader, ops: [], format: "search-replace" };
      patches.push(file);
      byPath.set(pendingHeader, file);
    }
    current = file;
    pendingHeader = null;
    return true;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    const trimmed = line.trim();

    if (mode === "search") {
      if (RE_SEPARATOR.test(trimmed)) {
        mode = "replace";
        continue;
      }
      searchBuf.push(line);
      continue;
    }

    if (mode === "replace") {
      if (RE_REPLACE.test(trimmed)) {
        flush();
        continue;
      }
      replaceBuf.push(line);
      continue;
    }

    if (/^```/.test(trimmed)) continue;
    if (RE_SEARCH.test(trimmed)) {
      if (!resolveCurrent()) {
        errors.push(
          `SEARCH block without file header (line ${i + 1}) — skipped`,
        );
        continue;
      }
      mode = "search";
      searchBuf = [];
      replaceBuf = [];
      continue;
    }
    if (RE_DELETE.test(trimmed)) {
      if (!resolveCurrent()) {
        errors.push(
          `DELETE marker without file header (line ${i + 1}) — skipped`,
        );
        continue;
      }
      current!.ops.push({ kind: "delete" });
      continue;
    }
    const rename = RE_RENAME.exec(trimmed);
    if (rename) {
      if (!resolveCurrent()) {
        errors.push(
          `RENAME marker without file header (line ${i + 1}) — skipped`,
        );
        continue;
      }
      const dest = normalizePath(rename[1]);
      if (!dest) {
        errors.push(`Invalid RENAME destination (line ${i + 1}) — skipped`);
      } else {
        current!.ops.push({ kind: "rename", to: dest });
      }
      continue;
    }
    const header = RE_HEADER.exec(line);
    if (header) {
      const arrowParts = header[1].split(/\s+->\s+/);
      const p = normalizePath(arrowParts[0]);
      if (p) pendingHeader = p;
      if (arrowParts.length === 2 && p) {
        const dest = normalizePath(arrowParts[1]);
        if (dest && resolveCurrent()) {
          current!.ops.push({ kind: "rename", to: dest });
        }
      }
    }
  }
  flush();

  return { patches: patches.filter((p) => p.ops.length > 0), errors };
}
