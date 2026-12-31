# Architecture

The plugin keeps Crit's own review UI and review files. It does not open a browser on the host and does not require a foreground `crit` process or a polling agent.

- `server.ts`, `service.ts`, `store.ts`: persistent review registry, permissions, and lifecycle.
- `crit.ts`: detached Crit daemon startup, round completion, and shutdown.
- `events.ts`: follows Crit's server-sent events and delivers deduplicated finish inputs to the owning session.
- `proxy.ts`, `bridge.ts`, `frame-relay.ts`, `tickets.ts`: the review proxy with default authentication, an explicit public shell/static-asset allowlist, Crit-shell-only browser bridge, parent-owned API/file relay, and short-lived review tickets.
- `web.tsx`: the Crit reviews tab, opaque-origin sandboxed frame for supported Crit-shell reviews, automatic opening and selection, and explicit live/preview-disabled UI.
- `worker.ts`: agent start/stop tools and trigger guidance.
- `.pi/skills/crit-review/SKILL.md`: discoverable agent skill for **“review this with crit”**.

See [Usage](usage.md), [Security](security.md), and [Development](development.md) for details.
