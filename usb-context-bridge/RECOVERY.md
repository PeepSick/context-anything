# Recovery Guide — Context Anything

## 1. Recovering After an Agent Crash or Quota Exhaustion
```bash
context-anything recover <projectId>
```
This locates the latest integrity-verified checkpoint, displays its age and summary, compares it against the live Git working tree, and **preserves all uncommitted local repository edits** without running `git reset`.

## 2. Recovering a Specific Checkpoint
```bash
context-anything history <projectId>
context-anything recover <projectId> --checkpoint <checkpointId>
```

## 3. Recovering From a Backup File
Automatic backups are created in the legacy-compatible data directory `~/.usb-context-bridge/backups/` before destructive operations (`--strategy replace`, `revoke`, `gc`, or schema migration).

```bash
context-anything restore ~/.usb-context-bridge/backups/<file>.backup.json --strategy replace --confirm
```

## 4. Rolling Back Platform Configuration Changes
```bash
context-anything setup <platform> --rollback
```

## 5. Relocating a Project Across Computers
```bash
context-anything relocate <projectId> --repo /new/local/path/to/repo
context-anything reconcile <projectId>
```
