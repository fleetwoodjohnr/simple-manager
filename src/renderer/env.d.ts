import type { SimpleManagerApi } from '../shared/ipc-types'

declare global {
  interface Window {
    simpleManager: SimpleManagerApi
  }
}
export {}
