# Crit reviews

<img src="assets/logo.svg" height="24" alt="">

Crit reviews in a [Pi Roam](https://github.com/earendil-works/pi) session tab: review branch diffs, files, plans, pull requests, merge requests, and commit ranges without leaving Pi Roam or opening a browser on the host. The plugin keeps Crit's own UI and review files, supports remote clients, and uses event-driven session wake-up to deliver feedback when a review finishes in [Crit](https://github.com/tomasz-tomczyk/crit).

## Install

The easiest way is **Plugins → Add plugin**. Paste this URL into the dialog:

`https://github.com/americanjeff/pi-roam-crit`

Crit 0.25.1 or newer and Pi Roam 1.12 or newer are required. Note that remote machine support is not yet implemented, so reviews cannot currently start for sessions running on a different machine from the one running Pi Roam.

## Use

Open **Add a view → Crit reviews**, or ask an agent to **“review this with crit”**. The plugin opens and selects the tab automatically.

- [Usage and agent tools](docs/usage.md)
- [Security and limitations](docs/security.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Agent prompt](docs/usage.md#agent-prompt)
