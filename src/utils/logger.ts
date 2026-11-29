const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";

export function isAnsiEnabled(): boolean {
  return Boolean(
    Bun.enableANSIColors && process.stdout.isTTY && !process.env.NO_COLOR,
  );
}

export function colorize(cssColor: string, text: string, bold = false): string {
  if (!isAnsiEnabled()) return text;
  const seq = Bun.color(cssColor, "ansi");
  if (!seq) return bold ? `${BOLD}${text}${RESET}` : text;
  return `${bold ? BOLD : ""}${seq}${text}${RESET}`;
}

export const c = {
  bold: (s: string) => (isAnsiEnabled() ? `${BOLD}${s}${RESET}` : s),
  green: (s: string) => colorize("#3fb950", s),
  red: (s: string) => colorize("#f85149", s),
  yellow: (s: string) => colorize("#d29922", s),
  gray: (s: string) => colorize("#8b949e", s),
  blue: (s: string) => colorize("#58a6ff", s),
  cyanBold: (s: string) => colorize("#39c5cf", s, true),
};

export function write(text: string): void {
  process.stdout.write(text);
}

export function getTerminalWidth(fallback = 100): number {
  const cols = process.stdout.columns;
  return typeof cols === "number" && cols >= 40 ? cols : fallback;
}

export function wrapTerminalLine(
  text: string,
  maxWidth = getTerminalWidth(),
): string {
  if (Bun.stringWidth(text) <= maxWidth) return text;
  return Bun.wrapAnsi(text, maxWidth, { hard: true, trim: false });
}

function formatTimestamp(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatLogLine(level: string, cssColor: string, msg: string): string {
  const ts = formatTimestamp();
  const ansiStderr = Boolean(
    Bun.enableANSIColors && process.stderr.isTTY && !process.env.NO_COLOR,
  );
  if (!ansiStderr) return `[${level}] ${ts} ${msg}\n`;
  const levelSeq = Bun.color(cssColor, "ansi") ?? "";
  const graySeq = Bun.color("#8b949e", "ansi") ?? "";
  return `${levelSeq}[${level}]${RESET} ${graySeq}${ts}${RESET} ${msg}\n`;
}

export const log = {
  info: (msg: string) =>
    process.stderr.write(formatLogLine("INFO", "#39c5cf", msg)),
  warn: (msg: string) =>
    process.stderr.write(formatLogLine("WARN", "#d29922", msg)),
  error: (msg: string) =>
    process.stderr.write(formatLogLine("ERROR", "#f85149", msg)),
  success: (msg: string) =>
    process.stderr.write(formatLogLine("SUCCESS", "#3fb950", msg)),
  cmd: (msg: string) =>
    process.stderr.write(formatLogLine("CMD", "#58a6ff", msg)),
};
