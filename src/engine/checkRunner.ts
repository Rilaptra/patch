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

  if (tool === "test") {
    return spawnCommand([bunBin, "test"], baseDir);
  }

  if (tool === "ruff") {
    const ruffBin = Bun.which("ruff");
    if (!ruffBin) {
      return {
        ok: false,
        command: "ruff check .",
        output: "ruff not found in PATH",
        exitCode: 127,
      };
    }
    return spawnCommand(
      [ruffBin, "check", "--output-format", "concise", "."],
      baseDir,
    );
  }

  if (tool === "mypy") {
    const mypyBin = Bun.which("mypy");
    if (!mypyBin) {
      return {
        ok: false,
        command: "mypy .",
        output: "mypy not found in PATH",
        exitCode: 127,
      };
    }
    return spawnCommand([mypyBin, "--show-column-numbers", "."], baseDir);
  }

  if (tool === "pyright") {
    const pyrightBin = Bun.which("pyright");
    if (!pyrightBin) {
      return {
        ok: false,
        command: "pyright",
        output: "pyright not found in PATH",
        exitCode: 127,
      };
    }
    return spawnCommand([pyrightBin], baseDir);
  }

  if (tool === "dotnet") {
    const dotnetBin = Bun.which("dotnet");
    if (!dotnetBin) {
      return {
        ok: false,
        command: "dotnet build",
        output: "dotnet not found in PATH",
        exitCode: 127,
      };
    }
    return spawnCommand([dotnetBin, "build", "--nologo", "-v", "q"], baseDir);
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

export function runGitDiff(
  baseDir = process.cwd(),
  opts?: { staged?: boolean; paths?: string[] },
): CheckRunResult {
  const gitBin = Bun.which("git");
  if (!gitBin) {
    return {
      ok: false,
      command: "git diff",
      output: "git executable not found in PATH",
      exitCode: 127,
    };
  }
  const cmd = [gitBin, "diff"];
  if (opts?.staged) cmd.push("--cached");
  if (opts?.paths && opts.paths.length > 0) {
    cmd.push("--", ...opts.paths);
  }
  return spawnCommand(cmd, baseDir);
}

export function runGitCommitDiff(
  ref: string,
  baseDir = process.cwd(),
): CheckRunResult {
  const gitBin = Bun.which("git");
  if (!gitBin) {
    return {
      ok: false,
      command: `git show ${ref}`,
      output: "git executable not found in PATH",
      exitCode: 127,
    };
  }
  return spawnCommand([gitBin, "show", "--format=", "--patch", ref], baseDir);
}

export function stageGitFiles(
  paths: string[],
  baseDir = process.cwd(),
): CheckRunResult {
  const gitBin = Bun.which("git");
  if (!gitBin) {
    return {
      ok: false,
      command: "git add",
      output: "git executable not found in PATH",
      exitCode: 127,
    };
  }
  return spawnCommand([gitBin, "add", "--", ...paths], baseDir);
}
