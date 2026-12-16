# Threat Model — Context Anything

## Assets Protected
- Local project context files (`~/.usb-context-bridge/projects/*.json`; legacy data-directory name retained for compatibility)
- Technical decisions, checkpoints, and backups
- Local developer credentials (prevented from entering context exports)
- Localhost HTTP dashboard & JSON-RPC endpoint

## Trust Boundaries
1. **Local Process vs. Project Scope**: CLI/MCP runs under the local OS user account. `--project <id>` and `--read-only` isolate an agent process to a single project or read-only mode, while `sourceAgent` strings remain self-reported labels rather than cryptographic identities.
2. **Localhost Browser / Other Local Processes vs. HTTP Server**: Defended via loopback binding, strict `Host` validation (DNS rebinding), `Origin`/`Sec-Fetch-Site` validation (CSRF), and pairing/Bearer authentication stored in `0600` runtime files (never in URLs, HTML, `localStorage`, or logs).
3. **Imported Packages vs. Local Workspace**: Untrusted packages undergo schema, depth, size, prototype-pollution, expiration, secret, and SHA-256 digest checks. Imported `repoPath` and `buildCommand`/`testCommand` are never auto-executed.
4. **Filesystem**: Symlink chain checks and realpath containment prevent reads/writes outside configured data directories. OS-owned symlink ancestors above trusted roots (such as `/var` and `/tmp` on macOS) are accepted, while symlinks at or below the configured data directory, home directory, or trusted temp roots are rejected.

## Residual Risks
- Any process running as the **same OS user** with filesystem read access to `~/.usb-context-bridge` (or the configured `USB_CONTEXT_DIR` / `CONTEXT_ANYTHING_DIR`) can read local JSON files and the `0600` runtime token file (OS user boundary).
- Pattern-based secret scanning reduces risk but cannot detect arbitrary high-entropy secrets or custom formats not covered by built-in or user-configured rules.
- Unrecorded in-memory agent conversation after an abrupt provider crash cannot be reconstructed if no checkpoint/task update was persisted prior to termination.
