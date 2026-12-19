<div align="center">

<img src="docs/logo.png" alt="Context Anything logo" width="560" />

# Context Anything

### Switch Anything. Continue Everything.

**Your AI session ended. Your project didn't.**

Local-first project memory and session handoffs for AI coding agents. Record what matters, create a checkpoint, and continue in a fresh session or another supported tool—without starting the project explanation from scratch.

[![npm](https://img.shields.io/npm/v/@peepsick/context-anything?label=npm)](https://www.npmjs.com/package/@peepsick/context-anything) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE) [![Node 20+](https://img.shields.io/badge/Node.js-20%2B-339933)](https://nodejs.org/) [![Sponsor](https://img.shields.io/badge/Sponsor-PeepSick-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/PeepSick)

**Free & open source · Works offline · Zero runtime npm dependencies · No cloud account required**

[**Quick start**](#quick-start) · [30-second demo](#see-it-in-30-seconds) · [Workflows](#supported-workflows) · [Security](#local-first-by-default) · [Website](https://contextanything.com) · [Türkçe](./README.tr.md)

</div>

---

## What you can do

| Record | Continue | Stay in control |
| --- | --- | --- |
| Save objectives, decisions, blockers, next steps and bounded Git state. | Export a focused handoff prompt or use project-scoped MCP tools in a supported client. | Keep your records local, verify integrity and check workspace state before resuming. |

**Typical flow:** `init` → record work → `checkpoint` → `resume`. No hosted memory account, automatic chat extraction or hidden model-memory access.

## Your AI session ended. Your project didn't.

Claude Code runs out of quota. You open Codex. Or switch to Gemini, Cursor or a new chat. The new assistant doesn't know the last decision, the failing test or what you were about to change.

**Context Anything keeps a portable, structured record of your work on your machine.** Instead of reconstructing the project from memory, create a checkpoint and carry a verified continuation package into your next session.

- **Remember the work:** active task, next steps, blockers and architectural decisions.
- **Know what changed:** Git branch, commit and bounded working-tree changes for safer resume checks.
- **Switch your workflow:** use an MCP-capable agent, a CLI, an IDE or a copy-and-paste prompt.
- **Share less context:** generate a focused, size-bounded continuation prompt instead of repeatedly pasting everything.
- **Stay in control:** local files, scoped access, secret checks and explicit import conflict handling.

> **What this is not:** It does not extract hidden model memory or proprietary chat sessions, automatically bypass quotas, or guarantee that another model will reproduce an earlier model's reasoning. Continuity depends on the context you have recorded.

**Free scope:** Context Anything Free is structured project memory for AI coding agents: tasks, decisions, rules, checkpoints, and Git state you record explicitly. Raw conversation and file ingestion are deferred and not included in this release.

## See it in 30 seconds

```bash
# Install once (Node.js 20+):
npm install -g @peepsick/context-anything

# In your project folder:
context-anything init --id my-app --name "My App" --repo .

# Record progress before switching agents:
context-anything checkpoint my-app --agent claude-code --done "Login endpoint implemented" --next "Add refresh-token tests"

# Open a fresh agent or web chat with a compact handoff:
context-anything resume my-app --format prompt --max-chars 12000
```

**The result:** a continuation prompt with the recorded objective, work state, decisions and next steps. The underlying records stay local and recoverable. `--max-chars` is a character limit, **not** a measured token budget.

## Quick start

Requires **Node.js 20+** and **Git** for repository-aware checkpoints. No database, Docker or external API key is required.

### Option A — Install from npm

```bash
npm install -g @peepsick/context-anything
context-anything doctor

# Or run it once without installing
npx @peepsick/context-anything doctor
```

### Option B — Run from source

```bash
git clone https://github.com/PeepSick/context-anything.git
cd context-anything/usb-context-bridge
node cli.mjs doctor
node cli.mjs init --id my-app --name "My App" --repo /path/to/my-app
node cli.mjs status my-app
```

Replace `/path/to/my-app` with the actual location of your project.

### Option C — Single-file installer

From the repository root, run:

```bash
node setup.mjs
cd context-anything
node cli.mjs doctor
```

The installer creates a standalone `context-anything/` directory. For existing legacy installations, consult the [upgrade and recovery notes](./usb-context-bridge/RECOVERY.md) before choosing an upgrade path.

> **Package:** [`@peepsick/context-anything`](https://www.npmjs.com/package/@peepsick/context-anything) on npm (v0.3.2). The CLI provides `context-anything` / `ctxa` aliases alongside the backward-compatible `usb-ctx` command.

## How it works

```text
Agent A / IDE / CLI
       |
       v
Record task + decisions + Git checkpoint
       |
       v
Local Context Anything project store
       |
       +---- Full JSON / Markdown export
       +---- Focused continuation prompt
       +---- Project-scoped MCP tools
       |
       v
Resume preflight: integrity + workspace + Git state
       |
       v
Agent B / a fresh session / another machine
```

An exported context package has canonical SHA-256 integrity verification. **A checksum detects changes to the package; it is not a signature proving who authored its contents.** A receiving agent must independently verify its workspace and permissions before acting.

## Supported workflows

| Workflow | How | What to expect |
| --- | --- | --- |
| New session, same agent | `resume --format prompt` | Portable prompt based on stored context |
| Switch AI coding agents | Project-scoped stdio MCP or prompt export | Context access where the target supports the adapter |
| Switch to a web chat | Compact prompt | Manual copy/paste; no private session import |
| Resume after a crash | `recover` + `reconcile` | Latest valid recorded checkpoint, not unrecorded work |
| Change computers | Backup, restore and explicit repo relocation | Data moves; code checkout and local trust require separate verification |
| Compare repository changes | `reconcile` | Reports recorded versus current Git state |

**Compatibility is evidence-based.** MCP protocol tests do not prove a real Claude Code, Codex, Gemini CLI, Antigravity or Cursor end-to-end handoff. See the [platform compatibility matrix](./usb-context-bridge/PLATFORMS.md) for tested, manual and untested levels. Managed instruction files are advisory; native automatic session hooks are not claimed.

## Useful commands

All commands below run from `usb-context-bridge/` using `node cli.mjs` (or an installed CLI alias).

```bash
node cli.mjs doctor
node cli.mjs status my-app
node cli.mjs task my-app --objective "Finish authentication" --next "Add tests"
node cli.mjs decision my-app --summary "Use rotating refresh tokens" --selected "Rotating refresh tokens" --rationale "Limits replay window and supports revocation" --critical --pin
node cli.mjs checkpoint my-app --agent codex --next "Run integration tests"
node cli.mjs reconcile my-app
node cli.mjs recover my-app
node cli.mjs resume my-app --format markdown --out handoff.md
node cli.mjs setup claude-code --dry-run
node cli.mjs platforms
```

Check the [complete usage guide](./usb-context-bridge/USAGE.md) for safe platform setup, import strategies, backup, restore, watcher and project-scoped MCP commands.

### Local dashboard

With the npm package, one command is enough: the dashboard opens in your browser already paired (`context-anything token` is only needed to pair manually):

```bash
context-anything dashboard
```

From a source checkout:

```bash
# Terminal 1, inside usb-context-bridge/
node server.mjs

# Terminal 2: retrieve the local browser pairing code
node cli.mjs token
```

The HTTP interface is designed for loopback access with pairing/authentication safeguards. Do not expose its port to the public internet.

## Context compacting

Context Anything includes basic context compaction: deterministic, size-bounded continuation prompts that apply a fixed priority order to active tasks, key decisions, blockers, safety constraints and verified work state. `--max-chars` is a character limit, not a measured token budget.

**Character budget, not a model token guarantee:** Context budgets and storage limits are enforced in characters or bytes; `--max-chars` is enforced against the character count of the generated output. `approxTokens` is a display estimate only and is never used to enforce the budget. The target model's actual context limit is the user's responsibility: this estimate does not guarantee that the context fits any model's token window or limit, and no multiplier is used to convert it into one. In our measured samples, real provider-reported token counts were 1.4–2.1× the estimate (overall mean absolute error 41%, worst case 52%); that range is not a guaranteed upper bound and can be higher for other models or content types. Leave margin for the target model and content type.

### Real-Time Context Transfer Metrics

Every CLI transfer, MCP response and dashboard transfer reports the same local metrics: Original Context Tokens, Optimized Context Tokens, Estimated Tokens Saved (shown as Tokens Saved when Measurement Type is Exact), Reduction Percentage, Original Context Size (KB), Optimized Context Size (KB), Processing Time (ms), Tokenizer / Target Model and Measurement Type.

Counts are currently **Estimated**: both original and optimized context use the same built-in `approxTokens` estimator (`ceil(characters / 4)` after normalizing CRLF/CR line endings), because no model tokenizer is bundled. Estimated values are character-based approximations and can differ from a real model tokenizer. Against provider-reported token counts from Claude Code in our benchmark (12 samples with Claude Haiku 5.5; a 4-sample Claude Sonnet 5.5 cross-check showed the same direction), `approxTokens` systematically underestimated real tokens: on average by 36% for pretty JSON, 35% for English prose, 43% for JavaScript code and 51% for Turkish (overall mean absolute error 41%, worst case 52%; real tokens were 1.4–2.1× the estimate in the measured samples). Reduction is shown as a positive percentage (`(88.8% reduction)` in the CLI line, `88.8%` in the dashboard); when the optimized context is larger, the increase is shown separately as `36.4% increase` instead of being hidden. In JSON output, `reductionPercentage` stays positive for a reduction and negative for an increase. Metrics are measured locally without external network calls or paid APIs and are not presented as API-cost savings. Reduction percentages describe these estimated counts, not measured provider token usage or cost savings. If compaction leaves out detail, the full project record is available through the `usb_context_get` MCP tool (or `context-anything export <id> --format json --full` in the CLI).

## Local-first, by default

- **No mandatory cloud service:** the standalone context engine works offline.
- **No runtime npm dependencies:** the Node.js core uses built-in modules; the separate marketing website has its own build dependencies.
- **Recoverable project data:** checkpoints and decisions are maintained locally, with explicit backup/restore workflows.
- **Safer handoffs:** integrity checks, secret filtering, workspace validation and import conflict handling.
- **Scoped MCP access:** prefer one project per agent configuration; global access must be explicitly enabled.

Security safeguards reduce risk but cannot promise to detect every secret or defend against an untrusted operating system. Read the [security model](./usb-context-bridge/SECURITY.md) and [threat model](./usb-context-bridge/THREAT_MODEL.md).

## Context Anything + USB Plus

Context Anything is **standalone**. USB Plus is an optional integration path for agent coordination and trusted distribution — **not a prerequisite** to use the tool.

The [integration contract](./usb-context-bridge/CONTRACT.md) describes the intended boundary: Context Anything manages recorded context; [USB Plus](https://github.com/PeepSick/usbplus) manages agent coordination, identity and task ownership. The contract does not, by itself, establish that full end-to-end integration has shipped.

## Repository structure

| Path | Purpose |
| --- | --- |
| [`usb-context-bridge/`](./usb-context-bridge/) | Standalone CLI, stdio MCP server, local HTTP API, dashboard, tests and docs |
| [`setup.mjs`](./setup.mjs) | Single-file standalone installer |
| [`src/`](./src/) | Vite/React marketing site for [contextanything.com](https://contextanything.com) |
| [`docs/`](./docs/) | Supporting documentation and media when present |

The legacy `usb-context-bridge/` folder name is retained for compatibility; the **product name is Context Anything**. Runtime dependencies of the standalone product and build dependencies of the website are separate.

### Developing the website

```bash
# Installs landing-site build dependencies from the committed lockfile.
# The website is separate from the npm package.
npm ci
npm run dev
npm run build
npm run preview
npm run lint
```

### Testing the standalone product

```bash
cd usb-context-bridge
npm test
```

## Documentation

[Full usage guide](./usb-context-bridge/USAGE.md) · [Platform status](./usb-context-bridge/PLATFORMS.md) · [Recovery](./usb-context-bridge/RECOVERY.md) · [Security](./usb-context-bridge/SECURITY.md) · [Threat model](./usb-context-bridge/THREAT_MODEL.md) · [USB Plus contract](./usb-context-bridge/CONTRACT.md)

## Contribute

Found a bug, have an agent adapter to test, or want to improve the docs? Contributions are welcome.

[Open an issue](https://github.com/PeepSick/context-anything/issues/new/choose) · [Contributing](./CONTRIBUTING.md) · [Code of Conduct](./CODE_OF_CONDUCT.md) · [Discussions](https://github.com/PeepSick/context-anything/discussions)

Please report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/PeepSick/context-anything/security/advisories/new), not public issues.

For general questions: [info@contextanything.com](mailto:info@contextanything.com).

## License

MIT — see [LICENSE](./LICENSE).

## Trademark

The MIT license covers the code only. The **Context Anything** name, logo and [contextanything.com](https://contextanything.com) belong to **PeepSick (PEEPSICK LIMITED)**; forks must not use the name or logo for their own product. See [TRADEMARK.md](./TRADEMARK.md). Logo and brand files are listed there and are not covered by MIT. Trademark permission requests: [info@contextanything.com](mailto:info@contextanything.com).

<div align="center">

**Your context. Your machine. Your next agent.**

Built by [PeepSick Labs](https://peepsicklabs.com).

</div>
