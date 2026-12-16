# Usage Guide — Context Anything

> Use `context-anything` as the primary command. `ctxa` is the short alias; the legacy `usb-ctx` command remains supported. All examples also work with `node cli.mjs` from a repository checkout.

## 1. Starting a Project

```bash
context-anything init --name "Payments API" --repo /path/to/payments-api --stack "Node.js, TypeScript"
context-anything task payments-api --objective "Add idempotency keys to checkout" --next "Write unit tests"
```

## 2. Recording Decisions & Checkpoints

```bash
context-anything decision payments-api \
  --summary "Use SHA-256 request body hash for idempotency" \
  --selected "Deterministic SHA-256 canonical JSON" \
  --rejected "Raw string hashing (whitespace sensitive)" \
  --rationale "Avoids false cache misses across JSON formatters" \
  --critical --pin

context-anything checkpoint payments-api --agent claude-code --done "Added middleware" --next "Add integration test" --label "Before handoff" --protect
```

## 3. Switching Agents (Handoff & Resume)

### MCP-Capable Agents
Configure your agent (dry-run first, then apply with automatic config backup):

```bash
context-anything setup claude-code --dry-run
context-anything setup claude-code --apply
context-anything setup codex --apply
context-anything setup rules --apply
```

For strict single-project isolation:

```bash
node /path/to/server.mjs --mcp --project payments-api
```

### Non-MCP CLI Agents (e.g., Aider) & Web Chats

```bash
context-anything handoff payments-api --to aider --out .usb-context-resume.md
context-anything resume payments-api --format prompt --max-chars 12000
```

## 4. Watch Mode & Crash Recovery

```bash
# Optional lightweight watcher for Git & task changes
context-anything watch payments-api --interval 60

# After an abrupt agent termination, inspect latest valid checkpoint without altering Git:
context-anything recover payments-api
```

## 5. Cross-Computer Portability & Encrypted Backups

```bash
# Full portable backup (includes full checkpoint history)
context-anything backup payments-api --out payments-api.backup.json --password "strong-passphrase"

# On destination machine:
context-anything restore payments-api.backup.json --password "strong-passphrase" --strategy new-project
context-anything relocate payments-api-import --repo /new/path/to/payments-api
```
