# Context Anything

**Switch Anything. Continue Everything.**

Universal, local-first context portability and session continuity for AI agents.

[Website](https://contextanything.com) | [Usage Guide](./USAGE.md) | [Platform Matrix](./PLATFORMS.md) | [Threat Model](./THREAT_MODEL.md) | [Recovery Guide](./RECOVERY.md) | [Türkçe](./README.tr.md)

**Context Anything** (`context-anything`, short alias `ctxa`, backward-compatible alias `usb-ctx`) is the standalone, zero-dependency, local-first context portability and session continuity tool for AI coding agents, CLI tools, IDEs, and web chat sessions. Formerly USB Context Bridge, it keeps your structured task state, architectural decisions, and integrity-verified Git checkpoints on your machine when an agent hits a quota limit, crashes, fills its context window, or you switch providers.

## Architecture Principles

- **Zero runtime npm dependencies**: pure Node.js ESM (requires Node.js `>=20.0.0`; LTS recommended). The product package has no runtime or dev dependencies; landing-page build tooling lives only in the repository root.
- **No external infrastructure**: no PostgreSQL, Redis, Docker, cloud account, embedding model, or paid AI API required.
- **Standalone**: installs and runs independently without requiring USB Plus. Optional host integration is described in [`CONTRACT.md`](./CONTRACT.md).
- **Local-first storage**: per-project isolated JSON files in `~/.usb-context-bridge/projects/<projectId>.json` with `0600` permissions, interprocess file locking, revision checks, and atomic `fsync` writes. The legacy data-directory name is retained so existing installations keep working without data loss.

## Quick Start

```bash
# Install the CLI globally from npm
npm install -g @peepsick/context-anything
context-anything doctor

# Or run it once without installing
npx @peepsick/context-anything doctor

# Start using it
ctxa init --name "My App" --repo .
ctxa checkpoint my-app --agent claude-code --next "Implement auth middleware"
ctxa resume my-app --format prompt --max-chars 12000
```

Or run from source without installing:

With the npm package, one command is enough: the dashboard opens in your browser already paired (`context-anything token` is only needed to pair manually):

```bash
context-anything dashboard
```

From a source checkout:

```bash
# 1. Start the authenticated local dashboard + HTTP JSON-RPC bridge
node server.mjs
# In a second terminal, retrieve the browser pairing code:
node cli.mjs token

# 2. Or run the CLI directly from a repository checkout
cd usb-context-bridge
node cli.mjs doctor
node cli.mjs init --name "My App" --repo .
node cli.mjs checkpoint my-app --agent claude-code --next "Implement auth middleware"
node cli.mjs resume my-app --format prompt --max-chars 12000
```

Examples below use `context-anything`; the short alias is `ctxa`, and `usb-ctx` remains supported for existing scripts. From a repository checkout, run `node cli.mjs` in place of the command name. The single-file installer `node setup.mjs` extracts a verified standalone copy into `context-anything/`.

## Compatibility

- Existing `USB_CONTEXT_DIR`, `USB_CONTEXT_PORT`, and `USB_CONTEXT_ALLOWED_WORKSPACES` variables remain supported. `CONTEXT_ANYTHING_DIR`, `CONTEXT_ANYTHING_PORT`, and `CONTEXT_ANYTHING_ALLOWED_WORKSPACES` are accepted as aliases when the legacy variable is unset.
- Existing data files, package schemas, checkpoint chains, encrypted backups, MCP tool names (`usb_context_*`), managed rule markers, and platform configuration keys/paths keep their legacy identifiers.

## Key Capabilities (v0.3.0)

- **SHA-256 Verified Universal Packages**: Exports compute a canonical SHA-256 digest (`sha256-canonical-v1`); imports verify schema version, types, nesting depth, expiration, prototype-pollution keys, and digest integrity before touching persisted data. *(Note: SHA-256 detects corruption/tampering against an expected digest, not cryptographic signer identity.)*
- **Interprocess Locking & Optimistic Revisions**: Concurrent MCP servers, CLI commands, and dashboard edits coordinate via atomic `O_CREAT | O_EXCL` per-project locks with stale-PID recovery and revision checks.
- **Import Conflict Safety & Backups**: Imports reject duplicate project IDs by default and support `--dry-run`, `--strategy new-project|merge|replace --confirm`, plus `context-anything backup` (with optional AES-256-GCM + scrypt encryption) and `context-anything restore`.
- **Unified Fail-Closed Secret Protection**: Scans inputs, persisted records, Git metadata, CLI outputs, MCP tool responses, Markdown/prompt exports, and browser exports without echoing secret values.
- **Hardened Local HTTP & Browser Mode**: Loopback-only binding, `Host` & `Origin` validation, pairing-code + `HttpOnly; SameSite=Strict` + CSRF authentication, strict CSP nonces, and explicit unverified labeling for browser-only mode.
- **Accurate Git Preflight**: Detects branch changes, commit changes, detached HEAD, missing repositories, and same-commit staged/unstaged/untracked working-tree edits via bounded fingerprinting.
- **Automatic Checkpoints, Watch Mode & Recovery**: Event-driven checkpoints on task/decision updates and graceful shutdown, optional `context-anything watch <projectId>`, and non-destructive `context-anything recover <projectId>`.
- **Deterministic Context Compaction**: Applies a fixed priority order to objectives, security constraints, active tasks, critical/pinned non-superseded decisions, blockers, and verified working state within `--max-chars` (a character budget, not tokens).
- **Project-Scoped MCP Isolation**: MCP stdio prefers `--project <id>` isolation (`node server.mjs --mcp --project <id> [--read-only]`) and refuses implicit global access unless `--allow-global` is explicitly selected.
- **Advisory Rules (No Auto Hooks)**: Managed instruction blocks (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md`) are advisory only; native automatic session capture and client lifecycle hooks are not implemented or verified.

### Free scope

Context Anything Free is **structured project memory** for AI coding agents: tasks, decisions, rules, checkpoints, and Git state you record explicitly. Raw conversation and file ingestion are deferred and not included in this release.

### Character budget, not a token guarantee

Context budgets and storage limits are enforced in characters or bytes; `--max-chars` is enforced against the character count of the generated output. `approxTokens` is a display estimate only and is never used to enforce the budget. The target model's actual context limit is the user's responsibility: this estimate does not guarantee that the context fits any model's token window or limit, and no multiplier is used to convert it into one. In our measured samples, real provider-reported token counts were 1.4–2.1× the estimate (overall mean absolute error 41%, worst case 52%); that range is not a guaranteed upper bound and can be higher for other models or content types. Leave margin for the target model and content type.

## Real-Time Context Transfer Metrics

Every CLI transfer, MCP response, HTTP export/checkpoint response and dashboard transfer reports: Original Context Tokens, Optimized Context Tokens, Estimated Size Reduction in tokens (the text size difference against the stored project record, **not** measured token savings; `measuredTokensSaved` is `null` because real model usage is not observed), Reduction Percentage, Original Context Size (KB), Optimized Context Size (KB), Processing Time (ms), Tokenizer / Target Model and Measurement Type.

Counts are currently **Estimated**: both original and optimized context use the same local `approxTokens` estimator (`ceil(characters / 4)` after normalizing CRLF/CR line endings), because no model tokenizer is bundled in the zero-dependency package. Estimated values are character-based approximations and can differ from a real model tokenizer. Against provider-reported token counts from Claude Code in our benchmark (12 samples with Claude Haiku 5.5; a 4-sample Claude Sonnet 5.5 cross-check showed the same direction), `approxTokens` systematically underestimated real tokens: on average by 36% for pretty JSON, 35% for English prose, 43% for JavaScript code and 51% for Turkish (overall mean absolute error 41%, worst case 52%; real tokens were 1.4–2.1× the estimate in the measured samples). Reduction is shown as a positive percentage (`(88.8% reduction)` in the CLI line, `88.8%` in the dashboard); when the optimized context is larger, the increase is shown separately as `36.4% increase` instead of being hidden. In JSON output, `reductionPercentage` stays positive for a reduction and negative for an increase. Measurement is local and offline with no external network call or paid API; metrics are not presented as API-cost savings. Reduction percentages describe these estimated counts, not measured provider token usage or cost savings. If compaction leaves out detail, the full project record is available through the `usb_context_get` MCP tool (or `context-anything export <id> --format json --full` in the CLI).

## License

MIT. See [LICENSE](./LICENSE).
