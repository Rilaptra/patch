import { existsSync, readFileSync } from "node:fs";

import { eqExact, findPositions } from "../engine/apply.js";
import type { Diagnostic, SkeletonResult } from "../types.js";
import { hashContent, normalizePath, safeAbsPath } from "../utils/path.js";

export const RE_RUFF_DIAG =
  /^(\S+?):(\d+):(\d+):\s+([A-Z]{1,4}\d{3,4})\s+(.*)$/;
export const RE_MYPY_DIAG =
  /^(\S+?):(\d+)(?::(\d+))?:\s*(?:error|note):\s*(.*?)(?:\s+\[([^\]]+)\])?$/;
export const RE_PYRIGHT_DIAG =
  /^\s*(\S+?):(\d+):(\d+)\s+-\s+(?:error|warning):\s*(.*?)(?:\s+\(([^)]+)\))?$/;
export const RE_DOTNET_DIAG =
  /^\s*(\S+?)\((\d+),(\d+)\):\s*(?:error|warning)\s+(CS\d+|MSB\d+):\s*(.*?)(?:\s+\[[^\]]+\])?$/;
export const RE_BUNTEST_STACK =
  /^\s*at\s+(?:.*?\()?((?:[A-Za-z]:)?[^():\s][^:]*?):(\d+):(\d+)\)?\s*$/;

export const RE_BIOME_DIAG =
  /^(\S+?)(?::(\d+):(\d+))?\s+(lint\/\S*|format|parse|organizeImports|assist\/\S*|syntax\/\S*|configuration\/\S*)(?:\s+FIXABLE)?\s*━/;
export const RE_TSC_PIPE =
  /^(\S+?)\((\d+),(\d+)\):\s*(?:error|warning)\s+(TS\d+):\s*(.*)$/;
export const RE_TSC_PRETTY =
  /^(\S+?):(\d+):(\d+)\s+-\s+(?:error|warning)\s+(TS\d+):\s*(.*)$/;

