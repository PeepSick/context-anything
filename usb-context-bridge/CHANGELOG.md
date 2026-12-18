# Changelog

## [0.3.2]

### Fixed
- A Git repository with no commits yet no longer reports `WORKSPACE_MISMATCH`. It reports `READY_WITH_LIMITATIONS` with a `NO_COMMITS` note.
- The package README shown on npm is current.

## [0.3.1]

### Fixed
- Repeated options such as `--done a --done b` are all applied; before, only the last one was kept.
- Unknown options, missing values, non-numeric numbers, repeated single-value options and a `task` call with nothing to change now fail with an error instead of reporting success. **Scripts that relied on options being silently ignored will now fail.**
- A folder without Git reports `NO_GIT` with a plain verification warning instead of `WORKSPACE_MISMATCH` and a raw `git` error. A project that had a Git baseline and lost it still reports `WORKSPACE_MISMATCH`.
- A merge import keeps open questions and existing item IDs.
- `checkpoint --done` removes the matching pending item, as `task --done` does.

### Added
- Pending items have stable IDs (`P-xxxxxxxx`) shown by `status`, `task` and resume output; close them with `task --done-id <id>`. An ID is assigned when the item is created and stays the same when the line is edited or moved in the dashboard. If lines are added or removed at the same spot in the same save, the edited line cannot be told apart and gets a new ID. 0.3.0 records need no migration.
- Open questions: `task --question "..."`, then `--close-question <id> --answer "..."`. Also available through `usb_context_update_task`.

### Changed
- The size estimate is labelled "Estimated size reduction" and is no longer presented as tokens saved. The dashboard shows "Measured Token Savings: Not measured" separately, and JSON metrics add `measuredTokensSaved: null` (existing fields are unchanged).

## [0.3.0] - Context Anything

- Preflight notes now warn about `REMOTE_BEHIND` (as of the last fetch) or `REMOTE_STATUS: UNKNOWN`, `DIRTY_WORKTREE` and `TEST_STATUS: REVERIFICATION_REQUIRED` without changing the status.
- Added `context-anything dashboard` to start the local web dashboard without locating `server.mjs`; it opens the browser already paired through a single-use, 60-second link (`--no-open` to disable).
- Added an adaptive context strategy engine (FULL/COMPACT selection) with MCP-first targeted retrieval.
- Added a context manifest, format parity between outputs, and canonical store safeguards; omitted decision IDs and protected checkpoints are now listed in resumes.
- Added sealed archives with restore, isolation of corrupt checkpoints, and recorded integrity migration; trimmed evidence and task history are archived.
- Protected original project data from unsafe output paths, retention loss and oversized writes; `--force` is required to overwrite an existing output file.
- Inline decisions are framed as untrusted data, secret-bearing contract records are blocked, and instruction overrides are rejected.
- Explicit `--max-chars` is now enforced for FULL markdown/JSON resume and export.
- Added local context transfer metrics to the CLI, MCP and dashboard (estimated token counts).
- Added context fidelity and regression test suites and local release gate tools.
- Fixed compact output so protected context (critical/pinned decisions, approval rules, required approvals, objective, acceptance criteria, blockers, failed verifications, protected checkpoints) is never silently truncated; protected context that does not fit now returns `BUDGET_INSUFFICIENT`. Compact output now includes acceptance criteria and required approvals.
- Renamed the standalone product from USB Context Bridge to Context Anything (`Switch Anything. Continue Everything.`).
- Updated npm package metadata to `@peepsick/context-anything` and added `context-anything` (primary), `ctxa` (short alias), and `usb-ctx` (backward-compatible) CLI binaries.
- Kept the existing `~/.usb-context-bridge` data directory, `USB_CONTEXT_*` environment variables, package schemas, checkpoint integrity, encrypted backup format, MCP tool names, managed rule markers, and platform config keys compatible. Added `CONTEXT_ANYTHING_*` environment aliases when legacy variables are unset.
- Changed the single-file installer default extraction directory to `context-anything/`; legacy checkouts can still be upgraded with `--dir usb-context-bridge --upgrade`.
- Added English-first README, Turkish README documentation, and updated docs, issue templates and repository links to `PeepSick/context-anything`.

## [0.3.0-rc] — Hardening & Release Qualification

### Security (P0)
- Fixed single-file `setup.mjs` marker detection, added SHA-256 manifest verification, temp staging directory, traversal/symlink/duplicate checks, and safe ZIP handling.
- Added strict Universal Package schema validation, prototype-pollution blocking, nesting/size bounds, expiration enforcement, and `sha256-canonical-v1` digest verification on all import/restore paths.
- Added interprocess atomic lock files (`locks/<projectId>.lock`) with stale-PID recovery, optimistic `revision` checks, `fsyncSync`, and abandoned `.tmp` cleanup.
- Enforced default conflict rejection on `init` and `import`, plus `--dry-run`, `--strategy reject|new-project|merge|replace --confirm`, `backup`, and `restore` (with optional AES-256-GCM + scrypt encryption).
- Unified fail-closed secret scanning across MCP Markdown/prompt resume, CLI status/history, HTTP responses, and browser exports without leaking matched values.
- Secured local HTTP API with `Host`/`Origin`/`Sec-Fetch-Site` validation, pairing-code + `HttpOnly; SameSite=Strict` + CSRF auth, CSP nonces, rate limiting, and request timeouts.
- Hardened `index.html` dashboard: removed inline handlers and dynamic `innerHTML`, added Web Crypto SHA-256 verification, explicit offline mode selection, and English default + Turkish toggle.
- Added `--project <id>` and `--read-only` isolation to MCP server, verified protocol versions (`2024-11-05`, `2025-03-26`), and added `usb_context_update_task`, `usb_context_validate`, `usb_context_update_project`, `usb_context_search`.

### Continuity & Reliability (P1)
- Added automatic checkpoints on task updates, decisions, and graceful shutdowns, plus optional `context-anything watch <projectId>` and non-destructive `context-anything recover <projectId>`.
- Enhanced Git preflight to compare repo identity, detached HEAD, staged/unstaged/untracked changes, and bounded working-tree fingerprints on the same commit.
- Added priority-based context compaction (`--max-chars`) preserving critical/pinned decisions and constraints.
- Separated Windsurf and Continue adapters; added platform detection, config backup, verification, rollback, and managed agent rule blocks.
- Added English documentation, threat model, recovery guide, platform matrix, and `node:test` test suite.
