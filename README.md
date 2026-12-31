# Crit reviews

<img src="assets/logo.svg" height="24" alt="">

Crit reviews in a [Pi Roam](https://github.com/earendil-works/pi) session tab: review branch diffs, files, plans, pull requests, merge requests, and commit ranges without leaving Pi Roam or opening a browser on the host. The plugin keeps Crit's own UI and review files, supports remote clients, and uses event-driven session wake-up to deliver feedback when a review finishes in [Crit](https://github.com/tomasz-tomczyk/crit).

## Install

Choose one of the two non-npm sources:

### Local folder

Install from this folder with **Plugins → Add plugin**, or run:

```sh
pi-roam plugin install /path/to/pi-roam-crit
```

### Git repository

```sh
pi-roam plugin install git:github.com/americanjeff/pi-roam-crit
```

You can also paste either source into **Plugins → Add plugin**.

Crit 0.25.1 or newer and Pi Roam 1.12 or newer are required. Reviews currently start on **This device**.

## Use

Open **Add a view → Crit reviews**, or ask an agent to **“review this with crit”**. The plugin opens and selects the tab automatically.

- [Usage and agent tools](docs/usage.md)
- [Security and limitations](docs/security.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Agent skill](.pi/skills/crit-review/SKILL.md)
