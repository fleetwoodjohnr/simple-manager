import { defineConfig } from '@playwright/test'

// Every app the tests start (and every one they spawn) uses the display xvfb-run gives them: with the desktop's
// WAYLAND_DISPLAY still set, Electron opens its windows on the real Wayland desktop instead.
delete process.env.WAYLAND_DISPLAY
process.env.XDG_SESSION_TYPE = 'x11'

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  workers: 1,
  // CI runners are slower and noisier than a desktop: a test that passes on retry is reported as flaky, not hidden.
  retries: process.env.CI ? 2 : 0,
  // On CI, failures also become GitHub annotations, which are public (job logs need sign-in).
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: { trace: 'retain-on-failure' }
})
