import type { InputFormat } from "../types.js";
import { RE_BIOME_DIAG, RE_TSC_PIPE, RE_TSC_PRETTY } from "./diagnostics.js";
import { RE_DELETE, RE_HEADER, RE_SEARCH } from "./searchReplace.js";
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
  if (hasHeader && (hasSearch || hasDelete)) return true;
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
  for (const line of lines) {
    if (RE_SEARCH.test(line.trim())) return "search-replace";
  }
  if (/^diff --git /m.test(prepared)) return "unified";
  if (/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m.test(prepared)) return "unified";
  if (/^--- (a\/|\/dev\/null)/m.test(prepared)) return "unified";
  for (const line of Bun.stripANSI(prepared).replace(/\r/g, "").split("\n")) {
    if (
      RE_BIOME_DIAG.test(line) ||
      RE_TSC_PIPE.test(line) ||
      RE_TSC_PRETTY.test(line)
    ) {
      return "diagnostics";
    }
  }
  return null;
}
