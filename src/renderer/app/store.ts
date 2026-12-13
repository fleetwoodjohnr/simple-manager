import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Settings } from '../../shared/ipc-types'

interface AppState {
  section: string
  settings: Settings
  paletteOpen: boolean
}

export const useApp = create<AppState>(() => ({ section: 'overview', settings: DEFAULT_SETTINGS, paletteOpen: false }))

export const go = (section: string) => useApp.setState({ section, paletteOpen: false })

export async function updateSettings(patch: Partial<Settings>) {
  useApp.setState({ settings: await window.simpleManager.settingsSet(patch) })
}
