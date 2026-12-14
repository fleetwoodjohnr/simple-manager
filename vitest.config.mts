import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    // Cleanup is Linux-only, and the scanner's tests make symbolic links (Windows allows them only in developer mode)
    exclude: { linux: [], darwin: ['tests/unit/storage.test.ts'] }[process.platform as string] ?? ['tests/unit/storage.test.ts', 'tests/unit/storage-scan.test.ts'],
    environment: 'node'
  }
})
