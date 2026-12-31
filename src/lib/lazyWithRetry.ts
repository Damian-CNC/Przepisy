import { lazy, type ComponentType } from 'react'

const CHUNK_RELOAD_STORAGE_KEY = 'nasze-przepisy:chunk-reload-attempted'

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const msg = error.message.toLowerCase()
  return (
    msg.includes('importing a module script failed') ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('loading chunk') ||
    error.name === 'ChunkLoadError'
  )
}

/**
 * Opakowuje `React.lazy`, automatycznie odświeżając stronę (maksymalnie raz na sesję),
 * jeśli po nowym wdrożeniu na serwerze przeglądarka próbuje pobrać nieistniejący już chunk JS.
 */
// oxlint-disable-next-line typescript/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      const mod = await importer()
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY)
        } catch {
          // Ignoruj błąd sessionStorage
        }
      }
      return mod
    } catch (error) {
      if (typeof window !== 'undefined' && isChunkLoadError(error)) {
        try {
          const alreadyReloaded = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) === '1'
          if (!alreadyReloaded) {
            window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1')
            window.location.reload()
            return await new Promise<{ default: T }>(() => {})
          }
        } catch {
          // Jeśli sessionStorage jest zablokowane, przekaż błąd do ErrorBoundary
        }
      }
      throw error
    }
  })
}