export function parseDiagnostics(raw: string): Diagnostic[] {
  const lines = Bun.stripANSI(raw).split("\n");
  const diags: Diagnostic[] = [];
  const seen = new Set<string>();
  let lastBunTestMsg = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");

    const biome = RE_BIOME_DIAG.exec(line);
    if (biome) {
      const path = normalizePath(biome[1]);
      if (!path) continue;
      let message = "";
      for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
        const t = lines[j].replace(/\r$/, "").trim();
        if (t) {
          message = t.replace(/^[×✖✗!⚠ℹi]+/, "").trim();
          break;
        }
      }
      const diagLine = biome[2] ? Number.parseInt(biome[2], 10) : undefined;
      const key = `${path}:${diagLine ?? "*"}:${biome[4]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: biome[3] ? Number.parseInt(biome[3], 10) : undefined,
        source: "biome",
        rule: biome[4],
        message,
      });
      continue;
    }

    const tsc = RE_TSC_PIPE.exec(line) ?? RE_TSC_PRETTY.exec(line);
    if (tsc) {
      const path = normalizePath(tsc[1]);
      if (!path) continue;
      const diagLine = Number.parseInt(tsc[2], 10);
      const key = `${path}:${diagLine}:${tsc[4]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: Number.parseInt(tsc[3], 10),
        source: "tsc",
        rule: tsc[4],
        message: tsc[5],
      });
      continue;
    }

    const dotnet = RE_DOTNET_DIAG.exec(line);
    if (dotnet) {
      const path = normalizePath(dotnet[1]);
      if (!path) continue;
      const diagLine = Number.parseInt(dotnet[2], 10);
      const key = `${path}:${diagLine}:${dotnet[4]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: Number.parseInt(dotnet[3], 10),
        source: "dotnet",
        rule: dotnet[4],
        message: dotnet[5],
      });
      continue;
    }

    const ruff = RE_RUFF_DIAG.exec(line);
    if (ruff) {
      const path = normalizePath(ruff[1]);
      if (!path) continue;
      const diagLine = Number.parseInt(ruff[2], 10);
      const key = `${path}:${diagLine}:${ruff[4]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: Number.parseInt(ruff[3], 10),
        source: "ruff",
        rule: ruff[4],
        message: ruff[5],
      });
      continue;
    }

    const mypy = RE_MYPY_DIAG.exec(line);
    if (mypy && !line.includes(" - error TS")) {
      const path = normalizePath(mypy[1]);
      if (!path) continue;
      const diagLine = Number.parseInt(mypy[2], 10);
      const rule = mypy[5] ?? "mypy";
      const key = `${path}:${diagLine}:${rule}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: mypy[3] ? Number.parseInt(mypy[3], 10) : undefined,
        source: "mypy",
        rule,
        message: mypy[4],
      });
      continue;
    }

    const pyright = RE_PYRIGHT_DIAG.exec(line);
    if (pyright && !/^TS\d+$/.test(pyright[5] ?? "")) {
      const path = normalizePath(pyright[1]);
      if (!path) continue;
      const diagLine = Number.parseInt(pyright[2], 10);
      const rule = pyright[5] ?? "pyright";
      const key = `${path}:${diagLine}:${rule}`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: Number.parseInt(pyright[3], 10),
        source: "pyright",
        rule,
        message: pyright[4],
      });
      continue;
    }

    if (/^\(fail\)\s+/.test(line.trim()) || /^error:\s+/.test(line.trim())) {
      lastBunTestMsg = line.trim();
      continue;
    }

    const bunStack = RE_BUNTEST_STACK.exec(line);
    if (bunStack && lastBunTestMsg) {
      const rawLoc = bunStack[1];
      if (rawLoc.includes("node_modules") || rawLoc.startsWith("bun:"))
        continue;
      const path = normalizePath(rawLoc);
      if (!path) continue;
      const diagLine = Number.parseInt(bunStack[2], 10);
      const key = `${path}:${diagLine}:bun-test`;
      if (seen.has(key)) continue;
      seen.add(key);
      diags.push({
        path,
        line: diagLine,
        col: Number.parseInt(bunStack[3], 10),
        source: "bun-test",
        rule: "test-failure",
        message: lastBunTestMsg,
      });
      lastBunTestMsg = "";
    }
  }

  return diags;
}

export function buildSkeleton(
  diags: Diagnostic[],
  contextRadius = 3,
  baseDir = process.cwd(),
): SkeletonResult {
  const byPath = new Map<string, Diagnostic[]>();
  for (const d of diags) {
    const list = byPath.get(d.path) ?? [];
    list.push(d);
    byPath.set(d.path, list);
  }

  const parts: string[] = [];
  const warnings: string[] = [];
  const fileHashes: Record<string, string> = {};
  let blocks = 0;
  let fileCount = 0;

  for (const [path, list] of byPath) {
    const abs = safeAbsPath(path, baseDir);
    if (!abs || !existsSync(abs)) {
      warnings.push(`File not found: ${path} — diagnostics skipped`);
      continue;
    }
    const content = readFileSync(abs, "utf-8");
    const raw = content.replace(/\r\n/g, "\n").split("\n");
    if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();

    interface Window {
      start: number;
      end: number;
      msgs: Diagnostic[];
    }
    const windows: Window[] = [];
    for (const d of [...list].sort((a, b) => (a.line ?? 1) - (b.line ?? 1))) {
      if (d.line !== undefined && (d.line < 1 || d.line > raw.length)) {
        warnings.push(
          `${path}:${d.line} is past EOF (${raw.length} lines) — skipped`,
        );
        continue;
      }
      const center = (d.line ?? 1) - 1;
      const start = Math.max(0, center - contextRadius);
      const end = Math.min(raw.length - 1, center + contextRadius);
      const last = windows[windows.length - 1];
      if (last && start <= last.end + 2) {
        last.end = Math.max(last.end, end);
        last.msgs.push(d);
      } else {
        windows.push({ start, end, msgs: [d] });
      }
    }

    if (windows.length === 0) continue;
    const sha = hashContent(content);
    fileHashes[path] = sha;
    parts.push(`--- ${path}`);
    parts.push(`// sha256: ${sha}`);
    fileCount++;

    for (const w of windows) {
      let { start, end } = w;
      let search = raw.slice(start, end + 1);
      let widened = 0;
      while (findPositions(raw, search, eqExact).length > 1 && widened < 7) {
        if (start === 0 && end === raw.length - 1) break;
        if (start > 0) start--;
        if (end < raw.length - 1) end++;
        search = raw.slice(start, end + 1);
        widened++;
      }
      if (findPositions(raw, search, eqExact).length > 1) {
        warnings.push(
          `${path}: block context is still ambiguous — add more context lines`,
        );
      }

      for (const d of w.msgs) {
        const loc =
          d.line !== undefined
            ? `${path}:${d.line}${d.col ? `:${d.col}` : ""}`
            : path;
        const tag =
          d.source === "biome" ? `biome ${d.rule}` : (d.rule ?? "tsc");
        parts.push(`// ${loc} · ${tag}`);
        if (d.message) parts.push(`// ${d.message}`);
      }
      parts.push("<<<<<<< SEARCH");
      parts.push(...search);
      parts.push("=======");
      parts.push(...search);
      parts.push(">>>>>>> REPLACE");
      blocks++;
    }
  }

  const header = [
    `// Patch skeleton generated from ${diags.length} diagnostic(s) (${fileCount} file(s), ${blocks} block(s)).`,
    "// REPLACE contains a copy of SEARCH — edit only the lines that need changes.",
    "",
  ];
  return {
    skeleton: [...header, ...parts, ""].join("\n"),
    blocks,
    files: fileCount,
    warnings,
    fileHashes,
  };
}
