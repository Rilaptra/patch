import type { InputFormat } from "../types.js";
import {
  RE_BIOME_DIAG,
  RE_DOTNET_DIAG,
  RE_MYPY_DIAG,
  RE_PYRIGHT_DIAG,
  RE_RUFF_DIAG,
  RE_TSC_PIPE,
  RE_TSC_PRETTY,
} from "./diagnostics.js";
import { RE_DELETE, RE_HEADER, RE_RENAME, RE_SEARCH } from "./searchReplace.js";
import { RE_HUNK } from "./unified.js";

export interface ExtractedCodeBlock {
  language: string;
  content: string;
}

export function extractMarkdownCodeBlocks(text: string): ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = [];
  Bun.markdown.render(
    text,
    {
      code(children, meta) {
        blocks.push({
          language: (meta?.language ?? "").trim().toLowerCase(),
          content: children,
        });
        return "";
      },
    },
    { noIndentedCodeBlocks: true },
  );
  return blocks;
}

function isSelfContainedPatchBlock(block: ExtractedCodeBlock): boolean {
  const content = block.content.replace(/\r/g, "");
  const lines = content.split("\n");
  const hasHeader = lines.some((l) => RE_HEADER.test(l));
  const hasSearch = lines.some((l) => RE_SEARCH.test(l.trim()));
  const hasDelete = lines.some((l) => RE_DELETE.test(l.trim()));
  const hasRename = lines.some((l) => RE_RENAME.test(l.trim()));
  if (hasHeader && (hasSearch || hasDelete || hasRename)) return true;
  if (/^diff --git /m.test(content)) return true;
  if (/^--- \S+/m.test(content) && /^\+\+\+ \S+/m.test(content)) return true;
  if (block.language === "diff" || block.language === "patch") {
    return RE_HUNK.test(content) || hasSearch;
  }
  return false;
}

// Extract fenced patch blocks from prose-heavy LLM markdown replies without
// breaking raw patches that happen to modify markdown files containing fences.
export function preprocessMarkdownInput(text: string): string {
  const normalized = text.replace(/\r/g, "");
  const firstFenceIdx = normalized.search(/^```/m);
  if (firstFenceIdx === -1) return text;

  const beforeFirstFence = normalized.slice(0, firstFenceIdx);
  const hasRawPatchBeforeFence =
    beforeFirstFence.split("\n").some((l) => RE_SEARCH.test(l.trim())) ||
    /^diff --git /m.test(beforeFirstFence) ||
    (/^--- \S+/m.test(beforeFirstFence) &&
      /^\+\+\+ \S+/m.test(beforeFirstFence));
  if (hasRawPatchBeforeFence) return text;

  const blocks = extractMarkdownCodeBlocks(normalized);
  const patchBlocks = blocks.filter(isSelfContainedPatchBlock);
  if (patchBlocks.length === 0) return text;

  return patchBlocks.map((b) => b.content.trimEnd()).join("\n\n");
}

export function detectFormat(text: string): InputFormat | null {
  const prepared = preprocessMarkdownInput(text);
  const lines = prepared.replace(/\r/g, "").split("\n");
  const hasSearchReplace = lines.some((line) => {
    const t = line.trim();
    return RE_SEARCH.test(t) || RE_DELETE.test(t) || RE_RENAME.test(t);
  });

  // Ignore diff-like lines appearing inside SEARCH/REPLACE block bodies
  let inSrBody = false;
  let hasUnified = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (RE_SEARCH.test(t)) {
      inSrBody = true;
      continue;
    }
    if (inSrBody) {
      if (/^>{7}\s*REPLACE/i.test(t)) inSrBody = false;
      continue;
    }
    const next = lines[i + 1] ?? "";
    if (
      /^diff --git /.test(line) ||
      /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(line) ||
      (/^--- \S+/.test(line) && /^\+\+\+ \S+/.test(next))
    ) {
      hasUnified = true;
      break;
    }
  }

  if (hasSearchReplace && hasUnified) return "mixed";
  if (hasSearchReplace) return "search-replace";
  if (hasUnified) return "unified";

  for (const line of Bun.stripANSI(prepared).replace(/\r/g, "").split("\n")) {
    if (
      RE_BIOME_DIAG.test(line) ||
      RE_TSC_PIPE.test(line) ||
      RE_TSC_PRETTY.test(line) ||
      RE_RUFF_DIAG.test(line) ||
      RE_MYPY_DIAG.test(line) ||
      RE_PYRIGHT_DIAG.test(line) ||
      RE_DOTNET_DIAG.test(line) ||
      /^\(fail\)\s+/.test(line.trim())
    ) {
      return "diagnostics";
    }
  }
  return null;
}
