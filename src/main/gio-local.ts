import { app } from 'electron'

// Imported first by index.ts, before Electron starts GTK. GIO in this process otherwise talks to GNOME's file services
// (GVFS) over D-Bus, on the main thread: when gvfsd-metadata is busy (a million files just trashed or deleted), each
// call waits 25 s and the window stops responding. Simple Manager needs only local files from GIO here (moving to the
// Trash is its own, trash.ts), so it uses GIO's local layer. GIO picks its layer once, while Electron starts; the
// variable is then removed, so what Simple Manager opens (your browser, your files' apps) gets GNOME's file services.
if (process.platform === 'linux' && process.env.GIO_USE_VFS === undefined) {
  process.env.GIO_USE_VFS = 'local'
  void app.whenReady().then(() => delete process.env.GIO_USE_VFS)
}
