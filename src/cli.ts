#!/usr/bin/env bun

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { applyPatches, createBackupArchive } from "./engine/apply.js";
import { runCheck, runGitDiff } from "./engine/checkRunner.js";
import { formatDryRun } from "./engine/diffLines.js";
import { detectFormat, preprocessMarkdownInput } from "./parsers/detect.js";
import { buildSkeleton, parseDiagnostics } from "./parsers/diagnostics.js";
import { parseSearchReplace } from "./parsers/searchReplace.js";
import { parseUnified } from "./parsers/unified.js";
import { startReviewServer } from "./server/reviewServer.js";
import type {
  FileApplyResult,
  Flags,
  InputFormat,
  JsonlEvent,
  JsonReport,
} from "./types.js";
import { parseArgs, printHelp, shouldRunHeadless } from "./utils/args.js";
import { c, log, write } from "./utils/logger.js";

function isStructuredOutput(flags: Flags): boolean {
  return flags.json || flags.jsonl;
}

function writeJsonStdout(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function writeJsonlEvent(event: JsonlEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function printStructuredError(
  error: string,
  flags: Flags,
  format: InputFormat | null = null,
  parseErrors: string[] = [],
): void {
  const mode = flags.dryRun ? "dry-run" : "apply";
  if (flags.jsonl) {
    writeJsonlEvent({
      event: "error",
      ok: false,
      mode,
      format,
      atomic: flags.atomic,
      aborted: false,
      error,
      parseErrors,
    });
    return;
  }
  const report: JsonReport = {
    ok: false,
    mode,
    format,
    atomic: flags.atomic,
    aborted: false,
    error,
    parseErrors,
    summary: { changed: 0, failed: 0, skipped: 0 },
    files: [],
  };
  writeJsonStdout(report);
}

function emitReport(params: {
  flags: Flags;
  mode: "dry-run" | "apply";
  format: InputFormat;
  atomic: boolean;
  aborted: boolean;
  parseErrors: string[];
  files: FileApplyResult[];
  backupPath?: string | null;
}): void {
  const changed = params.files.filter((f) => f.status === "changed").length;
  const failed = params.files.filter((f) => f.status === "error").length;
  const skipped = params.files.filter((f) => f.status === "skipped").length;
  const ok = failed === 0 && !params.aborted;

  if (params.flags.jsonl) {
    writeJsonlEvent({
      event: "start",
      mode: params.mode,
      format: params.format,
      atomic: params.atomic,
      fileCount: params.files.length,
      parseErrors: params.parseErrors,
    });
    for (const file of params.files) {
      writeJsonlEvent({ event: "file", file });
    }
    writeJsonlEvent({
      event: "summary",
      ok,
      mode: params.mode,
      format: params.format,
      atomic: params.atomic,
      aborted: params.aborted,
      ...(params.backupPath !== undefined
        ? { backupPath: params.backupPath }
        : {}),
      summary: { changed, failed, skipped },
    });
    return;
  }

  const report: JsonReport = {
    ok,
    mode: params.mode,
    format: params.format,
    atomic: params.atomic,
    aborted: params.aborted,
    ...(params.backupPath !== undefined
      ? { backupPath: params.backupPath }
      : {}),
    parseErrors: params.parseErrors,
    summary: { changed, failed, skipped },
    files: params.files,
  };
  writeJsonStdout(report);
}

function printSummary(results: FileApplyResult[]): void {
  write("\n");
  for (const r of results) {
    if (r.status === "skipped") {
      write(`${c.gray(`○ ${r.path} — skipped`)}\n`);
      continue;
    }
    if (r.status === "error") {
      write(`${c.red(`✗ ${r.path} — ${r.error}`)}\n`);
      for (const op of r.ops) {
        if (!op.ok) {
          write(`${c.red(`   [${op.id}] ${op.error}`)}\n`);
          if (op.nearestMatch) {
            write(
              `${c.yellow(`   nearest match near line ${op.nearestMatch.line} (score ${op.nearestMatch.score})`)}\n`,
            );
          }
        }
      }
      continue;
    }
    const fuzzy = r.ops.filter((o) => o.matchType && o.matchType !== "exact");
    const label =
      r.action === "create"
        ? "created"
        : r.action === "delete"
          ? "deleted"
          : `${r.ops.length} block(s) applied`;
    const fuzzyNote =
      fuzzy.length > 0 ? c.yellow(` (${fuzzy.length} fuzzy-matched)`) : "";
    write(`${c.green(`✓ ${r.path} — ${label}${fuzzyNote}`)}\n`);
  }
  write("\n");
  const hasError = results.some((r) => r.status === "error");
  if (hasError) {
    log.warn("Some files failed — fix the patch and re-run for those files.");
  } else if (results.some((r) => r.status === "changed")) {
    log.info("Done. Inspect changes with `git diff`.");
  }
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(
      typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer),
    );
  }
  return Buffer.concat(chunks).toString("utf-8");
}

