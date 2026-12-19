---
name: rpatch-safe-rollback
description: >-
  Inspect rpatch .tar.gz backup archives, restore previous file states with undo_patch,
  or safely invert a git commit diff. Use when reverting changes or recovering from a bad edit.
---

# rpatch Safe Rollback

## Procedure

1. **Restore from rpatch backup**:
   - Call `list_backups` with `cwd` to inspect available `.rpatch-backup-*.tar.gz` archives and their `.rpatch-manifest.json` (`modified`, `created`, `deleted`, `renamed`).
   - Call `undo_patch` with `cwd` (and `archivePath` if restoring an older snapshot).
2. **Invert a commit or patch without backup**:
   - Call `get_git_diff` with `cwd` and `commit` (or `staged: true`).
   - Call `apply_patch` with `reverse: true`, `backup: true`, `atomic: true`, and `verify: "auto"`.

## Native Durable Rollback (`rpatch-native`)

- Call `rpatch_receipts` to list recent `rpatch_tx` transactions stored in `%LOCALAPPDATA%\rpatch-native\receipts.redb`.
- Call `rpatch_undo` with `txId: "latest"` (or a specific `txId`) to reverse the transaction cleanly with conflict detection (`force: true` to override).
