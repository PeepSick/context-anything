# Platform Compatibility Matrix

Support levels are strictly evidence-backed. MCP configuration generation alone does not qualify a client as verified end-to-end. No automatic lifecycle hooks are implemented or verified by Context Anything; managed rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are advisory instructions only.

| Platform | Adapter ID | Config Format | Protocol / Integration Status | Automatic Hooks | Real Client Test Status on Build Host |
|---|---|---|---|---|---|
| Claude Code | `claude-code` | JSON / CLI | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` (manual doc / advisory `CLAUDE.md` only) | `UNTESTED` (binary not installed on build host) |
| OpenAI Codex | `codex` | TOML / CLI | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` (advisory `AGENTS.md` only) | `UNTESTED` (binary not installed on build host) |
| Google Gemini CLI | `gemini-cli` | JSON | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` (advisory `GEMINI.md` only) | `UNTESTED` (binary not installed on build host) |
| Google Antigravity | `antigravity` | JSON | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` | `UNTESTED` (binary not installed on build host) |
| Cursor IDE | `cursor` | JSON | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` | `UNTESTED` (binary not installed on build host) |
| VS Code / Copilot | `vscode` | JSON (`servers`) | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` | `UNTESTED` (binary not installed on build host) |
| OpenCode CLI | `opencode` | JSON (`mcp`) | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` | `UNTESTED` (binary not installed on build host) |
| Windsurf IDE | `windsurf` | JSON (separate adapter) | `PROTOCOL_VERIFIED_ONLY` (project-scoped stdio MCP) | `NOT_IMPLEMENTED` | `UNTESTED` (binary not installed on build host) |
| Continue | `continue` | JSON (separate adapter) | `MANUAL_CONFIG` | `NOT_IMPLEMENTED` | `UNTESTED` |
| Aider & Non-MCP CLIs | `aider` | Markdown handoff | Level 1 — Context Reader (`context-anything handoff`) | `N/A` | `UNTESTED` (CLI file export verified) |
| Web Chats | `web-chat` | Compact prompt | Level 0 — Manual Portability | `N/A` | `VERIFIED` (prompt generation & secret scan tested) |

Existing platform MCP config keys/paths and managed-block markers keep the legacy `usb-context-bridge` identifiers for backward compatibility. `usb-ctx` CLI examples from older docs remain valid as an alias.

## Support Level Definitions
- **Level 0**: Manual prompt portability (Copy/paste compact prompt).
- **Level 1**: Context reader via exported Markdown handoff file.
- **Level 2**: Context reader & writer via MCP tools.
- **Level 3**: Verified structured handoff across two real clients.
- **Level 4**: Verified managed continuity with automated lifecycle hooks (not yet achieved).
