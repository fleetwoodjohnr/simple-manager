import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Settings } from '../../shared/ipc-types'

interface AppState {
  section: string
  settings: Settings
  paletteOpen: boolean
}

export const useApp = create<AppState>(() => ({ section: 'overview', settings: DEFAULT_SETTINGS, paletteOpen: false }))

export const go = (section: string) => useApp.setState({ section, paletteOpen: false })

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
