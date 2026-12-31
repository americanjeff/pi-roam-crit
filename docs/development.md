# Development

Commands and source layout for maintaining the plugin.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

`npm run check` runs TypeScript, Biome, and Pi Roam's plugin check. The Node tests cover URL and Crit-shell CSP rewriting, credential-free browser bridges, external URL/beacon/WebSocket/XHR leakage, Crit API and GET/HEAD file-route relay restrictions, review-ticket scoping, config credential redaction, SSE parsing, finish messages, target translation, default-authenticated review routes with an explicit public shell/static-asset allowlist, disabled live/preview targets and `410` responses, path containment, plan paths, and live-proxy rewriting.

The Chromium component tests cover ticket loading before the opaque sandboxed iframe is drawn and disabled live/preview reviews without ticket requests or frames.

## Main files

- `server.ts`, `service.ts`, `store.ts`: review registry, permissions, and lifecycle.
- `crit.ts`: detached Crit daemon startup, round completion, and shutdown.
- `proxy.ts`, `bridge.ts`, `frame-relay.ts`, `tickets.ts`: proxying, Crit-shell-only bridging, narrow parent-owned API/file relay, and review tickets.
- `web.tsx`, `worker.ts`: session tab, automatic tab opening, and agent tools.
- `.pi/skills/crit-review/SKILL.md`: agent guidance for the **“review this with crit”** trigger.
