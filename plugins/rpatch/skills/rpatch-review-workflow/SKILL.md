---
name: rpatch-review-workflow
description: >-
  Prepare patches for human-in-the-loop review via rpatch Terminal TUI, Browser
  Review UI v2, or OS clipboard workflows. Use when the user asks to review diffs
  interactively before applying or wants clipboard-based patching.
---

# rpatch Review Workflow

## Procedure

1. Validate the patch with `dry_run_patch` (`cwd`, `patch`) so all blocks match cleanly.
2. Write the patch to a file (e.g. `patch.md`) or inform the user of the exact command:
   - **Low-RAM Terminal TUI**: `rpatch patch.md` (or `rpatch --from-git`)
   - **Browser Review UI v2**: `rpatch patch.md --ui` (or `rpatch --from-commit=HEAD --ui`)
   - **Clipboard**: `rpatch -c` (apply from clipboard) or `rpatch --from-check=auto --copy`
