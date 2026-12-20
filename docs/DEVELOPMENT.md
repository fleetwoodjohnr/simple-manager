# Developing Simple Manager

Start here; the details live in the pages this one links to.

| | |
|---|---|
| Setup, commands, the rules every change follows | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| Processes, source layout, where data is kept | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Every test suite and container script, and what each covers | [TESTING.md](TESTING.md) |
| Building installers, releasing, the release key | [BUILD_AND_RELEASE.md](BUILD_AND_RELEASE.md) |
| What runs as administrator, and how | [PRIVILEGE_MODEL.md](PRIVILEGE_MODEL.md) |

## Getting going

```sh
npm install
npm run build:native   # sm-native, the app inventory and GitHub release picker (Rust)
npm run dev            # the app, with hot reload
```

Before a commit: `npm run typecheck`, `npm test`, `npm run test:py`, and the end-to-end tests for what you changed
(`npm run build && xvfb-run -a npx playwright test <file> -g "<test name>"`).

## How a feature is wired

One feature, top to bottom, using **Applications → Add to desktop** as the example:

1. **Renderer page** (`src/renderer/pages/Applications.tsx`): React. It calls
   `window.simpleManager.desktopEntriesFor(id)` and never touches the system itself.
2. **Types** (`src/shared/ipc-types.ts`): the `SimpleManagerApi` method and its result type. Main and renderer share
   them.
3. **Preload** (`src/preload/index.ts`): one line passing the call to IPC (`desktop:entries-for`).
4. **Main** (`src/main/index.ts`): `handle('desktop:entries-for', …)` checks the sender, then calls
   `desktop.entriesFor` (`src/main/desktop.ts`), which validates its argument again.
5. **Programs** run only through `src/main/exec.ts` (`runTool('rpm', [...])`): absolute paths, argv without a shell,
   a clean environment, a timeout.
6. **Python sidecar** (`py/sm_py.py`, JSON over stdin/stdout, as you): anything that needs GLib, D-Bus, PackageKit
   or GNOME settings (`call('icons.state')`).
7. **Administrator helper** (`packaging/helper/simple-manager-helper`, through `pkexec`): only for system changes.
   It has fixed verbs, checks every argument, and bumps its protocol number whenever a verb changes.

A sidebar section is an entry in `src/renderer/app/sections.ts` (also what the command palette searches) and a line
in `Page()` in `src/renderer/app/App.tsx`.

## The rules that most often matter

- **Never test disruptive things on your own computer.** Firewall, DNS, packages, snapper, the helper: in a podman
  container or a VM (the `scripts/test-*-container.sh` scripts). Desktop settings: `scripts/test-desktop-settings.sh`
  runs the app on a private session bus with a throwaway home.
- **No fake controls, no guessed results.** What can't be read is shown as not checked.
- **Record what you verified.** New checks go in [TESTING.md](TESTING.md); milestones in
  [DEVELOPMENT_PLAN.md](../DEVELOPMENT_PLAN.md) and [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md);
  user-visible changes in [CHANGELOG.md](../CHANGELOG.md) and [USER_GUIDE.md](USER_GUIDE.md).
- **Screenshots** for the docs: `SM_SHOTS=docs/screenshots xvfb-run -a npx playwright test` (the private-session
  desktop tests take theirs through `scripts/test-desktop-settings.sh`).
