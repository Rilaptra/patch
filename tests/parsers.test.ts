import { describe, expect, test } from "bun:test";

import {
  detectFormat,
  extractMarkdownCodeBlocks,
  parseDiagnostics,
  parseSearchReplace,
  parseUnified,
  preprocessMarkdownInput,
} from "../src/index.js";

describe("format detection & Bun.markdown extraction", () => {
  test("detectFormat identifies SEARCH/REPLACE, unified diff, and ANSI diagnostics", () => {
    const sr = [
      "--- src/a.ts",
      "<<<<<<< SEARCH",
      "const a = 1;",
      "=======",
      "const a = 2;",
      ">>>>>>> REPLACE",
    ].join("\n");
    expect(detectFormat(sr)).toBe("search-replace");

    const unified = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      "-const a = 1;",
      "+const a = 2;",
    ].join("\n");
    expect(detectFormat(unified)).toBe("unified");

    const coloredTsc =
      "\x1b[96msrc/a.ts\x1b[0m:\x1b[93m10\x1b[0m:\x1b[93m5\x1b[0m - error TS2322: Type 'string' is not assignable to type 'number'.";
    expect(detectFormat(coloredTsc)).toBe("diagnostics");
    expect(detectFormat("just random text with no diff")).toBeNull();
  });

  test("extracts fenced diff blocks from prose-heavy LLM markdown via Bun.markdown", () => {
    const llmReply = [
      "Sure! Here is the fix for `src/app.ts`:",
      "",
      "```diff",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,1 +1,1 @@",
      "-export const ok = false;",
      "+export const ok = true;",
      "```",
      "",
      "Let me know if you want tests as well!",
    ].join("\n");

    const blocks = extractMarkdownCodeBlocks(llmReply);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.language).toBe("diff");

    const extracted = preprocessMarkdownInput(llmReply);
    expect(detectFormat(extracted)).toBe("unified");
    const { patches, errors } = parseUnified(extracted.split("\n"));
    expect(errors).toEqual([]);
    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe("src/app.ts");
  });
});

describe("parseSearchReplace & parseUnified", () => {
  test("parseSearchReplace handles modify, create, delete, and reports orphan markers", () => {
    const text = [
      "<<<<<<< SEARCH",
      "orphan",
      "=======",
      "orphan2",
      ">>>>>>> REPLACE",
      "--- src/new.ts",
      "<<<<<<< SEARCH",
      "=======",
      "export const created = 1;",
      ">>>>>>> REPLACE",
      "--- src/old.ts",
      ">>>>>>> DELETE",
    ].join("\n");

    const { patches, errors } = parseSearchReplace(text.split("\n"));
    expect(errors.length).toBeGreaterThan(0);
    expect(patches.map((p) => p.path)).toEqual(["src/new.ts", "src/old.ts"]);
    expect(patches[0]?.ops[0]?.kind).toBe("create");
    expect(patches[1]?.ops[0]?.kind).toBe("delete");
  });

  test("parseUnified handles blank context lines missing leading space", () => {
    const diff = [
      "--- a/foo.ts",
      "+++ b/foo.ts",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "",
      "-const b = 2;",
      "+const b = 3;",
    ].join("\n");
    const { patches, errors } = parseUnified(diff.split("\n"));
    expect(errors).toEqual([]);
    expect(patches[0]?.ops[0]).toMatchObject({
      kind: "replace",
      search: ["const a = 1;", "", "const b = 2;"],
      replace: ["const a = 1;", "", "const b = 3;"],
    });
  });

  test("parseDiagnostics strips ANSI codes and parses both biome and tsc lines", () => {
    const output = [
      "\x1b[31msrc/index.ts(4,12): error TS2304: Cannot find name 'foo'.\x1b[0m",
      "src/utils.ts:8:3 lint/suspicious/noConsole  FIXABLE  ━━━━━━━━━━",
      "  × Don't use console.",
    ].join("\n");

    const diags = parseDiagnostics(output);
    expect(diags).toHaveLength(2);
    expect(diags[0]).toMatchObject({
      path: "src/index.ts",
      line: 4,
      col: 12,
      source: "tsc",
      rule: "TS2304",
    });
    expect(diags[1]).toMatchObject({
      path: "src/utils.ts",
      line: 8,
      col: 3,
      source: "biome",
      rule: "lint/suspicious/noConsole",
      message: "Don't use console.",
    });
  });
});
