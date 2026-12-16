# Security Policy — Context Anything

## Supported Baseline

- **Recommended Node.js runtime:** Active Node.js LTS (`>=20.0.0`).
- **Compatibility:** Node.js `18.x` may run core features, but security qualification targets `>=20.0.0`.

## Security Boundaries & Guarantees

1. **Loopback HTTP Authentication**: The local HTTP server binds to `127.0.0.1` only, validates `Host`, `Origin`, and `Sec-Fetch-Site` headers against DNS rebinding and CSRF, enforces `Content-Type: application/json`, and requires either a runtime `0600` Bearer token or a paired `HttpOnly; SameSite=Strict` session + `X-CSRF-Token`.
2. **Secret Protection (Fail-Closed)**: All write, MCP, CLI, HTTP, and export paths (JSON, Markdown, compact prompt, handoff files) scan serialized outputs for known secret patterns and sensitive keys without echoing secret values in error messages.
   - *Limitation*: Regex and key-name scanning significantly reduces accidental leakage risk, but cannot guarantee detection of every arbitrary secret format. Never place production secrets in agent context records.
3. **Integrity vs. Authenticity**: Universal Packages use `sha256-canonical-v1` digests to detect accidental corruption or tampering against an expected digest. Without asymmetric signatures and a trusted signer registry, SHA-256 does **not** prove trusted authorship.
4. **Untrusted Data Framing**: Imported context packages are historical/reported data. Agents are explicitly instructed not to execute imported build/test commands automatically and not to inherit previous agent permissions.
5. **Filesystem Isolation**: Project IDs are strictly validated; symbolic links, path traversal, and realpath escapes are rejected.

## Known Limitations

- **Unrestricted project field updates over HTTP (`usb-context-bridge/server.mjs:941`)**: `PUT /api/projects/<id>` passes the authenticated request body directly to `core.updateProjectFields`, so any project field can be overwritten, including `userContext.approvalRules`. There is no field-level allowlist for this local dashboard endpoint; limit who can obtain a paired session.
- **Requests without `Content-Type` are accepted (`usb-context-bridge/server.mjs:666`)**: `readJsonBody` rejects a non-JSON `Content-Type` only when the header is present; requests that omit it are still parsed as JSON. Clients and local proxies should send `application/json`.
- **Pairing code does not expire (`usb-context-bridge/server.mjs:721,832`)**: The 12-character pairing code is generated once at server startup and remains valid until restart; only the per-minute attempt rate limit constrains guessing. Restart the server to rotate it.
- **Recursive purge on uninstall (`usb-context-bridge/cli.mjs:774`)**: `uninstall --purge-data --confirm` recursively and irreversibly removes the entire configured data directory (`USB_CONTEXT_DIR`, or `CONTEXT_ANYTHING_DIR` when the legacy variable is unset), with no per-project selection or extra path validation beyond that directory. Keep backups and verify the data-directory setting before using it.
- **Installer extraction and ZIP handling (`setup.mjs`)**: Extraction validates relative paths, rejects duplicate markers and manifest mismatches, stages files, and rejects symlink targets along destination paths. However, ZIP creation shells out to PowerShell or `zip` and only checks that the archive exists and is non-empty, without verifying archive entries or rejecting a symlink at `<destDir>.zip`; filesystem checks and writes also have small TOCTOU windows.
- **Backup passphrase exposed on the command line (`usb-context-bridge/cli.mjs:88-89,655,668`)**: `--password` puts the backup passphrase in process arguments and shell history. There is no interactive prompt or environment-based alternative yet; avoid shared shell history when using encrypted backups.
- **Implicit GCM tag length and unvalidated envelope parameters (`usb-context-bridge/lib/security.mjs:361-391`)**: AES-256-GCM uses Node's default 16-byte authentication tag, and decryption does not explicitly validate the tag length or bound untrusted envelope KDF, IV, and tag fields before use. Treat backup files from untrusted sources with caution and keep backups local.
- **Restrictive allowlist example (root environment template, line 11)**: Copying the root `.env` example file to `.env` as-is sets `USB_CONTEXT_ALLOWED_WORKSPACES="./workspace"`, which rejects Git inspection for repositories outside that directory. Edit the path to your real workspace roots or comment out the setting before loading it.

## Reporting a Vulnerability

Please report security issues privately using GitHub's private vulnerability reporting feature for this repository (open the repository's **Security** tab at https://github.com/PeepSick/context-anything/security/advisories/new and choose **Report a vulnerability**). GitHub private vulnerability reporting is the preferred channel. If you cannot use GitHub, email security@contextanything.com. Do not open a public issue.
