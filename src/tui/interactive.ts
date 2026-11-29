import { buildPayload, formatDryRun } from "../engine/diffLines.js";
import { findLatestBackup } from "../engine/rollback.js";
import type { FileApplyResult, FilePatch, Flags, HunkView } from "../types.js";
import { c, write } from "../utils/logger.js";

export type TuiHomeAction =
  "clipboard" | "paste" | "check" | "git" | "undo" | "prompt" | "exit";

export type TuiReviewOutcome =
  | { action: "apply"; approved: Set<string> }
  | { action: "browser" }
  | { action: "cancel" };

interface TuiSelectInstance<T> {
  title(text: string): this;
  add(label: string, value: T, opts?: { desc?: string }): this;
  run(): Promise<T | null | undefined>;
}

interface TuiConfirmInstance {
  run(): Promise<boolean>;
}

interface TuiToastInstance {
  setTitle(title: string): this;
  setAppName(name: string): this;
  setSound(sound: string): this;
  show(): Promise<unknown>;
}

interface TuiModule {
  Select?: new <T = string>() => TuiSelectInstance<T>;
  Confirm?: new (opts: { title: string }) => TuiConfirmInstance;
  CancelError?: new (...args: unknown[]) => Error;
  ToastBuilder?: {
    create?: (message: string) => TuiToastInstance;
  };
}

// Structural loader avoids TS2339 under NodeNext when @rilaptra/tui@1.0.0
// emits extensionless re-exports in dist/index.d.ts, while remaining forward-compatible.
async function loadTui(): Promise<TuiModule> {
  return (await import("@rilaptra/tui")) as unknown as TuiModule;
}

function isCancelError(err: unknown, cancelErrorCtor?: unknown): boolean {
  if (typeof cancelErrorCtor === "function" && err instanceof cancelErrorCtor) {
    return true;
  }
  if (err instanceof Error) {
    return (
      err.name === "CancelError" || /cancel|abort|interrupt/i.test(err.message)
    );
  }
  return false;
}

export async function notifyOs(title: string, message: string): Promise<void> {
  try {
    const tui = await loadTui();
    if (!tui.ToastBuilder?.create) return;
    await tui.ToastBuilder.create(message)
      .setTitle(title)
      .setAppName("rpatch")
      .setSound("Default")
      .show();
  } catch {
    // Silently skip notifications on headless or unsupported terminals
  }
}

export async function runTuiHomeMenu(
  baseDir = process.cwd(),
): Promise<TuiHomeAction> {
  const tui = await loadTui();
  const Select = tui.Select;
  if (!Select) return "exit";
  const latestBackup = findLatestBackup(baseDir);

  try {
    const sel = new Select<TuiHomeAction>()
      .title("⚡ rpatch — Choose an action")
      .add("📋 Apply from Clipboard", "clipboard", {
        desc: "Read AI patch or diagnostics directly from OS clipboard",
      })
      .add("📝 Paste Patch Interactively", "paste", {
        desc: "Paste diff/patch output straight into the terminal",
      })
      .add("🩺 Run Checker -> Skeleton", "check", {
        desc: "Run auto checker (bun/tsc/biome/ruff/dotnet) and emit skeleton",
      })
      .add("🌿 Review Unstaged Git Diff", "git", {
        desc: "Inspect current `git diff` changes",
      })
      .add("⏪ Undo Last Backup", "undo", {
        desc: latestBackup
          ? `Restore ${latestBackup.split(/[\\/]/).pop()}`
          : "No backup found in cwd",
      })
      .add("📄 Print AI Prompt Spec", "prompt", {
        desc: "Output compact rpatch protocol instructions for LLMs",
      })
      .add("✖ Exit", "exit", { desc: "Quit rpatch" });
    return (await sel.run()) ?? "exit";
  } catch (err) {
    if (isCancelError(err, tui.CancelError)) return "exit";
    throw err;
  }
}

function printSingleHunk(filePath: string, hunk: HunkView): void {
  write(`\n${c.bold(filePath)} ${c.gray(`· ${hunk.header}`)}\n`);
  if (hunk.error) write(`${c.red(`  ⚠ ${hunk.error}`)}\n`);
  for (const l of hunk.lines) {
    if (l.t === "add") write(`  ${c.green(`+ ${l.s}`)}\n`);
    else if (l.t === "del") write(`  ${c.red(`- ${l.s}`)}\n`);
    else write(`  ${c.gray(`  ${l.s}`)}\n`);
  }
  write("\n");
}

