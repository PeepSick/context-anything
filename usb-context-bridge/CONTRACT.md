# Optional USB Plus Integration Contract (v0.3.0)

Context Anything (formerly USB Context Bridge) operates as a standalone, zero-dependency product. An external host such as USB Plus may optionally integrate with it via the following contract without duplicating context-engine logic. USB Plus is optional and is not required for standalone use.

1. **Discovery**: Invoke `context-anything doctor --json` or `context-anything status --json` to discover installed version, data directory, and project list. The legacy `usb-ctx` alias accepts the same commands.
2. **Approved Context Retrieval**: Invoke `context-anything export <projectId> --format json` (or MCP `usb_context_export` / `usb_context_resume`). Verify `integrity.digest` using `sha256-canonical-v1` before forwarding in Agent Mesh handoffs.
3. **Checkpoint Requests**: Invoke `context-anything checkpoint <projectId> --agent <agentId> --next "..." --json` or MCP `usb_context_checkpoint`.
4. **Boundary of Responsibility**: Context Anything does **not** implement distributed leases, federation, agent orchestration, remote execution, or a second trust authority; those remain USB Plus responsibilities.
