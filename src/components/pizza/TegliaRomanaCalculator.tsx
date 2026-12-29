import { useMemo, useState } from 'react'
import {
  Check,
  ChefHat,
  Clock,
  Flame,
  Info,
  Minus,
  Plus,
  Snowflake,
  Thermometer,
} from 'lucide-react'
import { GlassButton, GlassCard, GlassModal, cn } from '../ui'
import type { RecipeInsert } from '../../lib/supabase'

export interface TegliaRomanaCalculatorProps {
  onSaveRecipe: (payload: RecipeInsert) => Promise<unknown>
  onOpenRecipes?: () => void
}

type MaturationHours = 24 | 48 | 72

interface PanPreset {
  id: string
  label: string
  dimensions: string
  weightGrams: number
}

const PAN_PRESETS: readonly PanPreset[] = [
  { id: '25x35', label: 'Mała', dimensions: '25×35 cm', weightGrams: 450 },
  { id: '30x40', label: 'Standard', dimensions: '30×40 cm', weightGrams: 600 },
  { id: '40x60', label: 'Profesjonalna', dimensions: '40×60 cm', weightGrams: 1200 },
]

// Dokładna tabela z opakowania: gramy świeżych drożdży na 1 kg mieszanki
const FRESH_YEAST_PER_KG_BY_HOURS: Record<MaturationHours, number> = {
  24: 2,
  48: 1.5,
  72: 1,
}

const MATURATION_OPTIONS: ReadonlyArray<{
  hours: MaturationHours
  yeastPerKg: number
  badge?: string
}> = [
  { hours: 24, yeastPerKg: 2 },
  { hours: 48, yeastPerKg: 1.5, badge: 'Szczyt' },
  { hours: 72, yeastPerKg: 1 },
]

const NUTRITION_PER_100G = [
  { label: 'Energia', value: '1492 kJ / 352 kcal' },
  { label: 'Białko', value: '13 g' },
  { label: 'Węglowodany', value: '69 g' },
  { label: 'w tym cukry', value: '0,5 g' },
  { label: 'Tłuszcze', value: '2 g' },
  { label: 'w tym nasycone', value: '0,4 g' },
  { label: 'Błonnik', value: '3 g' },
  { label: 'Sól', value: '0,004 g' },
]

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals)
  return Math.round(value * factor) / factor
}

function calculateTegliaFromPackage(params: {
  trays: number
  doughWeightPerTray: number
  hydration: number
  maturationHours: MaturationHours
  saltPerKg: number
  oilPerKg: number
}) {
  const safeTrays = Math.max(1, Math.round(params.trays))
  const safeWeight = Math.max(300, params.doughWeightPerTray)
  const totalDoughWeight = safeTrays * safeWeight

  const safeHydration = Math.max(70, Math.min(85, params.hydration))
  const safeSaltPerKg = Math.max(0, Math.min(35, params.saltPerKg))
  const safeOilPerKg = Math.max(0, Math.min(40, params.oilPerKg))

  const hydrationRatio = safeHydration / 100
  const saltRatio = safeSaltPerKg / 1000
  const oilRatio = safeOilPerKg / 1000

  const bakerRatio = 1 + hydrationRatio + saltRatio + oilRatio
  const rawFlour = totalDoughWeight / bakerRatio
  const flourGrams = Math.round(rawFlour)
  const waterGrams = Math.round(rawFlour * hydrationRatio)
  const saltGrams = roundTo(rawFlour * saltRatio, 1)
  const oilGrams = roundTo(rawFlour * oilRatio, 1)

  const freshYeastPerKg = FRESH_YEAST_PER_KG_BY_HOURS[params.maturationHours]
  const freshYeastGrams = roundTo((rawFlour / 1000) * freshYeastPerKg, 2)
  const dryYeastGrams = Math.max(0.05, roundTo(freshYeastGrams / 3, 2))

  return {
    totalDoughWeight,
    flourGrams,
    waterGrams,
    saltGrams,
    oilGrams,
    freshYeastGrams,
    dryYeastGrams,
    freshYeastPerKg,
  }
}

