---
name: crit-review
description: Use the Pi Roam Crit reviews plugin when asked to “review this with crit”, “Crit review”, or “review with Crit”. Starts the review in the session’s Crit reviews tab instead of opening an external browser.
---

# Crit review with the Pi Roam plugin

Use this skill when the user asks to review something with Crit, especially the exact phrase **“review this with crit”**.

Live URL and HTML preview targets are temporarily disabled; do not request them. Use diff, files, plan, PR, MR, or range targets instead. Reviews currently start only in sessions on **This device**.

1. Call `americanjeff__crit__start` with an appropriate `target`:
   - `{ "kind": "diff" }` for the current branch diff.
   - `{ "kind": "files", "paths": ["path/to/file"] }` for files or directories.
   - `{ "kind": "plan", "path": "path/to/current.md" }` for an existing plan.
   - `{ "kind": "pr", "value": "123" }`, `{ "kind": "mr", "value": "123" }`, or `{ "kind": "range", "range": "main..feature" }` for those review types.
2. Tell the user that the review is open in **Add a view → Crit reviews**. The plugin opens and selects the tab automatically.
3. When the reviewer finishes, the plugin sends the feedback to the session as a `followUp` input. Read the review comments with `crit comments --json <review-path>` and address the unresolved ones.
4. To start the next round, call `americanjeff__crit__start` again with the same target. It signals Crit’s `round-complete` endpoint. Use `americanjeff__crit__stop` with the review key to stop it.

Do not launch a separate foreground `crit` process or open an external browser when this plugin is available.
