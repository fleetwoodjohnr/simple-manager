import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Checked, type InstallPlan, type Settings } from '../../shared/ipc-types'

interface AppState {
  section: string
  settings: Settings
  paletteOpen: boolean
  /** A file Simple Manager was opened with, read for review: the install dialog takes it */
  opened: Checked<InstallPlan> | null
  /** An update run is going on (Updates shows a spinner in the sidebar, which follows it). */
  updating: boolean
}

export const useApp = create<AppState>(() => ({ section: 'overview', settings: DEFAULT_SETTINGS, paletteOpen: false, opened: null, updating: false }))

/** Files' "Open With": the file's install review, in Applications */
export async function takeOpened() {
  const opened = await window.simpleManager.installOpened()
  if (opened) useApp.setState({ section: 'applications', paletteOpen: false, opened })
}

export const go = (section: string) => useApp.setState({ section, paletteOpen: false })

/** A page Simple Manager was asked to open (a scheduled run's notification). */
export async function takeShown() {
  const section = await window.simpleManager.shownSection()
  if (section) go(section)
}

/** Shown at once (a busy main process mustn't make a switch spring back), then replaced by what main saved, which
 * it sanitized; if saving fails, by what is actually saved. */
export async function updateSettings(patch: Partial<Settings>) {
  useApp.setState((s) => ({ settings: { ...s.settings, ...patch } }))
  try {
    useApp.setState({ settings: await window.simpleManager.settingsSet(patch) })
  } catch (e) {
    useApp.setState({ settings: await window.simpleManager.settingsGet() })
    throw e
  }
}
