---
name: rpatch-diagnostics-autofix
description: >-
  Fix TypeScript, Bun, Biome, bun test, Python (ruff/mypy/pyright), or C# (dotnet)
  errors in a closed 2-call loop using rpatch diagnostics_skeleton and apply_patch.
  Use when fixing lint, typecheck, build, or test failures.
---

# rpatch Diagnostics Autofix

## Procedure

1. **Generate skeleton (1 call)**: Call `diagnostics_skeleton` with `cwd`, `tool` (`auto|bun|tsc|biome|test|ruff|mypy|pyright|dotnet`) or `diagnosticsText`, and `maxBlocks: 20` if errors may be large.
2. **Edit only REPLACE**: Keep `--- path`, `// sha256: ...`, and every `<<<<<<< SEARCH` block 100% verbatim. Modify only the lines between `=======` and `>>>>>>> REPLACE`.
3. **Apply & verify (1 call)**: Call `apply_patch` with `cwd`, `atomic: true`, `verify: "<tool>"`, and `rollbackOnFail: true`.
4. **Iterate if needed**: If `verification.ok` is false, use `verification.recoverySkeleton` directly for the next patch (max 3 cycles before asking the user).
