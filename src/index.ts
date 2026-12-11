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
export {
  runCheck,
  runGitCommitDiff,
  runGitDiff,
  stageGitFiles,
} from "./engine/checkRunner.js";
export { buildPayload, diffLines, formatDryRun } from "./engine/diffLines.js";
export {
  BACKUP_MANIFEST_NAME,
  findLatestBackup,
  listBackups,
  restoreBackupArchive,
  reversePatches,
} from "./engine/rollback.js";
export {
  runVerificationCommand,
  verifyAndMaybeRollback,
} from "./engine/verify.js";
export { handleMcpRequest, startMcpServer } from "./mcp/server.js";
export {
  detectFormat,
  extractMarkdownCodeBlocks,
  preprocessMarkdownInput,
} from "./parsers/detect.js";
export { buildSkeleton, parseDiagnostics } from "./parsers/diagnostics.js";
export { mergePatches, parseAnyPatches } from "./parsers/mixed.js";
export {
  extractEmbeddedHashes,
  parseSearchReplace,
} from "./parsers/searchReplace.js";
export { parseUnified } from "./parsers/unified.js";
export { REVIEW_HTML } from "./server/reviewHtml.js";
export { openBrowser, startReviewServer } from "./server/reviewServer.js";
export type {
  AgentSetupOptions,
  AgentSetupResult,
  McpLaunchConfig,
  SetupLaunchMode,
  SetupTarget,
} from "./setup/agentSetup.js";
export {
  buildRpatchPluginFiles,
  resolveMcpLaunchConfig,
  runAgentSetup,
} from "./setup/agentSetup.js";
export { notifyOs, runTuiHomeMenu, runTuiReview } from "./tui/interactive.js";
export type * from "./types.js";
export {
  AGENT_ENV_KEYS,
  parseArgs,
  printHelp,
  shouldRunHeadless,
} from "./utils/args.js";
export { readClipboard, writeClipboard } from "./utils/clipboard.js";
export {
  checkPathPolicy,
  DEFAULT_PROTECTED_PATHS,
  isPathAllowed,
  isPathProtected,
  loadConfig,
} from "./utils/config.js";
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
export { RPATCH_PROMPT_SPEC } from "./utils/promptSpec.js";
