import { existsSync } from "node:fs";

import { applyPatches } from "../engine/apply.js";
import { buildPayload } from "../engine/diffLines.js";
import type {
  FileApplyResult,
  FilePatch,
  Flags,
  PathPolicy,
} from "../types.js";
import { log } from "../utils/logger.js";
import { safeAbsPath } from "../utils/path.js";
import { REVIEW_HTML } from "./reviewHtml.js";

export function openBrowser(url: string): void {
  const plat = process.platform;
  const cmd =
    plat === "win32"
      ? ["cmd", "/c", "start", "", url]
      : plat === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
  } catch {
    log.warn(`Could not open browser automatically — open manually: ${url}`);
  }
}

export interface ReviewServerCallbacks {
  onApply?: (results: FileApplyResult[]) => void;
  onExit?: (code: number) => void;
  pathPolicy?: PathPolicy;
  expectedHashes?: Record<string, string>;
}

export function startReviewServer(
  patches: FilePatch[],
  preview: FileApplyResult[],
  flags: Flags,
  activeRoot = process.cwd(),
  callbacks: ReviewServerCallbacks = {},
): ReturnType<typeof Bun.serve> {
  const payload = buildPayload(patches, preview, activeRoot);

  let finished = false;
  const server = Bun.serve({
    port: flags.port,
    async fetch(req) {
      const url = new URL(req.url);

      if (req.method === "GET" && url.pathname === "/") {
        return new Response(REVIEW_HTML, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (req.method === "GET" && url.pathname === "/api/patch") {
        return Response.json(payload);
      }
      if (req.method === "POST" && url.pathname === "/api/open") {
        const body = (await req.json().catch(() => ({}))) as {
          path?: string;
          line?: number;
        };
        const abs = body.path ? safeAbsPath(body.path, activeRoot) : null;
        if (!abs || !existsSync(abs)) {
          return Response.json(
            { ok: false, error: "File not found" },
            { status: 404 },
          );
        }
        try {
          Bun.openInEditor(abs, body.line ? { line: body.line } : undefined);
          return Response.json({ ok: true });
        } catch (err) {
          return Response.json(
            {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            { status: 500 },
          );
        }
      }
      if (req.method === "POST" && url.pathname === "/api/apply") {
        const body = (await req.json().catch(() => ({}))) as {
          approved?: string[];
          edits?: Record<string, string>;
        };
        const approved = new Set(body.approved ?? []);
        const edits = body.edits ?? {};
        const effectivePatches: FilePatch[] = patches.map((patch, fileIdx) => ({
          ...patch,
          ops: patch.ops.map((op, opIdx) => {
            const id = `${fileIdx}:${opIdx}`;
            if (op.kind === "replace" && typeof edits[id] === "string") {
              const nextLines = edits[id].replace(/\r\n/g, "\n").split("\n");
              return { ...op, replace: nextLines };
            }
            return op;
          }),
        }));
        const results = applyPatches(effectivePatches, {
          write: true,
          approved,
          exact: flags.exact,
          baseDir: activeRoot,
          expectedHashes: callbacks.expectedHashes ?? flags.expectedHash,
          pathPolicy: callbacks.pathPolicy,
        });
        callbacks.onApply?.(results);
        const ok = results.every((r) => r.status !== "error");
        finish(ok ? 0 : 1);
        return Response.json({ ok, results });
      }
      if (req.method === "POST" && url.pathname === "/api/close") {
        log.warn("Review cancelled — no files were written.");
        finish(0);
        return Response.json({ ok: true });
      }
      return new Response("Not found", { status: 404 });
    },
  });

  function finish(code: number): void {
    if (finished) return;
    finished = true;
    setTimeout(() => {
      server.stop();
      if (callbacks.onExit) {
        callbacks.onExit(code);
        return;
      }
      if (code === 0) {
        log.success("Done. Review server stopped.");
      } else {
        log.warn("Review finished with errors. Server stopped.");
      }
      process.exit(code);
    }, 250);
  }

  const url = server.url.toString();
  log.cmd(`Review UI: ${url}`);
  log.info("Server stops automatically after apply/cancel, or press Ctrl+C.");
  if (!flags.noOpen) openBrowser(url);

  return server;
}