export function TegliaRomanaCalculator({
  onSaveRecipe,
  onOpenRecipes,
}: TegliaRomanaCalculatorProps) {
  const [trays, setTrays] = useState(1)
  const [doughWeightPerTray, setDoughWeightPerTray] = useState(600)
  const [hydration, setHydration] = useState(70)
  const [maturationHours, setMaturationHours] = useState<MaturationHours>(48)
  const [saltPerKg, setSaltPerKg] = useState(25)
  const [oilPerKg, setOilPerKg] = useState(20)
  const [yeastType, setYeastType] = useState<'fresh' | 'dry'>('fresh')
  const [isNutritionOpen, setIsNutritionOpen] = useState(false)

  const [isSaving, setIsSaving] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)

  const results = useMemo(
    () =>
      calculateTegliaFromPackage({
        trays,
        doughWeightPerTray,
        hydration,
        maturationHours,
        saltPerKg,
        oilPerKg,
      }),
    [trays, doughWeightPerTray, hydration, maturationHours, saltPerKg, oilPerKg],
  )

  const activeYeastAmount =
    yeastType === 'fresh' ? results.freshYeastGrams : results.dryYeastGrams
  const activePanPreset = PAN_PRESETS.find((p) => p.weightGrams === doughWeightPerTray)

  const handleSaveToRecipes = async () => {
    setIsSaving(true)
    setSaveSuccess(false)

    try {
      const yeastLabel = yeastType === 'fresh' ? 'Drożdże świeże' : 'Drożdże instant (suche)'
      const trayLabel = trays === 1 ? 'blacha' : trays < 5 ? 'blachy' : 'blach'
      const recipeTitle = `Teglia alla Romana (${trays} ${trayLabel} × ${doughWeightPerTray}g, ${maturationHours}h)`
      const recipeDescription = `Proporcje wg opakowania mieszanki (białko 13g/100g): hydratacja ${hydration}%, dojrzewanie ${maturationHours}h w 4–6°C${maturationHours === 48 ? ' (szczyt fermentacji)' : ''}, drożdże świeże ${results.freshYeastPerKg}g/kg.`

      const ingredients = [
        {
          name: 'Mieszanka / mąka do Teglia alla Romana (13g białka)',
          amount: results.flourGrams,
          unit: 'g',
          category: 'Suche',
        },
        { name: 'Woda (chłodna)', amount: results.waterGrams, unit: 'ml', category: 'Mokre' },
        { name: yeastLabel, amount: activeYeastAmount, unit: 'g', category: 'Drożdże' },
        ...(results.saltGrams > 0
          ? [{ name: 'Sól drobna', amount: results.saltGrams, unit: 'g', category: 'Przyprawy' }]
          : []),
        ...(results.oilGrams > 0
          ? [
              {
                name: 'Oliwa z oliwek z pierwszego tłoczenia',
                amount: results.oilGrams,
                unit: 'g',
                category: 'Mokre',
              },
            ]
          : []),
      ]

      const steps = [
        {
          step_number: 1,
          instruction: `Rozpuść ${activeYeastAmount}g drożdży w większej części chłodnej wody (${Math.round(results.waterGrams * 0.8)} ml). Wsyp całą mieszankę (${results.flourGrams}g) i zacznij wyrabiać, stopniowo dolewając resztę wody (${Math.round(results.waterGrams * 0.2)} ml).`,
          step_ingredients: [
            { name: 'Mieszanka / mąka', amount: results.flourGrams, unit: 'g' },
            { name: 'Woda', amount: results.waterGrams, unit: 'ml' },
            { name: yeastLabel, amount: activeYeastAmount, unit: 'g' },
          ],
          timer_seconds: 600,
          tip: 'Docelowa temperatura ciasta na koniec wyrabiania: 23–25°C.',
        },
        ...(results.saltGrams > 0 || results.oilGrams > 0
          ? [
              {
                step_number: 2,
                instruction: `Dodaj${results.saltGrams > 0 ? ` sól (${results.saltGrams}g)` : ''}${results.saltGrams > 0 && results.oilGrams > 0 ? ' oraz' : ''}${results.oilGrams > 0 ? ` oliwę z oliwek (${results.oilGrams}g)` : ''}. Wyrabiaj do uzyskania gładkiego, dobrze rozwiniętego ciasta o temperaturze końcowej 23–25°C.`,
                step_ingredients: [
                  ...(results.saltGrams > 0 ? [{ name: 'Sól drobna', amount: results.saltGrams, unit: 'g' }] : []),
                  ...(results.oilGrams > 0 ? [{ name: 'Oliwa z oliwek', amount: results.oilGrams, unit: 'g' }] : []),
                ],
                timer_seconds: 300,
                tip: 'Mieszanka zawiera jedynie 0,004g soli na 100g, więc sól trzeba dodać samodzielnie.',
              },
            ]
          : []),
        {
          step_number: results.saltGrams > 0 || results.oilGrams > 0 ? 3 : 2,
          instruction: 'Przykryj ciasto i zostaw do odpoczynku w masie (bulk) na minimum 40 minut w temperaturze 20°C.',
          step_ingredients: [],
          timer_seconds: 2400,
          tip: 'Po 20 minutach możesz wykonać jedno delikatne składanie, aby wzmocnić strukturę ciasta.',
        },
        {
          step_number: results.saltGrams > 0 || results.oilGrams > 0 ? 4 : 3,
          instruction: `Przełóż ciasto do szczelnego, lekko naoliwionego pojemnika i wstaw do lodówki (4–6°C) na ${maturationHours} godzin dojrzewania.`,
          step_ingredients: [],
          timer_seconds: maturationHours * 3600,
          tip: 'Wg opakowania pełne dojrzewanie trwa 24–72h, a szczyt jakości przypada na 48h w 4–6°C.',
        },
        {
          step_number: results.saltGrams > 0 || results.oilGrams > 0 ? 5 : 4,
          instruction: `Podziel ciasto na ${trays} ${trayLabel} po ${doughWeightPerTray}g, uformuj kulki (panetti) i zostaw do wyrośnięcia na minimum 3 godziny w temperaturze 20°C.`,
          step_ingredients: [],
          timer_seconds: 10800,
          tip: 'Przed rozciąganiem ciasto powinno być miękkie, napowietrzone i mieć temperaturę pokojową.',
        },
        {
          step_number: results.saltGrams > 0 || results.oilGrams > 0 ? 6 : 5,
          instruction: 'Delikatnie rozprowadź ciasto na naoliwionej blasze, nie wygniatając pęcherzyków powietrza. Piecz w temperaturze 380–400°C (wg opakowania) lub na maksimum domowego piekarnika z kamieniem/stalą.',
          step_ingredients: [],
          timer_seconds: 480,
          tip: 'W piecu 380–400°C wypiek jest błyskawiczny; w domowym piekarniku (250–275°C) podpiecz najpierw sam spód z sosem, potem dodaj dodatki.',
        },
      ]

      const payload: RecipeInsert = {
        title: recipeTitle,
        description: recipeDescription,
        category: 'Pizza',
        tags: ['Pizza', 'Teglia Romana', `${hydration}% hydratacja`, `${maturationHours}h`],
        servings: trays,
        prep_time_minutes: 40,
        cook_time_minutes: 10,
        ingredients,
        steps,
        source_platform: 'manual',
      }

      await onSaveRecipe(payload)
      setSaveSuccess(true)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Nagłówek podkalkulatora z informacją o opakowaniu */}
      <GlassCard variant="default" padding="md" className="border-amber-500/25">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold tracking-wide text-amber-800 uppercase dark:text-amber-300">
                Wg opakowania
              </span>
              <span className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                13g białka / 100g
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-bold text-stone-900 dark:text-stone-50">
              Pizza in Teglia alla Romana
            </h2>
            <p className="text-xs text-stone-600 dark:text-stone-300">
              Dedykowany kalkulator oparty na zaleceniach producenta: min. 70% hydratacji, drożdże świeże 2 / 1,5 / 1 g/kg dla 24 / 48 / 72 h.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsNutritionOpen(true)}
            aria-label="Wartości odżywcze mieszanki z opakowania"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-stone-900/10 bg-white/60 text-stone-600 transition-colors hover:bg-amber-500/15 hover:text-amber-800 dark:border-white/10 dark:bg-zinc-900/60 dark:text-stone-300 dark:hover:text-amber-300"
          >
            <Info className="size-4" aria-hidden="true" />
          </button>
        </div>
      </GlassCard>

      {/* Parametry */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Karta 1: Blachy i waga */}
        <GlassCard variant="default" padding="md" className="space-y-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-stone-900 dark:text-stone-100">
            <span>🍞</span> Blachy i masa ciasta
          </h3>

          {/* Liczba blach */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium">
              <label htmlFor="teglia-trays" className="text-stone-600 dark:text-stone-300">
                Liczba blach / porcji
              </label>
              <span className="font-bold text-amber-700 tabular-nums dark:text-amber-300">
                {trays} {trays === 1 ? 'blacha' : trays < 5 ? 'blachy' : 'blach'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <GlassButton
                type="button"
                variant="secondary"
                size="sm"
                aria-label="Odejmij blachę"
                disabled={trays <= 1}
                onClick={() => setTrays((prev) => Math.max(1, prev - 1))}
                className="size-9 shrink-0 px-0"
              >
                <Minus className="size-3.5" />
              </GlassButton>
              <input
                id="teglia-trays"
                type="range"
                min={1}
                max={10}
                step={1}
                value={trays}
                onChange={(e) => setTrays(Number(e.target.value))}
                className="w-full cursor-pointer accent-amber-500"
              />
              <GlassButton
                type="button"
                variant="secondary"
                size="sm"
                aria-label="Dodaj blachę"
                onClick={() => setTrays((prev) => Math.min(10, prev + 1))}
                className="size-9 shrink-0 px-0"
              >
                <Plus className="size-3.5" />
              </GlassButton>
            </div>
          </div>

          {/* Format blachy */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-stone-600 dark:text-stone-300">
              Format blachy
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {PAN_PRESETS.map((pan) => {
                const isActive = doughWeightPerTray === pan.weightGrams
                return (
                  <button
                    key={pan.id}
                    type="button"
                    onClick={() => setDoughWeightPerTray(pan.weightGrams)}
                    className={cn(
                      'cursor-pointer rounded-xl border px-2 py-1.5 text-center transition-all',
                      isActive
                        ? 'border-amber-500/60 bg-amber-500/20 text-amber-950 dark:border-amber-400/50 dark:text-amber-200'
                        : 'border-stone-900/10 bg-white/50 text-stone-700 hover:bg-white/80 dark:border-white/10 dark:bg-zinc-900/50 dark:text-stone-300',
                    )}
                  >
                    <div className="text-[11px] font-bold">{pan.dimensions}</div>
                    <div className="text-[10px] opacity-75 tabular-nums">{pan.weightGrams} g</div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Waga porcji */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium">
              <label htmlFor="teglia-weight" className="text-stone-600 dark:text-stone-300">
                Waga na blachę
              </label>
              <span className="font-bold text-amber-700 tabular-nums dark:text-amber-300">
                {doughWeightPerTray} g
              </span>
            </div>
            <input
              id="teglia-weight"
              type="range"
              min={300}
              max={1200}
              step={25}
              value={doughWeightPerTray}
              onChange={(e) => setDoughWeightPerTray(Number(e.target.value))}
              className="w-full cursor-pointer accent-amber-500"
            />
          </div>

          <div className="flex items-center justify-between border-t border-stone-200/60 pt-2 text-xs dark:border-white/10">
            <span className="text-stone-500">
              Łączna masa ciasta{activePanPreset ? ` (${activePanPreset.label})` : ''}:
            </span>
            <span className="font-black text-stone-900 tabular-nums dark:text-stone-50">
              {results.totalDoughWeight} g
            </span>
          </div>
        </GlassCard>

        {/* Karta 2: Hydratacja, sól, oliwa */}
        <GlassCard variant="default" padding="md" className="space-y-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-stone-900 dark:text-stone-100">
            <span>💧</span> Proporcje ciasta
          </h3>

          {/* Hydratacja (min 70% wg opakowania) */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium">
              <label htmlFor="teglia-hydration" className="text-stone-600 dark:text-stone-300">
                Hydratacja (min. 70%)
              </label>
              <span className="font-bold text-sky-700 tabular-nums dark:text-sky-300">
                {hydration}%
              </span>
            </div>
            <input
              id="teglia-hydration"
              type="range"
              min={70}
              max={85}
              step={1}
              value={hydration}
              onChange={(e) => setHydration(Number(e.target.value))}
              className="w-full cursor-pointer accent-sky-500"
            />
            <div className="flex justify-between text-[10px] text-stone-500">
              <span>70% (700g/kg · min)</span>
              <span>78%</span>
              <span>85% (wysoka)</span>
            </div>
          </div>

          {/* Sól */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium">
              <label htmlFor="teglia-salt" className="text-stone-600 dark:text-stone-300">
                Sól na 1 kg mieszanki
              </label>
              <span className="font-bold text-stone-700 tabular-nums dark:text-stone-300">
                {saltPerKg} g/kg
              </span>
            </div>
            <input
              id="teglia-salt"
              type="range"
              min={0}
              max={35}
              step={1}
              value={saltPerKg}
              onChange={(e) => setSaltPerKg(Number(e.target.value))}
              className="w-full cursor-pointer accent-stone-500"
            />
            <p className="text-[10px] text-stone-500">
              Mieszanka ma śladową ilość soli (0,004 g/100 g) — sól dodajemy osobno.
            </p>
          </div>

          {/* Oliwa */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium">
              <label htmlFor="teglia-oil" className="text-stone-600 dark:text-stone-300">
                Oliwa na 1 kg mieszanki
              </label>
              <span className="font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                {oilPerKg} g/kg
              </span>
            </div>
            <input
              id="teglia-oil"
              type="range"
              min={0}
              max={40}
              step={2}
              value={oilPerKg}
              onChange={(e) => setOilPerKg(Number(e.target.value))}
              className="w-full cursor-pointer accent-emerald-500"
            />
            <div className="flex justify-between text-[10px] text-stone-500">
              <span>0g (bez oliwy)</span>
              <span>20g (zalecane)</span>
              <span>40g</span>
            </div>
          </div>
        </GlassCard>

        {/* Karta 3: Dojrzewanie i drożdże wg opakowania */}
        <GlassCard variant="default" padding="md" className="space-y-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-stone-900 dark:text-stone-100">
            <span>⏱️</span> Dojrzewanie (4–6°C)
          </h3>

          <div className="space-y-2">
            {MATURATION_OPTIONS.map((opt) => {
              const isSelected = maturationHours === opt.hours
              return (
                <button
                  key={opt.hours}
                  type="button"
                  onClick={() => setMaturationHours(opt.hours)}
                  aria-pressed={isSelected}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between rounded-2xl border px-3 py-2.5 text-left transition-all',
                    isSelected
                      ? 'border-amber-500/60 bg-amber-500/18 text-stone-900 shadow-xs dark:border-amber-400/50 dark:text-stone-50'
                      : 'border-stone-900/10 bg-white/50 text-stone-700 hover:bg-white/80 dark:border-white/10 dark:bg-zinc-900/50 dark:text-stone-300',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold tabular-nums">{opt.hours} h</span>
                    {opt.badge && (
                      <span className="rounded-full bg-amber-500/25 px-2 py-0.5 text-[10px] font-bold text-amber-900 uppercase dark:text-amber-200">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-amber-800 dark:text-amber-300">
                    {opt.yeastPerKg} g / kg
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex items-center justify-between border-t border-stone-200/60 pt-2 text-xs dark:border-white/10">
            <span className="font-medium text-stone-600 dark:text-stone-400">Rodzaj drożdży:</span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setYeastType('fresh')}
                className={cn(
                  'cursor-pointer rounded-lg px-2 py-1 text-xs font-semibold transition-all',
                  yeastType === 'fresh'
                    ? 'bg-amber-500 text-white shadow-sm dark:text-stone-950'
                    : 'bg-stone-200/60 text-stone-700 dark:bg-stone-800 dark:text-stone-300',
                )}
              >
                Świeże
              </button>
              <button
                type="button"
                onClick={() => setYeastType('dry')}
                className={cn(
                  'cursor-pointer rounded-lg px-2 py-1 text-xs font-semibold transition-all',
                  yeastType === 'dry'
                    ? 'bg-amber-500 text-white shadow-sm dark:text-stone-950'
                    : 'bg-stone-200/60 text-stone-700 dark:bg-stone-800 dark:text-stone-300',
                )}
              >
                Suche (instant)
              </button>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* Wyniki obliczeń */}
      <GlassCard variant="elevated" padding="lg" className="border-amber-500/30">
        <div className="border-b border-stone-200/60 pb-4 dark:border-white/10">
          <span className="text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
            Teglia alla Romana · {trays} {trays === 1 ? 'blacha' : trays < 5 ? 'blachy' : 'blach'} ({results.totalDoughWeight}g ciasta)
          </span>
          <h3 className="mt-0.5 text-lg font-bold text-stone-900 dark:text-stone-50">
            Składniki do odmierzenia (wg opakowania)
          </h3>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="flex flex-col rounded-2xl border border-stone-200/50 bg-white/60 p-3 dark:border-white/10 dark:bg-stone-800/60">
            <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">🌾 Mieszanka (100%)</span>
            <span className="mt-1 text-2xl font-black text-stone-900 tabular-nums dark:text-stone-50">
              {results.flourGrams} g
            </span>
            <span className="text-[11px] text-stone-500">białko 13g/100g</span>
          </div>

          <div className="flex flex-col rounded-2xl border border-stone-200/50 bg-white/60 p-3 dark:border-white/10 dark:bg-stone-800/60">
            <span className="text-xs font-semibold text-sky-600 dark:text-sky-400">💧 Woda ({hydration}%)</span>
            <span className="mt-1 text-2xl font-black text-sky-600 tabular-nums dark:text-sky-400">
              {results.waterGrams} ml
            </span>
            <span className="text-[11px] text-stone-500">min. 700g / 1 kg</span>
          </div>

          <div className="flex flex-col rounded-2xl border border-stone-200/50 bg-white/60 p-3 dark:border-white/10 dark:bg-stone-800/60">
            <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
              🍞 {yeastType === 'fresh' ? 'Drożdże świeże' : 'Drożdże instant'}
            </span>
            <span className="mt-1 text-2xl font-black text-amber-700 tabular-nums dark:text-amber-400">
              {activeYeastAmount} g
            </span>
            <span className="text-[11px] text-stone-500">
              {results.freshYeastPerKg} g świeżych / kg
            </span>
          </div>

          <div className="flex flex-col rounded-2xl border border-stone-200/50 bg-white/60 p-3 dark:border-white/10 dark:bg-stone-800/60">
            <span className="text-xs font-semibold text-stone-500 dark:text-stone-400">🧂 Sól</span>
            <span className="mt-1 text-2xl font-black text-stone-900 tabular-nums dark:text-stone-50">
              {results.saltGrams} g
            </span>
            <span className="text-[11px] text-stone-500">({saltPerKg} g/kg)</span>
          </div>

          <div className="flex flex-col rounded-2xl border border-stone-200/50 bg-white/60 p-3 dark:border-white/10 dark:bg-stone-800/60">
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">🫒 Oliwa</span>
            <span className="mt-1 text-2xl font-black text-emerald-600 tabular-nums dark:text-emerald-400">
              {results.oilGrams} g
            </span>
            <span className="text-[11px] text-stone-500">
              {results.oilGrams === 0 ? 'Bez oliwy' : `(${oilPerKg} g/kg)`}
            </span>
          </div>
        </div>

        {/* Przycisk zapisu */}
        <div className="mt-5 flex flex-col gap-3">
          <GlassButton
            type="button"
            variant="primary"
            size="md"
            fullWidth
            isLoading={isSaving}
            leftIcon={<ChefHat className="size-4" />}
            onClick={() => void handleSaveToRecipes()}
          >
            {saveSuccess ? 'Zapisano przepis!' : 'Dodaj przepis'}
          </GlassButton>

          {saveSuccess && (
            <div className="flex flex-col justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/15 p-3 text-sm text-emerald-900 sm:flex-row sm:items-center dark:text-emerald-200">
              <div className="flex items-center gap-2">
                <Check className="size-4.5 shrink-0 text-emerald-600" />
                <span>Przepis Teglia alla Romana został zapisany!</span>
              </div>
              {onOpenRecipes && (
                <button
                  type="button"
                  onClick={onOpenRecipes}
                  className="cursor-pointer self-start text-xs font-bold text-emerald-800 underline hover:no-underline sm:self-auto dark:text-emerald-300"
                >
                  Zobacz zapisane pizze &rarr;
                </button>
              )}
            </div>
          )}
        </div>
      </GlassCard>

      {/* Harmonogram wg opakowania */}
      <GlassCard variant="default" padding="md" className="space-y-3">
        <h3 className="text-xs font-bold tracking-wider text-amber-800 uppercase dark:text-amber-300">
          Zalecenia z opakowania (Suggerimenti d&apos;uso)
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex items-start gap-2.5 rounded-2xl border border-stone-900/10 bg-white/50 p-3 dark:border-white/10 dark:bg-zinc-900/40">
            <Thermometer className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div className="text-xs">
              <p className="font-bold text-stone-900 dark:text-stone-50">Temp. końcowa ciasta</p>
              <p className="text-stone-600 dark:text-stone-300">23–25°C po wyrobieniu</p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-2xl border border-stone-900/10 bg-white/50 p-3 dark:border-white/10 dark:bg-zinc-900/40">
            <Clock className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="text-xs">
              <p className="font-bold text-stone-900 dark:text-stone-50">Odpoczynek w masie</p>
              <p className="text-stone-600 dark:text-stone-300">Min. 40 min w 20°C</p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-2xl border border-stone-900/10 bg-white/50 p-3 dark:border-white/10 dark:bg-zinc-900/40">
            <Snowflake className="mt-0.5 size-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <div className="text-xs">
              <p className="font-bold text-stone-900 dark:text-stone-50">Maturacja w chłodzie</p>
              <p className="text-stone-600 dark:text-stone-300">24–72 h (szczyt 48 h) w 4–6°C</p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-2xl border border-stone-900/10 bg-white/50 p-3 dark:border-white/10 dark:bg-zinc-900/40">
            <Clock className="mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <div className="text-xs">
              <p className="font-bold text-stone-900 dark:text-stone-50">Garowanie w kulkach</p>
              <p className="text-stone-600 dark:text-stone-300">Min. 3 h w 20°C (panetti)</p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-2xl border border-stone-900/10 bg-white/50 p-3 sm:col-span-2 lg:col-span-2 dark:border-white/10 dark:bg-zinc-900/40">
            <Flame className="mt-0.5 size-4 shrink-0 text-orange-600 dark:text-orange-400" />
            <div className="text-xs">
              <p className="font-bold text-stone-900 dark:text-stone-50">Wypiek</p>
              <p className="text-stone-600 dark:text-stone-300">
                380–400°C (wg opakowania). W domowym piekarniku nagrzej kamień/stal na maksimum (250–275°C).
              </p>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* Modal z wartościami odżywczymi z opakowania */}
      <GlassModal
        isOpen={isNutritionOpen}
        onClose={() => setIsNutritionOpen(false)}
        title="Wartości odżywcze mieszanki"
        subtitle="Średnie wartości na 100 g produktu (z opakowania)"
        size="sm"
      >
        <div className="divide-y divide-stone-900/10 text-sm dark:divide-white/10">
          {NUTRITION_PER_100G.map((row) => (
            <div key={row.label} className="flex items-center justify-between py-2">
              <span className="text-stone-600 dark:text-stone-300">{row.label}</span>
              <span className="font-semibold text-stone-900 tabular-nums dark:text-stone-50">
                {row.value}
              </span>
            </div>
          ))}
        </div>
      </GlassModal>
    </div>
  )
}