export async function runTuiReview(
  patches: FilePatch[],
  preview: FileApplyResult[],
  _flags: Flags,
  activeRoot = process.cwd(),
): Promise<TuiReviewOutcome> {
  const tui = await loadTui();
  const Select = tui.Select;
  const Confirm = tui.Confirm;
  if (!Select || !Confirm) return { action: "browser" };
  const payload = buildPayload(patches, preview, activeRoot);

  const hunkMap = new Map<string, { filePath: string; hunk: HunkView }>();
  const validIds: string[] = [];
  for (const file of payload.files) {
    for (const h of file.hunks) {
      hunkMap.set(h.id, { filePath: file.path, hunk: h });
      if (h.status === "ok") validIds.push(h.id);
    }
  }

  const selected = new Set<string>(validIds);
  const totalAdds = payload.files.reduce((acc, f) => acc + f.adds, 0);
  const totalDels = payload.files.reduce((acc, f) => acc + f.dels, 0);

  try {
    while (true) {
      const menu = new Select<string>().title(
        `⚡ rpatch TUI · ${payload.files.length} file(s) · ${selected.size}/${validIds.length} valid block(s) selected (+${totalAdds} -${totalDels})`,
      );

      menu.add(`▶ Apply selected (${selected.size} block(s))`, "__apply__", {
        desc:
          selected.size > 0
            ? "Confirm and write selected changes to disk"
            : "Select at least one valid block first",
      });
      menu.add("👁 Preview full diff", "__preview__", {
        desc: "Print ANSI-colored diff preview in terminal",
      });
      menu.add("☑ Select all valid blocks", "__all__", {
        desc: `Enable all ${validIds.length} valid block(s)`,
      });
      menu.add("☐ Deselect all blocks", "__none__", {
        desc: "Clear all selections",
      });
      menu.add("🌐 Switch to Browser Review UI", "__browser__", {
        desc: "Launch full side-by-side & inline-edit web UI",
      });

      for (const file of payload.files) {
        for (const h of file.hunks) {
          const isOk = h.status === "ok";
          const checked = isOk && selected.has(h.id);
          const mark = !isOk ? "[✗]" : checked ? "[✓]" : "[ ]";
          const fuzzy =
            h.matchType && h.matchType !== "exact" ? ` [${h.matchType}]` : "";
          const adds = h.lines.filter((l) => l.t === "add").length;
          const dels = h.lines.filter((l) => l.t === "del").length;
          menu.add(
            `${mark} ${file.path} · ${h.header}${fuzzy}`,
            `hunk:${h.id}`,
            {
              desc: isOk
                ? `+${adds} -${dels} (select to inspect/toggle)`
                : (h.error ?? "match failed"),
            },
          );
        }
      }

      menu.add("✖ Cancel", "__cancel__", {
        desc: "Abort without writing any files",
      });

      const choice = await menu.run();

      if (!choice || choice === "__cancel__") return { action: "cancel" };
      if (choice === "__browser__") return { action: "browser" };
      if (choice === "__all__") {
        for (const id of validIds) selected.add(id);
        continue;
      }
      if (choice === "__none__") {
        selected.clear();
        continue;
      }
      if (choice === "__preview__") {
        write(formatDryRun(patches, preview, activeRoot));
        continue;
      }
      if (choice === "__apply__") {
        if (selected.size === 0) continue;
        const confirmed = await new Confirm({
          title: `Apply ${selected.size} block(s) across ${payload.files.length} file(s)?`,
        }).run();
        if (confirmed) return { action: "apply", approved: selected };
        continue;
      }
      if (choice.startsWith("hunk:")) {
        const id = choice.slice(5);
        const entry = hunkMap.get(id);
        if (!entry) continue;
        printSingleHunk(entry.filePath, entry.hunk);
        if (entry.hunk.status === "ok") {
          if (selected.has(id)) selected.delete(id);
          else selected.add(id);
        }
      }
    }
  } catch (err) {
    if (isCancelError(err, tui.CancelError)) return { action: "cancel" };
    throw err;
  }
}
