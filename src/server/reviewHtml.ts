export const REVIEW_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>rpatch — Review Patch</title>
    <style>
      :root {
        --bg: #0d1117;
        --panel: #161b22;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --green: #3fb950;
        --green-bg: rgba(63, 185, 80, 0.13);
        --red: #f85149;
        --red-bg: rgba(248, 81, 73, 0.13);
        --amber: #d29922;
        --amber-bg: rgba(210, 153, 34, 0.15);
        --blue: #58a6ff;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 14px/1.5 system-ui, "Segoe UI", sans-serif;
        padding-bottom: 80px;
      }
      header {
        position: sticky;
        top: 0;
        z-index: 10;
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
        padding: 12px 20px;
        background: rgba(13, 17, 23, 0.92);
        backdrop-filter: blur(6px);
        border-bottom: 1px solid var(--border);
      }
      .brand {
        font-weight: 700;
        font-size: 16px;
      }
      .brand .zap {
        color: var(--amber);
      }
      #stats {
        color: var(--muted);
        font-size: 13px;
      }
      .actions {
        margin-left: auto;
        display: flex;
        gap: 8px;
      }
      button {
        background: #21262d;
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px 14px;
        font-size: 13px;
        cursor: pointer;
      }
      button.sm {
        padding: 3px 9px;
        font-size: 12px;
      }
      button:hover {
        border-color: #8b949e;
      }
      button:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      button.primary {
        background: #238636;
        border-color: #2ea043;
        font-weight: 600;
      }
      button.primary:hover:not(:disabled) {
        background: #2ea043;
      }
      button.danger {
        background: transparent;
        border-color: #da3633;
        color: var(--red);
      }
      main {
        max-width: 1000px;
        margin: 0 auto;
        padding: 20px;
      }
      .card {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        margin-bottom: 18px;
        overflow: hidden;
      }
      .card.has-error {
        border-color: var(--red);
      }
      .file-head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        background: #1c2129;
        border-bottom: 1px solid var(--border);
        flex-wrap: wrap;
      }
      .file-path {
        font-family: ui-monospace, Consolas, monospace;
        font-weight: 600;
        word-break: break-all;
      }
      .file-actions {
        margin-left: auto;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .badge {
        font-size: 12px;
        padding: 1px 8px;
        border-radius: 10px;
      }
      .badge.add {
        color: var(--green);
        background: var(--green-bg);
      }
      .badge.del {
        color: var(--red);
        background: var(--red-bg);
      }
      .badge.action {
        color: var(--blue);
        background: rgba(88, 166, 255, 0.12);
      }
      .badge.fuzzy {
        color: var(--amber);
        background: var(--amber-bg);
      }
      .badge.error {
        color: var(--red);
        background: var(--red-bg);
      }
      .hunk {
        border-bottom: 1px solid var(--border);
      }
      .hunk:last-child {
        border-bottom: none;
      }
      .hunk-head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 14px;
        background: rgba(255, 255, 255, 0.02);
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
        color: var(--muted);
        flex-wrap: wrap;
      }
      .hunk-head label {
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        user-select: none;
      }
      .hunk.focused {
        outline: 2px solid var(--blue);
        outline-offset: -2px;
      }
      .hunk-tools {
        margin-left: auto;
        display: flex;
        gap: 6px;
      }
      .inline-editor {
        width: 100%;
        min-height: 110px;
        background: #0d1117;
        color: var(--text);
        border: 0;
        border-top: 1px solid var(--border);
        padding: 10px 14px;
        font: 12.5px/1.45 ui-monospace, Consolas, monospace;
        resize: vertical;
      }
      .sbs-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12.5px;
      }
      .sbs-cell {
        padding: 0 10px;
        white-space: pre-wrap;
        word-break: break-all;
        border-right: 1px solid var(--border);
      }
      .sbs-cell:nth-child(2n) {
        border-right: none;
      }
      .sbs-cell.add {
        background: var(--green-bg);
      }
      .sbs-cell.del {
        background: var(--red-bg);
      }
      .sbs-cell.ctx {
        color: var(--muted);
      }
      mark.wd-add {
        background: rgba(63, 185, 80, 0.35);
        color: inherit;
        border-radius: 2px;
      }
      mark.wd-del {
        background: rgba(248, 81, 73, 0.35);
        color: inherit;
        border-radius: 2px;
      }
      .hunk-body {
        padding: 4px 0;
      }
      .dl {
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12.5px;
        white-space: pre-wrap;
        word-break: break-all;
        padding: 0 14px 0 8px;
      }
      .dl .sign {
        display: inline-block;
        width: 18px;
        text-align: center;
        color: var(--muted);
      }
      .dl.add {
        background: var(--green-bg);
      }
      .dl.add .sign {
        color: var(--green);
      }
      .dl.del {
        background: var(--red-bg);
      }
      .dl.del .sign {
        color: var(--red);
      }
      .dl.ctx {
        color: var(--muted);
      }
      .hunk.error {
        background: rgba(248, 81, 73, 0.05);
      }
      .hunk-msg {
        padding: 2px 14px 8px 34px;
        color: var(--red);
        font-size: 12.5px;
      }
      .result-line {
        padding: 6px 14px;
        font-family: ui-monospace, Consolas, monospace;
      }
      .result-line.ok {
        color: var(--green);
      }
      .result-line.err {
        color: var(--red);
        white-space: pre-wrap;
      }
      .center-note {
        text-align: center;
        color: var(--muted);
        padding: 60px 20px;
      }
      .done-panel {
        text-align: center;
        padding: 40px 20px;
      }
      .done-panel h2 {
        margin: 0 0 16px;
      }
    </style>
  </head>
  <body>
    <header>
      <div class="brand">
        <span class="zap">⚡</span> rpatch
        <span style="color: var(--muted); font-weight: 400">· review patch</span>
      </div>
      <div id="stats"></div>
      <div class="actions">
        <button id="toggleView" title="Toggle Unified / Side-by-Side (v)">Side-by-Side</button>
        <button id="acceptAll">Accept All</button>
        <button id="rejectAll">Reject All</button>
        <button id="apply" class="primary" disabled>Apply</button>
        <button id="cancel" class="danger">Cancel</button>
      </div>
    </header>
    <main id="app"><div class="center-note">Loading patch…</div></main>
    <script>
      (function () {
        "use strict";
        var app = document.getElementById("app");
        var applyBtn = document.getElementById("apply");
        var viewMode = "unified";
        var cachedData = null;
        var edits = {};
        var focusedIdx = -1;

        function esc(s) {
          return String(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
        }

        function wordDiffHtml(oldStr, newStr) {
          var a = oldStr.split(/(\s+)/);
          var b = newStr.split(/(\s+)/);
          var p = 0;
          while (p < a.length && p < b.length && a[p] === b[p]) p++;
          var sA = a.length - 1;
          var sB = b.length - 1;
          while (sA >= p && sB >= p && a[sA] === b[sB]) {
            sA--;
            sB--;
          }
          var delHtml =
            esc(a.slice(0, p).join("")) +
            (sA >= p ? '<mark class="wd-del">' + esc(a.slice(p, sA + 1).join("")) + "</mark>" : "") +
            esc(a.slice(sA + 1).join(""));
          var addHtml =
            esc(b.slice(0, p).join("")) +
            (sB >= p ? '<mark class="wd-add">' + esc(b.slice(p, sB + 1).join("")) + "</mark>" : "") +
            esc(b.slice(sB + 1).join(""));
          return { delHtml: delHtml, addHtml: addHtml };
        }

        function renderHunkLines(lines) {
          if (viewMode === "sbs") {
            var rows = '<div class="sbs-grid">';
            var i = 0;
            while (i < lines.length) {
              if (lines[i].t === "del" && lines[i + 1] && lines[i + 1].t === "add") {
                var pair = wordDiffHtml(lines[i].s, lines[i + 1].s);
                rows +=
                  '<div class="sbs-cell del">' +
                  (pair.delHtml || " ") +
                  '</div><div class="sbs-cell add">' +
                  (pair.addHtml || " ") +
                  "</div>";
                i += 2;
              } else if (lines[i].t === "del") {
                rows += '<div class="sbs-cell del">' + esc(lines[i].s || " ") + '</div><div class="sbs-cell"> </div>';
                i++;
              } else if (lines[i].t === "add") {
                rows += '<div class="sbs-cell"> </div><div class="sbs-cell add">' + esc(lines[i].s || " ") + "</div>";
                i++;
              } else {
                var c = esc(lines[i].s || " ");
                rows += '<div class="sbs-cell ctx">' + c + '</div><div class="sbs-cell ctx">' + c + "</div>";
                i++;
              }
            }
            return rows + "</div>";
          }
          var html = "";
          for (var j = 0; j < lines.length; j++) {
            var l = lines[j];
            if (l.t === "del" && lines[j + 1] && lines[j + 1].t === "add") {
              var wp = wordDiffHtml(l.s, lines[j + 1].s);
              html += '<div class="dl del"><span class="sign">-</span>' + (wp.delHtml || " ") + "</div>";
              html += '<div class="dl add"><span class="sign">+</span>' + (wp.addHtml || " ") + "</div>";
              j++;
              continue;
            }
            var sign = l.t === "add" ? "+" : l.t === "del" ? "-" : " ";
            html += '<div class="dl ' + l.t + '"><span class="sign">' + sign + "</span>" + esc(l.s || " ") + "</div>";
          }
          return html;
        }

        function refreshApplyBtn() {
          var any = false;
          document.querySelectorAll('input[type="checkbox"][data-id]').forEach(function (cb) {
            if (cb.checked && !cb.disabled) any = true;
          });
          applyBtn.disabled = !any;
          applyBtn.textContent = "Apply";
        }

        function openInEditor(path, line) {
          fetch("/api/open", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path: path, line: line }),
          }).catch(function () {});
        }

        function renderFiles(data) {
          cachedData = data;
          var frag = document.createDocumentFragment();
          var totalHunks = 0;
          var totalAdd = 0;
          var totalDel = 0;

          data.files.forEach(function (f) {
            var card = document.createElement("div");
            card.className = "card" + (f.status === "error" ? " has-error" : "");

            var head = document.createElement("div");
            head.className = "file-head";
            var actionBadge =
              f.action === "create"
                ? '<span class="badge action">+ new file</span>'
                : f.action === "delete"
                  ? '<span class="badge action">delete</span>'
                  : f.action === "rename"
                    ? '<span class="badge action">rename</span>'
                    : "";
            head.innerHTML =
              '<span class="file-path">' +
              esc(f.path) +
              "</span>" +
              actionBadge +
              '<span class="badge add">+' +
              f.adds +
              "</span>" +
              '<span class="badge del">-' +
              f.dels +
              "</span>" +
              (f.error ? '<span class="badge error">' + esc(f.error) + "</span>" : "");

            if (f.action !== "create") {
              var fileActions = document.createElement("div");
              fileActions.className = "file-actions";
              var openBtn = document.createElement("button");
              openBtn.className = "sm";
              openBtn.textContent = "Open in Editor";
              openBtn.addEventListener("click", function () {
                var firstLine = f.hunks[0] && f.hunks[0].line ? f.hunks[0].line : 1;
                openInEditor(f.path, firstLine);
              });
              fileActions.appendChild(openBtn);
              head.appendChild(fileActions);
            }

            card.appendChild(head);

            f.hunks.forEach(function (h) {
              totalHunks++;
              totalAdd += h.lines.filter(function (l) {
                return l.t === "add";
              }).length;
              totalDel += h.lines.filter(function (l) {
                return l.t === "del";
              }).length;

              var bad = h.status !== "ok";
              var wrap = document.createElement("div");
              wrap.className = "hunk" + (bad ? " error" : "");

              var hh = document.createElement("div");
              hh.className = "hunk-head";
              var labelHtml =
                '<label><input type="checkbox" data-id="' +
                esc(h.id) +
                '"' +
                (bad ? " disabled" : " checked") +
                " />" +
                "<span>" +
                esc(h.header) +
                "</span></label>";
              var chips = "";
              if (bad) chips += '<span class="badge error">match failed</span>';
              else if (h.matchType && h.matchType !== "exact") {
                chips += '<span class="badge fuzzy">fuzzy: ' + esc(h.matchType) + "</span>";
              }
              hh.innerHTML = labelHtml + chips;
              var cb = hh.querySelector('input[type="checkbox"]');
              if (cb) cb.addEventListener("change", refreshApplyBtn);
              if (!bad && Array.isArray(h.replaceLines)) {
                var tools = document.createElement("div");
                tools.className = "hunk-tools";
                var editBtn = document.createElement("button");
                editBtn.className = "sm";
                editBtn.textContent = edits[h.id] !== undefined ? "Edited ✓" : "Edit";
                editBtn.addEventListener("click", function () {
                  var existing = wrap.querySelector("textarea.inline-editor");
                  if (existing) {
                    existing.remove();
                    return;
                  }
                  var ta = document.createElement("textarea");
                  ta.className = "inline-editor";
                  ta.value = edits[h.id] !== undefined ? edits[h.id] : h.replaceLines.join("\n");
                  ta.addEventListener("input", function () {
                    edits[h.id] = ta.value;
                    editBtn.textContent = "Edited ✓";
                  });
                  wrap.appendChild(ta);
                  ta.focus();
                });
                tools.appendChild(editBtn);
                hh.appendChild(tools);
              }
              wrap.appendChild(hh);

              var body = document.createElement("div");
              body.className = "hunk-body";
              body.innerHTML = renderHunkLines(h.lines);
              wrap.appendChild(body);

              if (h.error) {
                var msg = document.createElement("div");
                msg.className = "hunk-msg";
                msg.textContent = "⚠ " + h.error;
                wrap.appendChild(msg);
              }

              card.appendChild(wrap);
            });

            frag.appendChild(card);
          });

          document.getElementById("stats").textContent =
            data.files.length +
            " file(s) · " +
            totalHunks +
            " block(s) · +" +
            totalAdd +
            " / -" +
            totalDel;

          app.innerHTML = "";
          app.appendChild(frag);
          refreshApplyBtn();
        }

        function closeTab() {
          window.close();
          document.body.innerHTML =
            '<div style="display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;color:#8b949e;font-family:system-ui;"><div><h2>Done</h2><p>Review server stopped. You may close this tab and return to your terminal.</p></div></div>';
        }

        function renderDone(title, files) {
          var html =
            '<div class="done-panel"><h2>' +
            esc(title) +
            '</h2><div class="card" style="text-align:left">';
          (files || []).forEach(function (r) {
            if (r.status === "skipped") {
              html +=
                '<div class="result-line" style="color: var(--muted)">○ ' +
                esc(r.path) +
                " — skipped</div>";
            } else if (r.status === "error") {
              html +=
                '<div class="result-line err">✗ ' +
                esc(r.path) +
                " — " +
                esc(r.error || "failed") +
                "</div>";
              (r.ops || []).forEach(function (op) {
                if (!op.ok) {
                  html +=
                    '<div class="result-line err">    [' +
                    esc(op.id) +
                    "] " +
                    esc(op.error || "") +
                    "</div>";
                }
              });
            } else {
              var label =
                r.action === "create"
                  ? "created"
                  : r.action === "delete"
                    ? "deleted"
                    : (r.ops ? r.ops.length : 0) + " block(s) applied";
              html += '<div class="result-line ok">✓ ' + esc(r.path) + " — " + label + "</div>";
            }
          });
          html +=
            '</div><p style="color: var(--muted)">Check your terminal for complete logs. Click below to close the server.</p><button class="primary" id="closeBtn">Close &amp; Stop Server</button></div>';
          app.innerHTML = html;
          applyBtn.disabled = true;
          document.getElementById("closeBtn").addEventListener("click", function () {
            fetch("/api/close", { method: "POST" })
              .then(function () {
                closeTab();
              })
              .catch(function () {});
          });
        }

        applyBtn.addEventListener("click", function () {
          var approved = [];
          document.querySelectorAll('input[type="checkbox"][data-id]').forEach(function (cb) {
            if (cb.checked && !cb.disabled) {
              approved.push(cb.getAttribute("data-id"));
            }
          });
          applyBtn.disabled = true;
          applyBtn.textContent = "Applying…";
          fetch("/api/apply", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ approved: approved, edits: edits }),
          })
            .then(function (r) {
              return r.json();
            })
            .then(function (res) {
              renderDone(res.ok ? "Patch applied" : "Some patches failed", res.results);
            })
            .catch(function (err) {
              renderDone("Failed to contact server: " + err, []);
            });
        });

        document.getElementById("toggleView").addEventListener("click", function () {
          viewMode = viewMode === "unified" ? "sbs" : "unified";
          document.getElementById("toggleView").textContent =
            viewMode === "unified" ? "Side-by-Side" : "Unified";
          if (cachedData) renderFiles(cachedData);
        });

        document.getElementById("acceptAll").addEventListener("click", function () {
          document.querySelectorAll('input[type="checkbox"][data-id]').forEach(function (cb) {
            if (!cb.disabled) cb.checked = true;
          });
          refreshApplyBtn();
        });

        document.getElementById("rejectAll").addEventListener("click", function () {
          document.querySelectorAll('input[type="checkbox"][data-id]').forEach(function (cb) {
            cb.checked = false;
          });
          refreshApplyBtn();
        });

        document.getElementById("cancel").addEventListener("click", function () {
          fetch("/api/close", { method: "POST" })
            .then(function () {
              closeTab();
            })
            .catch(function () {});
        });

        document.addEventListener("keydown", function (e) {
          if (e.target && (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT")) return;
          var hunks = Array.prototype.slice.call(document.querySelectorAll(".hunk"));
          if (e.key === "j" && hunks.length > 0) {
            focusedIdx = Math.min(hunks.length - 1, focusedIdx + 1);
            hunks.forEach(function (el, idx) {
              el.classList.toggle("focused", idx === focusedIdx);
            });
            hunks[focusedIdx].scrollIntoView({ block: "center", behavior: "smooth" });
          } else if (e.key === "k" && hunks.length > 0) {
            focusedIdx = Math.max(0, focusedIdx - 1);
            hunks.forEach(function (el, idx) {
              el.classList.toggle("focused", idx === focusedIdx);
            });
            hunks[focusedIdx].scrollIntoView({ block: "center", behavior: "smooth" });
          } else if (e.key === " " && focusedIdx >= 0 && hunks[focusedIdx]) {
            e.preventDefault();
            var cb = hunks[focusedIdx].querySelector('input[type="checkbox"]');
            if (cb && !cb.disabled) {
              cb.checked = !cb.checked;
              refreshApplyBtn();
            }
          } else if (e.key === "v") {
            document.getElementById("toggleView").click();
          } else if (e.key === "Enter" && !applyBtn.disabled) {
            applyBtn.click();
          } else if (e.key === "Escape") {
            document.getElementById("cancel").click();
          }
        });

        fetch("/api/patch")
          .then(function (r) {
            return r.json();
          })
          .then(renderFiles)
          .catch(function (err) {
            app.innerHTML =
              '<div class="center-note">Failed to load patch: ' + esc(String(err)) + "</div>";
          });
      })();
    </script>
  </body>
</html>
`;
