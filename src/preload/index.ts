import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { SimpleManagerApi } from '../shared/ipc-types'

const api: SimpleManagerApi = {
  platform: process.platform,
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  systemInfo: (refresh) => ipcRenderer.invoke('system:info', refresh === true),
  liveStats: () => ipcRenderer.invoke('system:stats'),
  firewallDetails: () => ipcRenderer.invoke('firewall:details'),
  securityReport: () => ipcRenderer.invoke('security:report'),
  firewallCheckNft: () => ipcRenderer.invoke('firewall:check-nft'),
  appsInventory: (refresh?: boolean) => ipcRenderer.invoke('apps:inventory', refresh === true),
  appsPlanRemoval: (appId: string) => ipcRenderer.invoke('apps:plan-removal', appId),
  appsRemove: (token: string) => ipcRenderer.invoke('apps:remove', token),
  updatesList: (refresh?: boolean, force?: boolean) => ipcRenderer.invoke('updates:list', refresh === true, force ?? refresh === true),
  updatesPlan: (ids: string[]) => ipcRenderer.invoke('updates:plan', ids),
  updatesApply: (token: string) => ipcRenderer.invoke('updates:apply', token),
  updatesSkip: (id: string, skip: boolean) => ipcRenderer.invoke('updates:skip', id, skip),
  updatesDetail: (id: string) => ipcRenderer.invoke('updates:detail', id),
  appsFlatpakPermissions: (appId: string, change?: unknown) => ipcRenderer.invoke('apps:flatpak-permissions', appId, change),
  githubTracked: () => ipcRenderer.invoke('github:tracked'),
  githubLookup: (q: unknown) => ipcRenderer.invoke('github:lookup', q),
  githubAdd: (q: unknown) => ipcRenderer.invoke('github:add', q),
  githubRemove: (appId: string) => ipcRenderer.invoke('github:remove', appId),
  githubToken: () => ipcRenderer.invoke('github:token'),
  customSources: () => ipcRenderer.invoke('custom:sources'),
  customLookup: (q: unknown) => ipcRenderer.invoke('custom:lookup', q),
  customAdd: (q: unknown) => ipcRenderer.invoke('custom:add', q),
  customRemove: (appId: string) => ipcRenderer.invoke('custom:remove', appId),
  installCatalog: () => ipcRenderer.invoke('install:catalog'),
  installLookup: (q: unknown) => ipcRenderer.invoke('install:lookup', q),
  installPlan: (q: unknown) => ipcRenderer.invoke('install:plan', q),
  installRun: (token: unknown) => ipcRenderer.invoke('install:run', token),
  appImage: (id: string, what: string) => ipcRenderer.invoke('apps:appimage', id, what),
  installChooseFile: () => ipcRenderer.invoke('install:choose-file'),
  // Pages can't see a dropped file's path; only this file is read, and main copies it before reading it
  installDropFile: (file: File) => ipcRenderer.invoke('install:drop-file', webUtils.getPathForFile(file)),
  installFromUrl: (url: string) => ipcRenderer.invoke('install:from-url', url),
  githubSetToken: (token: unknown) => ipcRenderer.invoke('github:set-token', token),
  activityList: () => ipcRenderer.invoke('activity:list'),
  activityExport: (format) => ipcRenderer.invoke('activity:export', format),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  setTitleBarColors: (c) => void ipcRenderer.invoke('window:titlebar-colors', c)
}

contextBridge.exposeInMainWorld('simpleManager', api)
