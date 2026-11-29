export interface ClipboardReadResult {
  ok: boolean;
  text: string;
  error?: string;
}

export interface ClipboardWriteResult {
  ok: boolean;
  error?: string;
}

function findWindowsPowerShell(): string | null {
  return Bun.which("pwsh") ?? Bun.which("powershell");
}

export function readClipboard(): ClipboardReadResult {
  const plat = process.platform;

  if (plat === "win32") {
    const ps = findWindowsPowerShell();
    if (!ps) {
      return { ok: false, text: "", error: "PowerShell not found in PATH" };
    }
    const cmd =
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw";
    const proc = Bun.spawnSync(
      [ps, "-NoProfile", "-NonInteractive", "-Command", cmd],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (proc.exitCode !== 0) {
      return {
        ok: false,
        text: "",
        error: proc.stderr.toString().trim() || "Failed to read clipboard",
      };
    }
    return { ok: true, text: proc.stdout.toString().replace(/^\uFEFF/, "") };
  }

  const candidates: string[][] =
    plat === "darwin"
      ? [["pbpaste"]]
      : [
          ["wl-paste", "--no-newline"],
          ["xclip", "-selection", "clipboard", "-o"],
          ["xsel", "--clipboard", "--output"],
        ];

  for (const args of candidates) {
    const bin = Bun.which(args[0]);
    if (!bin) continue;
    const proc = Bun.spawnSync([bin, ...args.slice(1)], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode === 0) {
      return { ok: true, text: proc.stdout.toString().replace(/^\uFEFF/, "") };
    }
  }

  return {
    ok: false,
    text: "",
    error:
      "No clipboard utility found (need pbpaste, wl-paste, xclip, xsel, or PowerShell)",
  };
}

export function writeClipboard(text: string): ClipboardWriteResult {
  const plat = process.platform;
  const input = new TextEncoder().encode(text);

  if (plat === "win32") {
    const ps = findWindowsPowerShell();
    if (!ps) return { ok: false, error: "PowerShell not found in PATH" };
    const cmd =
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard ([Console]::In.ReadToEnd())";
    const proc = Bun.spawnSync(
      [ps, "-NoProfile", "-NonInteractive", "-Command", cmd],
      {
        stdin: input,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    return proc.exitCode === 0
      ? { ok: true }
      : {
          ok: false,
          error: proc.stderr.toString().trim() || "Failed to write clipboard",
        };
  }

  const candidates: string[][] =
    plat === "darwin"
      ? [["pbcopy"]]
      : [
          ["wl-copy"],
          ["xclip", "-selection", "clipboard", "-i"],
          ["xsel", "--clipboard", "--input"],
        ];

  for (const args of candidates) {
    const bin = Bun.which(args[0]);
    if (!bin) continue;
    const proc = Bun.spawnSync([bin, ...args.slice(1)], {
      stdin: input,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode === 0) return { ok: true };
  }

  return {
    ok: false,
    error:
      "No clipboard utility found (need pbcopy, wl-copy, xclip, xsel, or PowerShell)",
  };
}
