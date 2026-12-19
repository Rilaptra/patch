import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export function normalizePath(
  raw: string,
  opts?: { stripDiffPrefix?: boolean },
): string | null {
  let p = raw.trim();
  p = p.replace(/^[`"']+|[`"']+$/g, "");
  p = p.replace(/\\/g, "/");
  if (opts?.stripDiffPrefix) {
    p = p.replace(/^a\//, "").replace(/^b\//, "");
  }
  while (p.startsWith("./")) p = p.slice(2);
  p = p.replace(/:$/, "");
  if (!p || p === "." || p === "/") return null;
  return p;
}

function isEscapingRelative(rel: string): boolean {
  return (
    !rel ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  );
}

export function safeAbsPath(
  repoRel: string,
  baseDir = process.cwd(),
): string | null {
  const abs = resolve(baseDir, repoRel);
  const rel = relative(baseDir, abs);
  if (isEscapingRelative(rel)) return null;

  const realBase = existsSync(baseDir)
    ? realpathSync(baseDir)
    : resolve(baseDir);
  let probe = abs;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const realProbe = realpathSync(probe);
    if (realProbe !== realBase) {
      const realRel = relative(realBase, realProbe);
      if (isEscapingRelative(realRel)) return null;
    }
  }
  return abs;
}

export function opId(fileIdx: number, opIdx: number): string {
  return `${fileIdx}:${opIdx}`;
}

export function detectEol(content: string): "\r\n" | "\n" {
  const crlf = (content.match(/\r\n/g) ?? []).length;
  const lf = (content.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

export function hashContent(content: string | Uint8Array): string {
  return Bun.SHA256.hash(content, "hex");
}
