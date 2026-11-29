import { isAbsolute, relative, resolve } from "node:path";

export function normalizePath(raw: string): string | null {
  let p = raw.trim();
  p = p.replace(/^[`"']+|[`"']+$/g, "");
  p = p.replace(/\\/g, "/");
  p = p.replace(/^a\//, "").replace(/^b\//, "");
  while (p.startsWith("./")) p = p.slice(2);
  p = p.replace(/:$/, "");
  if (!p || p === "." || p === "/") return null;
  return p;
}

export function safeAbsPath(
  repoRel: string,
  baseDir = process.cwd(),
): string | null {
  const abs = resolve(baseDir, repoRel);
  const rel = relative(baseDir, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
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
