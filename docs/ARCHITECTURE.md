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

In 0.3.0 `sm-py` has firewalld zones and PackageKit removal plans and removals (`py/packagekit.py`); the helper has `nft-state`; `sm-native inventory` lists installed apps on every system; `sm-native github` and `sm-native verify` choose a release file and check checksums from release lists the main process fetched (`src/main/github.ts`), never touching the network themselves. `sm-native` is run once per scan (it is a command, not a long-running process) from `resources/native/`, built for the app's architecture.

- **Renderer.** UI only. It cannot read files, run programs or reach the network: every request goes through a typed IPC call. Its CSP has `connect-src 'self'`.
- **Main process.** Runs as the user, always. Validates every IPC argument again (`store.sanitizeSettings`, explicit format checks). Starts programs only through `exec.ts`: absolute paths from administrator-owned folders, argv arrays, a fixed environment and a timeout.
- **Sidecars.** They reuse working Python and Rust code instead of rewriting it, as the spec allows. Each is a child of the main process, speaks JSON over stdio, and runs as the user.
- **Helpers.** The only code that runs with administrator rights. Each is a fixed menu of operations with enum arguments, never paths or free text ([PRIVILEGE_MODEL.md](PRIVILEGE_MODEL.md)).

## Source layout

| Path | What |
|---|---|
| `src/main/index.ts` | Window, session hardening, IPC registration, lifecycle |
| `src/main/exec.ts` | The only way to start programs |
| `src/main/platform/{detect,parse,stats}.ts` | Capability detection (I/O in `detect`, pure parsers in `parse`), live numbers |
| `src/main/{updater,release-meta,update-keys}.ts` | Self-update and its verification |
| `src/main/{store,activity}.ts` | Settings and history in the user data folder |
| `src/main/{sidecar,helper,firewall}.ts` | sm-py client, pkexec helper runner, firewall reads |
| `src/main/performance.ts` | Live figures from /proc and /sys, processes, power profiles, advice (M6). No `systeminformation` dependency: it runs programs through a shell |
| `src/main/storage.ts` | Storage & Cleanup (M6): drives and history, the cleanup list and its checks, the Trash, duplicates; runs the scanner in a worker ([CLEANUP_SAFETY.md](CLEANUP_SAFETY.md)) |
| `src/main/storage-scan.ts`, `storage-worker.ts` | The read-only scanner and duplicate finder, in a worker thread (electron-vite `?nodeWorker`) |
| `src/main/startup.ts` | Login apps, user and system services, timers (M6); turning off login apps and your own services, restorable |
| `src/main/hardware.ts` | Hardware and drive and battery health (M6). Drive health comes from udisks2 through the sidecar, not from a `smartctl` helper verb as first planned: udisks2 already gives every user its SMART data, so nothing extra runs as root |
| `py/sm_py.py`, `py/vendor/` | The Linux sidecar and the reused Python backends |
| `packaging/` | The administrator helper and its polkit policy |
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

## Desktop integration under development

The React studio edits an in-memory draft. The main process limits the operations and the Python sidecar validates the settings registry, original values and new values before applying a batch. GNOME’s extension owns drawing. The background provider service is separately enabled, runs as the logged-in user and shares the existing Desktop Studio stores until Desktop Studio is removed from Settings; then every part (sidecar, service, extension) uses `simple-manager-desktop` folders, chosen by one rule: the own folder once it exists, Desktop Studio's while it holds the data (`desktopFolder()` in `shell-extension.ts`, `_folder()` in the vendored `config.py`, `resolvePaths()` in the extension's `store.js`, re-run each time its desktop parts start). [Service migration](MIGRATION.md) journals prior startup and running state. The manager never needs to own the user’s shell.

CLIVE, Desktop Studio's assistant, is not part of Simple Manager (decided 2026-12-15): no chat, no reports, no CLIVE card in the extension. Desktop Studio keeps it.

Linux cleanup uses Electron’s recoverable Trash operation for eligible selections. Only the separately confirmed home Trash action can invoke the permanent removal path. The isolated Python helper accepts a snapshot digest and derives the path itself. See [cleanup safeguards](CLEANUP_SAFETY.md) for scope and limits.
