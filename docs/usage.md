# Usage and agent tools

Install the plugin, open a session's Crit reviews tab, and start reviews from people or agents.

## Install

Install the plugin from this folder with **Plugins → Add plugin**, or run:

```sh
pi-roam plugin install <plugin-folder>
```

Replace `<plugin-folder>` with the absolute path to this plugin folder.

Crit 0.25.1 or newer and Pi Roam 1.12 or newer are required. The plugin currently starts reviews on **This device**; sessions working on another machine are refused until remote-machine support is added.

## Review in a tab

Open a session's **Add a view → Crit reviews** tab. The tab lists reviews, starts new ones, and embeds the selected Crit UI. People and remote clients use the same Pi Roam address and sign-in; no host browser window is needed.

Starting or restarting a review opens and selects the tab automatically. The review fills the available pane height.

## Start from an agent

The worker provides `americanjeff__crit__start` and `americanjeff__crit__stop`. Use them when the user says **“review this with crit”**, **“Crit review”**, or asks for a Crit review. Start returns as soon as the daemon is ready; it does not wait for the review or launch an external browser.

```ts
await tools.americanjeff__crit__start({ target: { kind: "diff" } });
await tools.americanjeff__crit__start({
  target: { kind: "files", paths: ["src/app.ts"] },
});
await tools.americanjeff__crit__stop({ key: "0123456789ab" });
```

Targets also include `plan` (an existing plan file), `pr`, `mr`, and `range`. Plan files may be in the session folder or Crit's plans directory. The review key is returned in the registry row and shown in the tab.

## Live and preview reviews

Live URL and HTML preview reviews are temporarily disabled in Pi Roam. The start form does not offer them, and the agent start tool refuses them with a clear error. Existing live or preview registry entries show a disabled message instead of embedding a broken frame. GET/HEAD requests to `/live` and `/preview` (including trailing slashes), and to the `/live-proxy` and `/preview-content` route families, including their subpaths, return **410 Gone** with the same explanation. Use diff, files, plan, PR, MR, or range reviews until nested-frame support is implemented.

Starting an existing review also signals Crit's `round-complete` endpoint so the next round refreshes in the tab.

## Finish and wake-up

The server follows Crit's `/api/events` stream. When a reviewer finishes, it sends a plugin-authored `followUp` input to the owning Pi session with the review path and a `crit comments --json` command. The input is deduplicated by review round and event content. If the session is busy, the input waits until the current run ends; if it is idle, the session starts a run.

Existing Crit command hooks and global configuration are left unchanged.

## Agent prompt

The worker adds a `crit` prompt section with Crit usage guidance automatically when the plugin is loaded. It covers review triggers, target selection, tab opening, finish feedback, round completion, and stopping reviews.
