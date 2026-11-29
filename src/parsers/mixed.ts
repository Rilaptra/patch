import type { FilePatch, PatchFormat } from "../types.js";
import { detectFormat } from "./detect.js";
import {
  extractEmbeddedHashes,
  parseSearchReplace,
  RE_DELETE,
  RE_RENAME,
  RE_SEARCH,
} from "./searchReplace.js";
import { parseUnified } from "./unified.js";

export interface MixedParseOutcome {
  format: PatchFormat | "mixed" | null;
  patches: FilePatch[];
  errors: string[];
  embeddedHashes: Record<string, string>;
}

export function mergePatches(list: FilePatch[]): FilePatch[] {
  const merged: FilePatch[] = [];
  const byPath = new Map<string, FilePatch>();
  for (const patch of list) {
    const existing = byPath.get(patch.path);
    if (!existing) {
      const clone: FilePatch = {
        path: patch.path,
        ops: [...patch.ops],
        format: patch.format,
      };
      byPath.set(patch.path, clone);
      merged.push(clone);
    } else {
      existing.ops.push(...patch.ops);
    }
  }
  return merged.filter((p) => p.ops.length > 0);
}

export function parseAnyPatches(text: string): MixedParseOutcome {
  const embeddedHashes = extractEmbeddedHashes(text);
  const detected = detectFormat(text);
  if (!detected || detected === "diagnostics") {
    return { format: null, patches: [], errors: [], embeddedHashes };
  }

  const lines = text.replace(/\r/g, "").split("\n");
  if (detected === "search-replace") {
    const { patches, errors } = parseSearchReplace(lines);
    return { format: "search-replace", patches, errors, embeddedHashes };
  }
  if (detected === "unified") {
    const { patches, errors } = parseUnified(lines);
    return { format: "unified", patches, errors, embeddedHashes };
  }

  // Mixed mode: segment unified diff blocks vs SEARCH/REPLACE blocks cleanly
  const srLines: string[] = [];
  const unifiedLines: string[] = [];
  let inUnified = false;
  let inSrBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inSrBlock) {
      srLines.push(line);
      if (/^>{7}\s*REPLACE/i.test(trimmed)) inSrBlock = false;
      continue;
    }

    const nextLine = lines[i + 1] ?? "";
    const startsUnified =
      /^diff --git /.test(line) ||
      (/^--- \S+/.test(line) && /^\+\+\+ \S+/.test(nextLine));
    if (startsUnified) {
      inUnified = true;
      unifiedLines.push(line);
      continue;
    }

    if (RE_SEARCH.test(trimmed)) {
      inUnified = false;
      inSrBlock = true;
      srLines.push(line);
      continue;
    }

    if (RE_DELETE.test(trimmed) || RE_RENAME.test(trimmed)) {
      inUnified = false;
      srLines.push(line);
      continue;
    }

    if (inUnified) {
      if (/^-{3,}\s+\S+/.test(line) && !/^\+\+\+ \S+/.test(nextLine)) {
        inUnified = false;
        srLines.push(line);
      } else {
        unifiedLines.push(line);
      }
    } else {
      srLines.push(line);
    }
  }

  const sr = parseSearchReplace(srLines);
  const uni = parseUnified(unifiedLines);
  return {
    format: "mixed",
    patches: mergePatches([...sr.patches, ...uni.patches]),
    errors: [...sr.errors, ...uni.errors],
    embeddedHashes,
  };
}
