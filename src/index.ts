export {
  applyPatches,
  applyReplaceOp,
  createBackupArchive,
  eqCollapsed,
  eqExact,
  eqTrimmed,
  findNearestMatch,
  findPositions,
} from "./engine/apply.js";
export { runCheck, runGitDiff } from "./engine/checkRunner.js";
export { buildPayload, diffLines, formatDryRun } from "./engine/diffLines.js";
export {
  detectFormat,
  extractMarkdownCodeBlocks,
  preprocessMarkdownInput,
} from "./parsers/detect.js";
export { buildSkeleton, parseDiagnostics } from "./parsers/diagnostics.js";
export { parseSearchReplace } from "./parsers/searchReplace.js";
export { parseUnified } from "./parsers/unified.js";
export { REVIEW_HTML } from "./server/reviewHtml.js";
export { openBrowser, startReviewServer } from "./server/reviewServer.js";
export type * from "./types.js";
export {
  AGENT_ENV_KEYS,
  parseArgs,
  printHelp,
  shouldRunHeadless,
} from "./utils/args.js";
export {
  c,
  colorize,
  isAnsiEnabled,
  log,
  wrapTerminalLine,
} from "./utils/logger.js";
export {
  detectEol,
  hashContent,
  normalizePath,
  opId,
  safeAbsPath,
} from "./utils/path.js";