async function readPastedText(): Promise<string> {
  log.info("Paste AI diff output below, then end with:");
  write(`${c.gray("  - two consecutive blank lines, or")}\n`);
  write(`${c.gray("  - Ctrl+Z then Enter (Windows) / Ctrl+D (Unix)")}\n`);
  const rl = createInterface({ input: process.stdin, terminal: true });
  const lines: string[] = [];
  let emptyCount = 0;
  for await (const line of rl) {
    if (line.trim() === "") {
      emptyCount++;
      if (emptyCount >= 2) break;
    } else {
      emptyCount = 0;
    }
    lines.push(line);
  }
  rl.close();
  return lines.join("\n");
}

async function readInput(
  input: string | null,
  flags: Flags,
  activeRoot: string,
): Promise<string | null> {
  if (flags.fromCheck) {
    const res = runCheck(flags.fromCheck, activeRoot);
    if (!res.output.trim()) {
      const msg = res.ok
        ? `No diagnostics reported by \`${res.command}\`.`
        : `Checker \`${res.command}\` failed with exit code ${res.exitCode} and no output.`;
      if (isStructuredOutput(flags))
        printStructuredError(msg, flags, "diagnostics");
      else if (res.ok) log.success(msg);
      else log.error(msg);
      process.exitCode = res.ok ? 0 : 1;
      return null;
    }
    return res.output;
  }

  if (flags.fromGit) {
    const res = runGitDiff(activeRoot);
    if (!res.ok) {
      const msg = `Failed to run \`${res.command}\`: ${res.output.trim() || `exit code ${res.exitCode}`}`;
      if (isStructuredOutput(flags)) printStructuredError(msg, flags);
      else log.error(msg);
      process.exitCode = 1;
      return null;
    }
    if (!res.output.trim()) {
      const msg = "Working tree has no unstaged `git diff` changes.";
      if (isStructuredOutput(flags))
        printStructuredError(msg, flags, "unified");
      else log.info(msg);
      process.exitCode = 0;
      return null;
    }
    return res.output;
  }

  if (input && input !== "-") {
    const abs = resolve(process.cwd(), input);
    if (!existsSync(abs)) {
      const msg = `Patch file not found: ${input}`;
      if (isStructuredOutput(flags)) printStructuredError(msg, flags);
      else log.error(msg);
      process.exitCode = 1;
      return null;
    }
    return readFileSync(abs, "utf-8").replace(/^\uFEFF/, "");
  }

  if (input === "-" || !process.stdin.isTTY) {
    const text = (await readStdinText()).replace(/^\uFEFF/, "");
    if (!text.trim()) {
      const msg = "Stdin is empty — no diff input was received.";
      if (isStructuredOutput(flags)) printStructuredError(msg, flags);
      else log.error(msg);
      process.exitCode = 1;
      return null;
    }
    return text;
  }

  return readPastedText();
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const { input, flags } = parseArgs(argv);
  if (flags.help) {
    printHelp();
    return;
  }

  const activeRoot = flags.cwd
    ? resolve(process.cwd(), flags.cwd)
    : process.cwd();
  if (flags.cwd && !existsSync(activeRoot)) {
    const msg = `Target --cwd directory not found: ${flags.cwd}`;
    if (isStructuredOutput(flags)) printStructuredError(msg, flags);
    else log.error(msg);
    process.exitCode = 1;
    return;
  }

  const rawText = await readInput(input, flags, activeRoot);
  if (rawText === null) return;

  const text = preprocessMarkdownInput(rawText);
  const format = detectFormat(text);
  if (!format) {
    const msg =
      "Unrecognized input format — expected SEARCH/REPLACE blocks, git unified diff, or tsc/biome diagnostics.";
    if (isStructuredOutput(flags)) printStructuredError(msg, flags);
    else log.error(msg);
    process.exitCode = 1;
    return;
  }

  if (format === "diagnostics") {
    const diags = parseDiagnostics(text);
    if (diags.length === 0) {
      const msg =
        "Detected diagnostics input, but no valid biome/tsc errors could be parsed.";
      if (isStructuredOutput(flags)) printStructuredError(msg, flags, format);
      else log.error(msg);
      process.exitCode = 1;
      return;
    }
    const { skeleton, blocks, files, warnings, fileHashes } = buildSkeleton(
      diags,
      flags.context,
      activeRoot,
    );
    if (!isStructuredOutput(flags)) {
      for (const w of warnings) log.warn(w);
    }
    if (blocks === 0) {
      const msg =
        "No skeleton blocks could be generated (missing files or out-of-range lines).";
      if (isStructuredOutput(flags)) printStructuredError(msg, flags, format);
      else log.error(msg);
      process.exitCode = 1;
      return;
    }
    if (flags.out) {
      writeFileSync(resolve(activeRoot, flags.out), skeleton);
    }
    if (isStructuredOutput(flags)) {
      const payload = {
        ok: true,
        mode: "diagnostics",
        format: "diagnostics",
        diagnostics: diags.length,
        files,
        blocks,
        warnings,
        fileHashes,
        out: flags.out ?? null,
        skeleton,
      };
      if (flags.jsonl) process.stdout.write(`${JSON.stringify(payload)}\n`);
      else writeJsonStdout(payload);
      return;
    }
    log.info(
      `${diags.length} diagnostic(s) · ${files} file(s) -> ${blocks} skeleton block(s)`,
    );
    if (flags.out) {
      log.success(
        `Skeleton written to ${flags.out} — edit and apply with \`rpatch\`.`,
      );
    } else {
      write(skeleton);
    }
    return;
  }

  const lines = text.split("\n");
  const { patches, errors } =
    format === "search-replace"
      ? parseSearchReplace(lines)
      : parseUnified(lines);
  if (!isStructuredOutput(flags)) {
    for (const e of errors) log.warn(e);
  }

  if (patches.length === 0) {
    const msg = "No valid patch blocks could be parsed.";
    if (isStructuredOutput(flags))
      printStructuredError(msg, flags, format, errors);
    else log.error(msg);
    process.exitCode = 1;
    return;
  }

  const preview = applyPatches(patches, {
    write: false,
    approved: null,
    exact: flags.exact,
    baseDir: activeRoot,
    expectedHashes: flags.expectedHash,
  });

  if (flags.dryRun) {
    if (isStructuredOutput(flags)) {
      emitReport({
        flags,
        mode: "dry-run",
        format,
        atomic: flags.atomic,
        aborted: false,
        parseErrors: errors,
        files: preview,
      });
    } else {
      write(formatDryRun(patches, preview, activeRoot));
    }
    process.exitCode = preview.some((r) => r.status === "error") ? 1 : 0;
    return;
  }

  if (shouldRunHeadless(flags)) {
    const previewHasError = preview.some((r) => r.status === "error");
    if (flags.atomic && previewHasError) {
      if (isStructuredOutput(flags)) {
        emitReport({
          flags,
          mode: "apply",
          format,
          atomic: true,
          aborted: true,
          parseErrors: errors,
          files: preview,
        });
      } else {
        printSummary(preview);
        log.warn(
          "Atomic mode active: no files were written because a block failed.",
        );
      }
      process.exitCode = 1;
      return;
    }

    let backupPath: string | null | undefined;
    if (flags.backup) {
      const targetArchive =
        typeof flags.backup === "string"
          ? resolve(activeRoot, flags.backup)
          : join(activeRoot, `.rpatch-backup-${Date.now()}.tar.gz`);
      const backup = await createBackupArchive(
        patches,
        activeRoot,
        targetArchive,
      );
      backupPath = backup ? backup.path : null;
      if (backup && !isStructuredOutput(flags)) {
        log.info(
          `Backup saved to ${backup.path} (${backup.files.length} file(s))`,
        );
      }
    }

    const results = applyPatches(patches, {
      write: true,
      approved: null,
      exact: flags.exact,
      baseDir: activeRoot,
      expectedHashes: flags.expectedHash,
    });
    if (isStructuredOutput(flags)) {
      emitReport({
        flags,
        mode: "apply",
        format,
        atomic: flags.atomic,
        aborted: false,
        parseErrors: errors,
        files: results,
        backupPath,
      });
    } else {
      printSummary(results);
    }
    process.exitCode = results.some((r) => r.status === "error") ? 1 : 0;
    return;
  }

  startReviewServer(patches, preview, flags, activeRoot, {
    onApply: (results) => printSummary(results),
  });
}

if (import.meta.main) {
  await main();
}
