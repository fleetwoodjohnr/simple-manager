# Architecture

## Processes

```
┌──────────────────────────── Electron ────────────────────────────┐
│ Renderer (React, sandboxed, no Node, strict CSP)                 │
│   pages/ · app/ (shell, palette) · ui/ (Simple Cell kit)         │
│            │ window.simpleManager (preload, contextBridge)       │
│ Main process (Node, normal user)                                 │
│   index.ts  IPC handlers: one per channel, sender-checked        │
│   platform/ detect · parse · stats   exec.ts  (argv-only runner) │
│   updater.ts + release-meta.ts + update-keys.ts                  │
│   store.ts (settings, atomic writes) · activity.ts (history)     │
└──────┬──────────────────────────┬────────────────────────────────┘
       │ (M2) JSON over stdio      │ (M3) JSON over stdio
  sm-py sidecar (Linux, Python)   sm-native sidecar (Rust, all OSes)
  firewall-gui / pkgcenter /      simple-setup-core: discovery,
  Desktop Studio backends         asset picking, installers
       │ pkexec (fixed verbs)
  simple-manager-helper (root, Linux, M2)
```

Only the parts above the sidecars exist in 0.1.0. The sidecars and the helper are planned in the milestones shown and described here so later work fits.

- **Renderer.** UI only. It cannot read files, run programs or reach the network: every request goes through a typed IPC call. Its CSP has `connect-src 'self'`.
- **Main process.** Runs as the user, always. Validates every IPC argument again (`store.sanitizeSettings`, explicit format checks). Starts programs only through `exec.ts`: absolute paths from administrator-owned folders, argv arrays, a fixed environment and a timeout.
- **Sidecars (planned).** They reuse working Python and Rust code instead of rewriting it, as the spec allows. Each is a child of the main process, speaks JSON over stdio, and runs as the user.
- **Helpers (planned).** The only code that runs with administrator rights. Each is a fixed menu of operations with enum arguments, never paths or free text ([PRIVILEGE_MODEL.md](PRIVILEGE_MODEL.md)).

## Source layout

| Path | What |
|---|---|
| `src/main/index.ts` | Window, session hardening, IPC registration, lifecycle |
| `src/main/exec.ts` | The only way to start programs |
| `src/main/platform/{detect,parse,stats}.ts` | Capability detection (I/O in `detect`, pure parsers in `parse`), live numbers |
| `src/main/{updater,release-meta,update-keys}.ts` | Self-update and its verification |
| `src/main/{store,activity}.ts` | Settings and history in the user data folder |
| `src/shared/` | Typed IPC contract, statuses and findings, redaction, CSV, URL checks |
| `src/renderer/app/` | Shell, sidebar, palette, section registry, state |
| `src/renderer/pages/` | One file per section |
| `src/renderer/ui/` | Components from Simple Cell, plus status chips and cards |
| `scripts/` | Release validation (`release.ts`), signing (`release-meta.ts`, `sign-release.sh`), update rehearsal |

## Data

All of it lives in the user data folder (`~/.config/Simple Manager` on Linux, `%APPDATA%\Simple Manager` on Windows, `~/Library/Application Support/Simple Manager` on macOS):

- `settings.json`: preferences, mode 0600.
- `activity.jsonl`: one line per action, secrets redacted, capped at 5,000 entries.

There are no databases, accounts or cloud services. `SIMPLE_MANAGER_USER_DATA` moves the folder (used by tests).

## Statuses

`src/shared/status.ts` turns detected facts into the spec's vocabulary: Protected, Healthy, Needs attention, At risk, Unable to verify, Not supported. Every finding carries the sentence that explains its evidence. There are no numeric health scores.
