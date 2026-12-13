import type { TinctureFruitId } from './tincturePresets'

export type TinctureSugarProfiles = Record<TinctureFruitId, number>
export type TinctureWaterProfiles = Record<TinctureFruitId, number>

export const DEFAULT_SUGAR_PROFILES: TinctureSugarProfiles = {
  malina: 300,
  cytryna: 380,
  wisnia: 350,
  wlasna: 300,
}

/**
 * Domyślna ilość wody (ml) na 1 kg owoców (intensywność smaku).
 * 0 ml = maksymalnie intensywna (bez dolewania wody), 500 ml = zbalansowana, 1200 ml = łagodna.
 */
export const DEFAULT_WATER_PROFILES: TinctureWaterProfiles = {
  malina: 500,
  cytryna: 500,
  wisnia: 450,
  wlasna: 500,
}

const SUGAR_STORAGE_KEY = 'nasze-przepisy:tincture-sugar-profiles'
const WATER_STORAGE_KEY = 'nasze-przepisy:tincture-water-profiles'

export function loadTinctureSugarProfiles(): TinctureSugarProfiles {
  if (typeof window === 'undefined') return DEFAULT_SUGAR_PROFILES
  try {
    const raw = window.localStorage.getItem(SUGAR_STORAGE_KEY)
    if (!raw) return DEFAULT_SUGAR_PROFILES
    const parsed = JSON.parse(raw) as Partial<TinctureSugarProfiles>
    return {
      malina: typeof parsed.malina === 'number' ? parsed.malina : DEFAULT_SUGAR_PROFILES.malina,
      cytryna: typeof parsed.cytryna === 'number' ? parsed.cytryna : DEFAULT_SUGAR_PROFILES.cytryna,
      wisnia: typeof parsed.wisnia === 'number' ? parsed.wisnia : DEFAULT_SUGAR_PROFILES.wisnia,
      wlasna: typeof parsed.wlasna === 'number' ? parsed.wlasna : DEFAULT_SUGAR_PROFILES.wlasna,
    }
  } catch {
    return DEFAULT_SUGAR_PROFILES
  }
}

export function saveTinctureSugarProfiles(profiles: TinctureSugarProfiles): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SUGAR_STORAGE_KEY, JSON.stringify(profiles))
  } catch {
    // Ignoruj błędy localStorage
  }
}

export function loadTinctureWaterProfiles(): TinctureWaterProfiles {
  if (typeof window === 'undefined') return DEFAULT_WATER_PROFILES
  try {
    const raw = window.localStorage.getItem(WATER_STORAGE_KEY)
    if (!raw) return DEFAULT_WATER_PROFILES
    const parsed = JSON.parse(raw) as Partial<TinctureWaterProfiles>
    return {
      malina: typeof parsed.malina === 'number' ? parsed.malina : DEFAULT_WATER_PROFILES.malina,
      cytryna: typeof parsed.cytryna === 'number' ? parsed.cytryna : DEFAULT_WATER_PROFILES.cytryna,
      wisnia: typeof parsed.wisnia === 'number' ? parsed.wisnia : DEFAULT_WATER_PROFILES.wisnia,
      wlasna: typeof parsed.wlasna === 'number' ? parsed.wlasna : DEFAULT_WATER_PROFILES.wlasna,
    }
  } catch {
    return DEFAULT_WATER_PROFILES
  }
}

export function saveTinctureWaterProfiles(profiles: TinctureWaterProfiles): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WATER_STORAGE_KEY, JSON.stringify(profiles))
  } catch {
    // Ignoruj błędy localStorage
  }
}
