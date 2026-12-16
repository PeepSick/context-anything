# Contributing to Context Anything

Thank you for helping people keep their context when they switch AI agents.

## Development setup

Requirements: Node.js 20+ and Git. The standalone product has no runtime npm dependencies, so there is nothing to install.

```bash
# Fork the repository first, then clone your fork
git clone https://github.com/<your-username>/context-anything.git
cd context-anything        # repository root
cd usb-context-bridge      # standalone product source directory (retained legacy folder name)

npm test              # node --test test/*.test.mjs
node cli.mjs doctor   # environment check
node server.mjs       # local dashboard and HTTP bridge
node cli.mjs token    # in a second terminal: browser pairing code
# Installed CLI names: context-anything (primary), ctxa (short alias), usb-ctx (legacy alias)
```

Other product scripts: `npm run mcp` (MCP server over stdio) and `npm run bench` (benchmarks).

The repository root also contains the Vite + React landing page and its build dependencies. They are separate from the zero-dependency standalone product. To work on the landing page:

```bash
cd ..                   # repository root
npm install
npm run dev             # local dev server
npm run lint            # TypeScript check
npm run build           # production build in dist/
```

## Ground rules

- Keep zero runtime npm dependencies.
- Keep storage local-first; do not add cloud or database requirements.
- Secret protection stays fail-closed. Never weaken it to make a test pass.
- Add a test for every behavior change.
- Never commit real context files, tokens or other secrets, including in test fixtures.
- Read [SECURITY.md](usb-context-bridge/SECURITY.md) and [THREAT_MODEL.md](usb-context-bridge/THREAT_MODEL.md) before changing the HTTP server, import/export or file handling.

## Release gate (real cross-client handoff)

Run this locally before a release from `usb-context-bridge/`:

```bash
node scripts/release-gate.mjs
```

It needs a signed-in Claude Code CLI and a signed-in Codex CLI on the machine (local subscriptions, no API keys). The script creates a fresh temporary project and Git repository, has Claude Code resume and checkpoint through the real MCP server, then has Codex CLI resume the same record and checkpoint, and verifies the canonical record. Exit code `0` means PASS (27 checks). Set `CLAUDE_BIN` or `CODEX_BIN` to override the executable paths. This gate is not run in CI because CI has no signed-in AI clients.

## Token estimator benchmark (dev tool)

To reproduce the `approxTokens` error rate against provider-reported token counts, run from `usb-context-bridge/` with a local Claude Code subscription (about 1–2 minutes):

```bash
node scripts/benchmark-approx-tokens.mjs
node scripts/benchmark-approx-tokens.mjs --out results.json
```

The benchmark is a development and test tool only; it is not part of the npm package. Set `CLAUDE_BIN` to override the Claude Code executable path.

## Pull requests

1. Open an issue or a discussion before large changes.
2. Use [Conventional Commits](https://www.conventionalcommits.org/), for example `fix(cli): reject empty project id`.
3. Keep the change small, fill in the PR template and say which OS you tested on.

## Community

- Questions and ideas: [GitHub Discussions](https://github.com/PeepSick/context-anything/discussions)
- Chat: Discord (TODO: invite link)
- Good first tasks: issues labeled `good first issue`
- Security issues: **never open a public issue.** Use [private vulnerability reporting](https://github.com/PeepSick/context-anything/security/advisories/new). See [SECURITY.md](usb-context-bridge/SECURITY.md).
- By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).
