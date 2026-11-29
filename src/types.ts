export type PatchFormat = "search-replace" | "unified";
export type InputFormat = PatchFormat | "diagnostics";
export type MatchType = "exact" | "trimmed" | "collapsed";
export type CheckTool = "auto" | "bun" | "tsc" | "biome";

export interface Diagnostic {
  path: string;
  line?: number;
  col?: number;
  source: "biome" | "tsc";
  rule?: string;
  message: string;
}

export interface ReplaceOp {
  kind: "replace";
  search: string[];
  replace: string[];
  lineHint?: number;
  headerText?: string;
}

export interface CreateOp {
  kind: "create";
  content: string[];
}

export interface DeleteOp {
  kind: "delete";
}

export type Op = ReplaceOp | CreateOp | DeleteOp;

export interface FilePatch {
  path: string;
  ops: Op[];
  format: PatchFormat;
}

export interface ParseOutcome {
  patches: FilePatch[];
  errors: string[];
}

export interface DiffLine {
  t: "ctx" | "add" | "del";
  s: string;
}

export interface NearestMatch {
  line: number;
  score: number;
  snippet: string[];
}

export interface OpResult {
  id: string;
  ok: boolean;
  error?: string;
  matchType?: MatchType;
  nearestMatch?: NearestMatch;
}

export interface FileApplyResult {
  path: string;
  status: "changed" | "error" | "skipped";
  action: "modify" | "create" | "delete";
  ops: OpResult[];
  error?: string;
  fileHash?: string;
  afterHash?: string;
}

export interface HunkView {
  id: string;
  header: string;
  status: "ok" | "error";
  error?: string;
  matchType?: MatchType;
  line?: number;
  lines: DiffLine[];
}

export interface Payload {
  files: Array<{
    path: string;
    status: FileApplyResult["status"];
    action: FileApplyResult["action"];
    error?: string;
    fileHash?: string;
    adds: number;
    dels: number;
    hunks: HunkView[];
  }>;
}

export interface ApplyOptions {
  write: boolean;
  approved: Set<string> | null;
  exact?: boolean;
  baseDir?: string;
  expectedHashes?: Record<string, string>;
}

export interface SkeletonResult {
  skeleton: string;
  blocks: number;
  files: number;
  warnings: string[];
  fileHashes: Record<string, string>;
}

export interface BackupResult {
  path: string;
  files: string[];
}

export interface CheckRunResult {
  ok: boolean;
  command: string;
  output: string;
  exitCode: number;
}

export interface Flags {
  dryRun: boolean;
  yes: boolean;
  agent: boolean;
  json: boolean;
  jsonl: boolean;
  atomic: boolean;
  exact: boolean;
  ui: boolean;
  noOpen: boolean;
  help: boolean;
  port: number;
  cwd?: string;
  out?: string;
  context: number;
  expectedHash: Record<string, string>;
  fromCheck?: CheckTool;
  fromGit: boolean;
  backup?: string | true;
}

export interface ReportSummary {
  changed: number;
  failed: number;
  skipped: number;
}

export interface JsonReport {
  ok: boolean;
  mode: "dry-run" | "apply";
  format: InputFormat | null;
  atomic: boolean;
  aborted: boolean;
  error?: string;
  backupPath?: string | null;
  parseErrors: string[];
  summary: ReportSummary;
  files: FileApplyResult[];
}

export type JsonlEvent =
  | {
      event: "start";
      mode: "dry-run" | "apply" | "diagnostics";
      format: InputFormat | null;
      atomic: boolean;
      fileCount: number;
      parseErrors: string[];
    }
  | {
      event: "file";
      file: FileApplyResult;
    }
  | {
      event: "summary";
      ok: boolean;
      mode: "dry-run" | "apply";
      format: InputFormat | null;
      atomic: boolean;
      aborted: boolean;
      backupPath?: string | null;
      summary: ReportSummary;
    }
  | {
      event: "error";
      ok: false;
      mode: "dry-run" | "apply";
      format: InputFormat | null;
      atomic: boolean;
      aborted: boolean;
      error: string;
      parseErrors: string[];
    };
