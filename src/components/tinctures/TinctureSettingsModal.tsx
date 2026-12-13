import { useState } from 'react'
import { RotateCcw, Sparkles } from 'lucide-react'
import { GlassButton, GlassCard, GlassModal } from '../ui'
import type { TinctureFruitId } from './tincturePresets'
import { TINCTURE_PRESETS } from './tincturePresets'
import {
  DEFAULT_SUGAR_PROFILES,
  DEFAULT_WATER_PROFILES,
  saveTinctureSugarProfiles,
  saveTinctureWaterProfiles,
  type TinctureSugarProfiles,
  type TinctureWaterProfiles,
} from './tinctureStorage'

export interface TinctureSettingsModalProps {
  isOpen: boolean
  onClose: () => void
  currentProfiles: TinctureSugarProfiles
  currentWaterProfiles: TinctureWaterProfiles
  onUpdateProfiles: (updatedSugar: TinctureSugarProfiles, updatedWater: TinctureWaterProfiles) => void
}

function getSweetnessLabel(grams: number): { label: string; color: string } {
  if (grams <= 220) return { label: 'Wytrawna / mało słodka', color: 'text-sky-600 dark:text-sky-400' }
  if (grams <= 350) return { label: 'Klasyczna półsłodka', color: 'text-amber-600 dark:text-amber-400' }
  if (grams <= 450) return { label: 'Słodka deserowa', color: 'text-rose-600 dark:text-rose-400' }
  return { label: 'Likierowa / bardzo słodka', color: 'text-purple-600 dark:text-purple-400' }
}

function getIntensityLabel(waterMl: number): { label: string; color: string } {
  if (waterMl === 0) return { label: 'Maksymalnie intensywna (bez wody)', color: 'text-rose-600 dark:text-rose-400' }
  if (waterMl <= 350) return { label: 'Wyrazista / mocno owocowa', color: 'text-amber-600 dark:text-amber-400' }
  if (waterMl <= 700) return { label: 'Klasyczna / zbalansowana', color: 'text-emerald-600 dark:text-emerald-400' }
  return { label: 'Łagodna / delikatna', color: 'text-sky-600 dark:text-sky-400' }
}

export function TinctureSettingsModal({
  isOpen,
  onClose,
  currentProfiles,
  currentWaterProfiles,
  onUpdateProfiles,
}: TinctureSettingsModalProps) {
  const [profiles, setProfiles] = useState<TinctureSugarProfiles>(currentProfiles)
  const [waterProfiles, setWaterProfiles] = useState<TinctureWaterProfiles>(currentWaterProfiles)

  const handleSugarChange = (id: TinctureFruitId, val: number) => {
    setProfiles((prev) => ({ ...prev, [id]: val }))
  }

  const handleWaterChange = (id: TinctureFruitId, val: number) => {
    setWaterProfiles((prev) => ({ ...prev, [id]: val }))
  }

  const handleReset = () => {
    setProfiles(DEFAULT_SUGAR_PROFILES)
    setWaterProfiles(DEFAULT_WATER_PROFILES)
    saveTinctureSugarProfiles(DEFAULT_SUGAR_PROFILES)
    saveTinctureWaterProfiles(DEFAULT_WATER_PROFILES)
    onUpdateProfiles(DEFAULT_SUGAR_PROFILES, DEFAULT_WATER_PROFILES)
  }

  const handleSaveAndClose = () => {
    saveTinctureSugarProfiles(profiles)
    saveTinctureWaterProfiles(waterProfiles)
    onUpdateProfiles(profiles, waterProfiles)
    onClose()
  }

  const fruitList: TinctureFruitId[] = ['malina', 'cytryna', 'wisnia', 'wlasna']

  return (
    <GlassModal
      isOpen={isOpen}
      onClose={handleSaveAndClose}
      title="Ustawienia smaku nalewek"
      subtitle="Dostosuj ilość cukru oraz wody (intensywność owoców) na 1 kg owoców."
      size="md"
      footer={
        <div className="flex items-center justify-between gap-3 w-full">
          <GlassButton
            type="button"
            variant="ghost"
            size="sm"
            leftIcon={<RotateCcw className="size-3.5" />}
            onClick={handleReset}
          >
            Domyślne
          </GlassButton>
          <GlassButton
            type="button"
            variant="primary"
            size="md"
            onClick={handleSaveAndClose}
          >
            Zapisz ustawienia
          </GlassButton>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed flex items-start gap-2.5">
          <Sparkles className="size-4 shrink-0 text-amber-600 mt-0.5" />
          <p>
            Ustawienia zapisują się w pamięci telefonu. Im mniej wody dodasz na 1 kg owoców, tym bardziej esencjonalna i owocowa będzie nalewka przy zachowaniu docelowych %.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          {fruitList.map((fruitId) => {
            const preset = TINCTURE_PRESETS[fruitId]
            const currentSugar = profiles[fruitId] ?? preset.defaultSugarGramsPerKg
            const currentWater = waterProfiles[fruitId] ?? DEFAULT_WATER_PROFILES[fruitId]
            const sweetness = getSweetnessLabel(currentSugar)
            const intensity = getIntensityLabel(currentWater)

            return (
              <GlassCard key={fruitId} variant="default" padding="sm" className="space-y-3.5">
                <p className="text-sm font-bold text-stone-900 dark:text-stone-50">
                  {preset.name}
                </p>

                {/* Suwak 1: Słodycz (cukier g / kg) */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-stone-700 dark:text-stone-300">Słodycz (cukier)</p>
                      <p className={`text-[11px] font-medium ${sweetness.color}`}>{sweetness.label}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 bg-stone-950/5 dark:bg-white/5 px-2.5 py-0.5 rounded-xl">
                      <span className="text-sm font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                        {currentSugar}
                      </span>
                      <span className="text-[11px] text-stone-500">g / kg</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={preset.sugarRange.min}
                    max={preset.sugarRange.max}
                    step={preset.sugarRange.step}
                    value={currentSugar}
                    onChange={(e) => handleSugarChange(fruitId, Number(e.target.value))}
                    className="w-full accent-amber-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-stone-500 font-mono">
                    <span>{preset.sugarRange.min} g (wytrawna)</span>
                    <span>{preset.sugarRange.max} g (likier)</span>
                  </div>
                </div>

                {/* Suwak 2: Intensywność smaku (woda ml / kg owoców) */}
                <div className="space-y-1 pt-2 border-t border-stone-900/8 dark:border-white/10">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-stone-700 dark:text-stone-300">Intensywność smaku (woda)</p>
                      <p className={`text-[11px] font-medium ${intensity.color}`}>{intensity.label}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 bg-stone-950/5 dark:bg-white/5 px-2.5 py-0.5 rounded-xl">
                      <span className="text-sm font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                        {currentWater}
                      </span>
                      <span className="text-[11px] text-stone-500">ml / kg</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1200}
                    step={50}
                    value={currentWater}
                    onChange={(e) => handleWaterChange(fruitId, Number(e.target.value))}
                    className="w-full accent-sky-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-stone-500 font-mono">
                    <span>0 ml (maks. smak)</span>
                    <span>600 ml</span>
                    <span>1200 ml (łagodna)</span>
                  </div>
                </div>
              </GlassCard>
            )
          })}
        </div>
      </div>
    </GlassModal>
  )
}
