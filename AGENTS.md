# AGENTS.md

This repository uses GAF (Git-native Agent Federation).

- State is only in `refs/dsh/**`; use GAF tools, not raw Git plumbing.
- Autonomy inside, contracts outside. Any public/internal contract change opens a new generation.
- Evidence before trust: a work ref plus reproducible G6 evidence.
- A node works only inside its worktree and sparse scope.
- Conflicts become CCRs; never silently widen scope.
