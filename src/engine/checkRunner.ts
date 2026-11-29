import { existsSync } from "node:fs";
import { join } from "node:path";

import type { CheckRunResult, CheckTool } from "../types.js";

function spawnCommand(cmd: string[], cwd: string): CheckRunResult {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  const output = [stdout, stderr].filter(Boolean).join("\n");
  return {
    ok: proc.exitCode === 0,
    command: cmd.join(" "),
    output,
    exitCode: proc.exitCode,
  };
}

export function runCheck(
  tool: CheckTool = "auto",
  baseDir = process.cwd(),
): CheckRunResult {
  const bunBin = Bun.which("bun") ?? process.execPath;

  if (tool === "bun") {
    return spawnCommand([bunBin, "check"], baseDir);
  }

  if (tool === "tsc") {
    const tscBin = Bun.which("tsc");
    const cmd = tscBin
      ? [tscBin, "--noEmit", "--pretty", "false"]
      : [bunBin, "x", "tsc", "--noEmit", "--pretty", "false"];
    return spawnCommand(cmd, baseDir);
  }

  if (tool === "biome") {
    const biomeBin = Bun.which("biome");
    const cmd = biomeBin
      ? [biomeBin, "check", "."]
      : [bunBin, "x", "biome", "check", "."];
    return spawnCommand(cmd, baseDir);
  }

  // auto: run bun check (or tsc) and biome check if configured
  const outputs: string[] = [];
  const commands: string[] = [];
  let exitCode = 0;

  if (existsSync(join(baseDir, "tsconfig.json"))) {
    const res = spawnCommand([bunBin, "check"], baseDir);
    commands.push(res.command);
    if (res.output.trim()) outputs.push(res.output.trim());
    if (res.exitCode !== 0) exitCode = res.exitCode;
  }

  const hasBiomeConfig =
    existsSync(join(baseDir, "biome.json")) ||
    existsSync(join(baseDir, "biome.jsonc"));
  const biomeBin = Bun.which("biome");
  if (hasBiomeConfig && biomeBin) {
    const res = spawnCommand([biomeBin, "check", "."], baseDir);
    commands.push(res.command);
    if (res.output.trim()) outputs.push(res.output.trim());
    if (res.exitCode !== 0) exitCode = res.exitCode;
  }

  if (commands.length === 0) {
    return spawnCommand([bunBin, "check"], baseDir);
  }

  return {
    ok: exitCode === 0,
    command: commands.join(" && "),
    output: outputs.join("\n"),
    exitCode,
  };
}

export function runGitDiff(baseDir = process.cwd()): CheckRunResult {
  const gitBin = Bun.which("git");
  if (!gitBin) {
    return {
      ok: false,
      command: "git diff",
      output: "git executable not found in PATH",
      exitCode: 127,
    };
  }
  return spawnCommand([gitBin, "diff"], baseDir);
}
