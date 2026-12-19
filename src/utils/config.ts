import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { PathPolicy, RpatchConfig } from "../types.js";

export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  ".env",
  ".env.*",
  "!.env.example",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".git/**",
];

function matchGlob(pattern: string, relPath: string): boolean {
  const isWin = process.platform === "win32";
  const norm = isWin
    ? relPath.replace(/\\/g, "/").toLowerCase()
    : relPath.replace(/\\/g, "/");
  const pat = isWin ? pattern.toLowerCase() : pattern;
  const glob = new Bun.Glob(pat);
  if (glob.match(norm)) return true;
  // Match bare filename patterns (e.g. ".env") inside nested folders too
  if (!pat.includes("/")) {
    const base = norm.split("/").pop() ?? norm;
    return glob.match(base);
  }
  return false;
}

export function isPathProtected(
  repoRelPath: string,
  patterns: readonly string[] = DEFAULT_PROTECTED_PATHS,
): boolean {
  let matched = false;
  for (const raw of patterns) {
    const pat = raw.trim();
    if (!pat) continue;
    if (pat.startsWith("!")) {
      if (matchGlob(pat.slice(1), repoRelPath)) matched = false;
    } else if (matchGlob(pat, repoRelPath)) {
      matched = true;
    }
  }
  return matched;
}

export function isPathAllowed(
  repoRelPath: string,
  allowPatterns?: readonly string[],
): boolean {
  if (!allowPatterns || allowPatterns.length === 0) return true;
  return allowPatterns.some((pat) => matchGlob(pat.trim(), repoRelPath));
}

export function checkPathPolicy(
  repoRelPath: string,
  policy?: PathPolicy,
): string | null {
  if (!policy) return null;
  if (!isPathAllowed(repoRelPath, policy.allowPaths)) {
    return `Blocked by allowPaths policy: ${repoRelPath}`;
  }
  if (
    !policy.allowProtected &&
    policy.protectedPaths &&
    policy.protectedPaths.length > 0
  ) {
    if (isPathProtected(repoRelPath, policy.protectedPaths)) {
      return `Blocked protected path: ${repoRelPath} (pass --allow-protected to override)`;
    }
  }
  return null;
}

export function loadConfig(baseDir = process.cwd()): RpatchConfig {
  const rcPath = join(baseDir, ".rpatchrc.json");
  if (existsSync(rcPath)) {
    try {
      return JSON.parse(readFileSync(rcPath, "utf-8")) as RpatchConfig;
    } catch {
      return {};
    }
  }

  const pkgPath = join(baseDir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
        rpatch?: RpatchConfig;
      };
      if (pkg.rpatch && typeof pkg.rpatch === "object") return pkg.rpatch;
    } catch {
      return {};
    }
  }
  return {};
}
