# Contributing

## Setup

Node 24 and npm. On Linux, `xvfb-run` for the end-to-end tests.

```sh
npm install
# npm 11 may skip Electron's download script; if node_modules/electron/dist is missing:
node node_modules/electron/install.js
npm run dev            # the app with hot reload
```

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript, main and renderer |
| `npm test` | unit tests (vitest) |
| `npm run e2e:headless` | build, then the Playwright suite against the app under Xvfb |
| `SM_PACKAGED=release/linux-unpacked/simple-manager xvfb-run -a npx playwright test` | the suite against a packaged build |
| `scripts/update-rehearsal.sh` | the whole self-update path, including signed and tampered releases |
| `npx electron-builder --linux` | installers into `release/` (deb/rpm need fpm's Ruby: `libxcrypt-compat` on Fedora) |
| `npm run icons` | PNG icons from `resources/icon.svg` (ImageMagick) |

## Rules every change follows

- **No fake controls.** A button either does the real thing and checks the result, or it isn't there. Unbuilt sections stay marked *Not available yet*.
- **Evidence.** Show what was read and from where; anything that couldn't be read is *Unable to verify*, never guessed.
- **Programs run through `src/main/exec.ts`.** That means argv only and never a shell, trusted absolute paths, a clean environment and a timeout.
- **IPC** goes through `src/shared/ipc-types.ts`. Every argument is validated again in the main process, and every handler checks the sender.
- **Never on this computer.** Tests that touch the firewall, DNS, packages, encryption or boot settings run in containers or VMs, never on the development machine.
- **Tests.** Logic gets a unit test; a user-visible flow gets an end-to-end test; new UI must pass axe in light and dark.
- **Docs.** Update [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md), [FEATURE_MATRIX](docs/FEATURE_MATRIX.md) and, for reused code, [CODE_REUSE](docs/CODE_REUSE.md).

Commits use plain imperative subjects. Releases: [docs/BUILD_AND_RELEASE.md](docs/BUILD_AND_RELEASE.md).
