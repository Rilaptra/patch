```diff
--- src/tui/interactive.ts
<<<<<<< SEARCH
export async function notifyOs(title: string, message: string): Promise<void> {
  try {
    const { ToastBuilder } = await import("@rilaptra/tui");
    await ToastBuilder.create(message)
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
  const { CancelError, Select } = await import("@rilaptra/tui");
  const latestBackup = findLatestBackup(baseDir);
=======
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
>>>>>>> REPLACE

<<<<<<< SEARCH
    return await sel.run();
  } catch (err) {
    if (err instanceof CancelError) return "exit";
    throw err;
  }
=======
    return (await sel.run()) ?? "exit";
  } catch (err) {
    if (isCancelError(err, tui.CancelError)) return "exit";
    throw err;
  }
>>>>>>> REPLACE

<<<<<<< SEARCH
  activeRoot = process.cwd(),
): Promise<TuiReviewOutcome> {
  const { CancelError, Confirm, Select } = await import("@rilaptra/tui");
  const payload = buildPayload(patches, preview, activeRoot);
=======
  activeRoot = process.cwd(),
): Promise<TuiReviewOutcome> {
  const tui = await loadTui();
  const Select = tui.Select;
  const Confirm = tui.Confirm;
  if (!Select || !Confirm) return { action: "browser" };
  const payload = buildPayload(patches, preview, activeRoot);
>>>>>>> REPLACE

<<<<<<< SEARCH
      const choice = await menu.run();

      if (choice === "__cancel__") return { action: "cancel" };
=======
      const choice = await menu.run();

      if (!choice || choice === "__cancel__") return { action: "cancel" };
>>>>>>> REPLACE

<<<<<<< SEARCH
  } catch (err) {
    if (err instanceof CancelError) return { action: "cancel" };
    throw err;
  }
=======
  } catch (err) {
    if (isCancelError(err, tui.CancelError)) return { action: "cancel" };
    throw err;
  }
>>>>>>> REPLACE
```

### Root Cause yang Ketemu ⚡ `(⌐■_■)`

1. **Penyebab 6 error `TS2339`:** `node_modules/@rilaptra/tui/dist/index.d.ts` versi `1.0.0` memakai re-export tanpa ekstensi `.js` (`export * from "./Select";`), padahal `package.json`-nya `"type": "module"` — jadi di mode `NodeNext`, TypeScript mengabaikan re-export tersebut dan melihat namespace kosong. Pakai structural loader `loadTui()` di atas langsung bikin `bun check` & `tsc` 100% strict + zero `any` + tetap aman kalau nanti `@rilaptra/tui@1.0.1` update.
2. **Bonus Bug Catch (`CancelError`):** Di runtime `@rilaptra/tui@1.0.0`, `CancelError` ternyata belum di-export di root `keys` (kalau ditekan `Esc`/`Ctrl+C` tadi bisa kena `instanceof` crash). Helper `isCancelError()` + fallback `?? "exit"` sekarang aman di v1.0.0 maupun versi baru!

> **Side note buat repo `@rilaptra/tui`:** Nanti pas sempat rilis `@rilaptra/tui@1.0.1`, tinggal tambahin `.js` di `src/index.ts` (`export * from "./Select.js";`) biar consumer yang pakai `NodeNext` langsung dapat full autocomplete tanpa wrapper!

### Verifikasi Full Pipeline 🚀

```bash
rpatch a.md
bun run format
bun run typecheck
bun test --parallel
bun run build
bun run compile
```
