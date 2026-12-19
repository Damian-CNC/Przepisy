import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion'
import {
  AlertCircle,
  ArrowLeft,
  ChefHat,
  Clock,
  ExternalLink,
  Flame,
  Globe,
  Heart,
  ImagePlus,
  Lightbulb,
  Link2,
  Minus,
  Pencil,
  Play,
  Plus,
  Settings,
  Timer,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import {
  extractLinkedRecipes,
  extractRecipeTip,
  formatScaledAmount,
  groupIngredientsBySection,
  toSafeHttpUrl,
} from '../../lib/recipesApi'
import type { RecipeRow, RecipeUpdate } from '../../lib/supabase'
import { GlassButton, GlassCard, GlassModal, GlassPill, cn } from '../ui'
import { LinkedRecipesModal } from './LinkedRecipesModal'
import { RecipeEditModal } from './RecipeEditModal'
import { RecipePhotoPickerModal } from './RecipePhotoPickerModal'
import { RecipeVoiceEditor } from './RecipeVoiceEditor'
import { formatTimerLabel, getSourceMeta } from './recipeMeta'
import { useWakeLock } from '../../hooks/useWakeLock'

export interface RecipeDetailViewProps {
  recipe: RecipeRow
  allRecipes: RecipeRow[]
  onBack: () => void
  onSelectRecipe?: (id: string) => void
  hasPreviousRecipe?: boolean
  onToggleFavorite: (id: string) => void | Promise<unknown>
  onUpdatePhoto: (id: string, file: File) => Promise<RecipeRow>
  onUpdateRecipe: (id: string, payload: RecipeUpdate) => Promise<RecipeRow>
  onRemoveRecipe: (id: string) => Promise<void>
  onStartCooking: (recipe: RecipeRow, targetServings: number) => void
}

function supportsCssScrollDrivenParallax(): boolean {
  if (typeof window === 'undefined' || !window.CSS?.supports) return false
  return window.CSS.supports('(animation-timeline: view()) and (animation-range: entry)')
}

/**
 * Widok szczegółów przepisu z paralaksą zdjęcia, podmianą okładki, przelicznikiem porcji i CTA do gotowania.
 */
export function RecipeDetailView({
  recipe,
  allRecipes,
  onBack,
  onSelectRecipe,
  hasPreviousRecipe = false,
  onToggleFavorite,
  onUpdatePhoto,
  onUpdateRecipe,
  onRemoveRecipe,
  onStartCooking,
}: RecipeDetailViewProps) {
  useWakeLock(true)

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [recipe.id])

  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : []
  const steps = Array.isArray(recipe.steps) ? recipe.steps : []

  const baseServings = recipe.servings && recipe.servings > 0 ? recipe.servings : 2
  const [targetServings, setTargetServings] = useState<number>(baseServings)
  const [isUpdatingPhoto, setIsUpdatingPhoto] = useState(false)
  const [isPhotoOptionsOpen, setIsPhotoOptionsOpen] = useState(false)
  const [isPhotoPickerOpen, setIsPhotoPickerOpen] = useState(false)
  const [photoPickerNotice, setPhotoPickerNotice] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [isVoiceEditorOpen, setIsVoiceEditorOpen] = useState(false)
  const [isLinkedModalOpen, setIsLinkedModalOpen] = useState(false)
  const [isEditMode, setIsEditMode] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)

  const linkedRecipes = extractLinkedRecipes(recipe)
  const recipeTip = extractRecipeTip(recipe)

  const photoInputRef = useRef<HTMLInputElement>(null)
  const heroWrapperRef = useRef<HTMLDivElement>(null)

  const prefersReducedMotion = useReducedMotion()
  const cssParallaxSupported = supportsCssScrollDrivenParallax()

  // Lekki fallback paralaksy w Framer Motion dla przeglądarek bez CSS scroll-driven animations
  const { scrollYProgress } = useScroll({
    target: heroWrapperRef,
    offset: ['start start', 'end start'],
  })
  const fallbackY = useTransform(scrollYProgress, [0, 1], [0, 44])
  const fallbackScale = useTransform(scrollYProgress, [0, 1], [1, 1.07])
  const useMotionFallback = !cssParallaxSupported && !prefersReducedMotion

  const prepMinutes =
    typeof recipe.prep_time_minutes === 'number' ? Math.max(0, recipe.prep_time_minutes) : 0
  const cookMinutes =
    typeof recipe.cook_time_minutes === 'number' ? Math.max(0, recipe.cook_time_minutes) : 0
  const totalMinutes = prepMinutes + cookMinutes
  const isFavorite = Boolean(recipe.is_favorite)
  const { label: sourceLabel, Icon: SourceIcon } = getSourceMeta(recipe.source_platform)
  const safeSourceUrl = toSafeHttpUrl(recipe.source_url)

  const handlePhotoSelect = async (file: File | undefined) => {
    if (!file || isUpdatingPhoto) return
    setPhotoError(null)
    setIsUpdatingPhoto(true)
    try {
      await onUpdatePhoto(recipe.id, file)
    } catch (err) {
      setPhotoError(
        err instanceof Error && err.message
          ? err.message
          : 'Nie udało się zaktualizować zdjęcia potrawy.',
      )
    } finally {
      setIsUpdatingPhoto(false)
    }
  }

  const handleOpenPhotoSearch = () => {
    setIsPhotoOptionsOpen(false)
    setPhotoPickerNotice(null)
    setIsPhotoPickerOpen(true)
  }

  const handleConfirmDelete = async () => {
    if (isDeleting) return
    setDeleteError(null)
    setIsDeleting(true)
    try {
      await onRemoveRecipe(recipe.id)
      setIsDeleteModalOpen(false)
      onBack()
    } catch (err) {
      setDeleteError(
        err instanceof Error && err.message
          ? err.message
          : 'Nie udało się usunąć przepisu.',
      )
    } finally {
      setIsDeleting(false)
    }
  }

  const handleApplyVoiceChanges = async (id: string, updatedFields: RecipeUpdate) => {
    const updated = await onUpdateRecipe(id, updatedFields)
    if (
      typeof updated.servings === 'number' &&
      updated.servings > 0 &&
      updated.servings !== recipe.servings
    ) {
      setTargetServings(updated.servings)
    }
    return updated
  }

  // Gest cofania od lewej krawędzi (działa również w aplikacji PWA na ekranie głównym iPhone)
  const edgeSwipeRef = useRef<{ startX: number; startY: number; active: boolean }>({
    startX: 0,
    startY: 0,
    active: false,
  })
  const [swipeOffsetX, setSwipeOffsetX] = useState(0)

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return
    const touch = e.touches[0]
    if (touch.clientX <= 36) {
      edgeSwipeRef.current = { startX: touch.clientX, startY: touch.clientY, active: true }
    } else {
      edgeSwipeRef.current.active = false
    }
  }

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!edgeSwipeRef.current.active || e.touches.length !== 1) return
    const deltaX = e.touches[0].clientX - edgeSwipeRef.current.startX
    const deltaY = e.touches[0].clientY - edgeSwipeRef.current.startY
    if (Math.abs(deltaY) > Math.abs(deltaX) && deltaX < 18) {
      edgeSwipeRef.current.active = false
      setSwipeOffsetX(0)
      return
    }
    if (deltaX > 8) {
      setSwipeOffsetX(Math.min(96, deltaX * 0.45))
    }
  }

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!edgeSwipeRef.current.active) return
    edgeSwipeRef.current.active = false
    const touch = e.changedTouches[0]
    const deltaX = touch ? touch.clientX - edgeSwipeRef.current.startX : 0
    const deltaY = touch ? touch.clientY - edgeSwipeRef.current.startY : 0
    setSwipeOffsetX(0)
    if (deltaX > 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
      onBack()
    }
  }

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      style={
        swipeOffsetX > 0
          ? { transform: `translate3d(${swipeOffsetX}px, 0, 0)`, transition: 'none' }
          : { transition: 'transform 200ms ease-out' }
      }
      className="relative"
    >
      {/* Zdjęcie nagłówkowe z paralaksą i płynnym zanikaniem w kolorze tła */}
      <div
        ref={heroWrapperRef}
        className="recipe-hero-parallax-wrapper relative h-[min(52dvh,25rem)] min-h-72 w-full overflow-clip bg-gradient-to-br from-amber-200/85 via-orange-200/75 to-emerald-200/75 dark:from-amber-950/85 dark:via-stone-900 dark:to-emerald-950/80"
        style={{
          WebkitMaskImage: 'linear-gradient(to bottom, #000 58%, transparent 100%)',
          maskImage: 'linear-gradient(to bottom, #000 58%, transparent 100%)',
        }}
      >
        <motion.div
          style={useMotionFallback ? { y: fallbackY, scale: fallbackScale } : undefined}
          className={cn(
            'h-full w-full',
            cssParallaxSupported ? 'recipe-hero-parallax-media' : undefined,
          )}
        >
          {recipe.image_url ? (
            <img
              src={recipe.image_url}
              alt={recipe.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <ChefHat
                className="size-24 text-amber-900/30 dark:text-amber-300/25"
                aria-hidden="true"
              />
            </div>
          )}
        </motion.div>

        {/* Subtelny górny cień dla czytelności przycisków nawigacyjnych */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/40 to-transparent"
          aria-hidden="true"
        />

        {/* Płynny gradient w kolorze tła aplikacji stapiający dół zdjęcia z resztą strony */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-32"
          style={{
            background:
              'linear-gradient(to bottom, transparent 0%, color-mix(in srgb, var(--canvas-bg) 55%, transparent) 60%, var(--canvas-bg) 100%)',
          }}
          aria-hidden="true"
        />

        {/* Pasek górnych akcji na zdjęciu (grupowana kapsuła Liquid Glass wzorowana na GlassEffectContainer) */}
        <div className="absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-4xl items-center justify-between gap-2 px-4 pt-[calc(env(safe-area-inset-top,0px)+1rem)] sm:px-6">
          {/* Sama strzałka powrotna bez opisu */}
          <button
            type="button"
            aria-label={hasPreviousRecipe ? 'Wróć do poprzedniego przepisu' : 'Wróć do listy przepisów'}
            onClick={onBack}
            className={cn(
              'liquid-glass-dark inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-white',
              'transition-transform duration-150 active:scale-95',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400',
            )}
          >
            <ArrowLeft className="size-5" aria-hidden="true" />
          </button>

          <div className="liquid-glass-dark flex shrink-0 items-center gap-1 rounded-full p-1">
            {/* Serduszko (Ulubione) */}
            <motion.button
              type="button"
              aria-label={isFavorite ? 'Usuń z ulubionych' : 'Dodaj do ulubionych'}
              aria-pressed={isFavorite}
              onClick={() => {
                void onToggleFavorite(recipe.id)
              }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.85 }}
              transition={{ type: 'spring', stiffness: 520, damping: 24 }}
              className={cn(
                'inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-white',
                'transition-colors hover:bg-white/15',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400',
              )}
            >
              <Heart
                className={cn(
                  'size-5 transition-colors',
                  isFavorite ? 'fill-rose-500 text-rose-500' : 'text-white',
                )}
                aria-hidden="true"
              />
            </motion.button>

            {/* Zębatka — przełącznik Trybu Edycji */}
            <button
              type="button"
              aria-label={isEditMode ? 'Wyłącz tryb edycji' : 'Włącz tryb edycji'}
              aria-pressed={isEditMode}
              onClick={() => setIsEditMode((prev) => !prev)}
              className={cn(
                'inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full',
                'transition-all duration-150 active:scale-95',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400',
                isEditMode
                  ? 'bg-amber-500 text-zinc-950 shadow-md shadow-amber-500/30'
                  : 'text-white hover:bg-white/15',
              )}
            >
              <Settings className="size-5" aria-hidden="true" />
            </button>

            {/* Kosz — szybkie usuwanie przepisu (z potwierdzeniem w modalu) */}
            <button
              type="button"
              aria-label="Usuń przepis"
              onClick={() => {
                setDeleteError(null)
                setIsDeleteModalOpen(true)
              }}
              className={cn(
                'inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-white',
                'transition-all duration-150 hover:bg-rose-500/30 hover:text-rose-200 active:scale-95',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400',
              )}
            >
              <Trash2 className="size-4.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Ukryty input do wyboru pliku okładki */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0]
          void handlePhotoSelect(file)
          e.target.value = ''
        }}
      />

      {/* Główna treść szczegółów */}
      <main className="relative z-10 mx-auto -mt-12 flex w-full max-w-4xl flex-col gap-5 px-4 pb-24 sm:px-6">
        {/* Tytuł i metadane na płynnym przejściu pod zdjęciem */}
        <header className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {recipe.category && (
              <span className="rounded-full border border-amber-500/35 bg-amber-500/90 px-3 py-1 text-xs font-semibold tracking-wide text-zinc-950 uppercase shadow-xs">
                {recipe.category}
              </span>
            )}
            {safeSourceUrl ? (
              <a
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Otwórz źródło przepisu"
                className="inline-flex rounded-full transition-transform hover:scale-[1.03] active:scale-95"
              >
                <GlassPill
                  variant="tag"
                  size="sm"
                  className="cursor-pointer hover:border-amber-500/45"
                  leftIcon={<SourceIcon className="size-3.5 text-amber-700 dark:text-amber-300" aria-hidden="true" />}
                  rightIcon={<ExternalLink className="size-3 text-amber-700/80 dark:text-amber-300/80" aria-hidden="true" />}
                >
                  {sourceLabel}
                </GlassPill>
              </a>
            ) : (
              <GlassPill
                variant="tag"
                size="sm"
                leftIcon={<SourceIcon className="size-3.5 text-amber-700 dark:text-amber-300" aria-hidden="true" />}
              >
                {sourceLabel}
              </GlassPill>
            )}
            {totalMinutes > 0 && (
              <GlassPill
                variant="tag"
                size="sm"
                leftIcon={<Clock className="size-3.5 text-amber-700 dark:text-amber-300" aria-hidden="true" />}
              >
                <span className="tabular-nums">{totalMinutes} min</span>
              </GlassPill>
            )}
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-4xl dark:text-stone-50">
            {recipe.title}
          </h1>

          {/* Powiązane przepisy pod nazwą przepisu */}
          {linkedRecipes.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="text-xs font-medium text-stone-600 dark:text-stone-400">Pasuje do:</span>
              {linkedRecipes.map((linked) => {
                const target = allRecipes.find((r) => r.id === linked.recipe_id)
                const displayTitle = target?.title || linked.label || 'Powiązany przepis'
                const cleanedLabel = linked.label ? linked.label.replace(/:+\s*$/, '').trim() : ''
                const displayLabel = cleanedLabel ? `${cleanedLabel}: ` : ''
                return (
                  <button
                    key={linked.recipe_id}
                    type="button"
                    onClick={() => onSelectRecipe?.(linked.recipe_id)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/12 px-3 py-1 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-500/25 active:scale-95 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300"
                  >
                    <Link2 className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                    <span className="max-w-[220px] truncate">
                      {displayLabel}{displayTitle}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </header>
        {/* Panel Trybu Edycji pod Zębatką (Punkt 7, 8, 12) */}
        {isEditMode && (
          <section
            aria-label="Tryb edycji przepisu"
            className="space-y-4 rounded-3xl border border-amber-500/40 bg-amber-500/10 p-4 backdrop-blur-xl dark:border-amber-400/30 dark:bg-amber-500/10"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-300">
                <Settings className="size-4" />
                <span>Tryb edycji przepisu</span>
              </div>
              <button
                type="button"
                onClick={() => setIsEditMode(false)}
                className="cursor-pointer text-xs font-medium text-stone-600 underline hover:text-stone-900 dark:text-stone-300 dark:hover:text-white"
              >
                Zakończ edycję
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {/* Przycisk Edytuj z AI przeniesiony do Trybu Edycji (Punkt 12) */}
              <GlassButton
                type="button"
                variant="primary"
                size="md"
                leftIcon={<ChefHat className="size-4 shrink-0" />}
                onClick={() => setIsVoiceEditorOpen(true)}
              >
                Edytuj z AI
              </GlassButton>

              {/* Przycisk Edytuj przepis i kroki */}
              <GlassButton
                type="button"
                variant="secondary"
                size="md"
                leftIcon={<Pencil className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
                onClick={() => setIsEditModalOpen(true)}
              >
                Edytuj przepis i kroki
              </GlassButton>

              {/* Przycisk Dodaj powiązany przepis przeniesiony do Trybu Edycji (Punkt 8) */}
              <GlassButton
                type="button"
                variant="secondary"
                size="md"
                leftIcon={<Link2 className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
                onClick={() => setIsLinkedModalOpen(true)}
              >
                Powiąż przepis
              </GlassButton>

              {/* Przycisk zmiany zdjęcia w Trybie Edycji */}
              <GlassButton
                type="button"
                variant="secondary"
                size="md"
                isLoading={isUpdatingPhoto}
                loadingText="Zapisuję..."
                leftIcon={<ImagePlus className="size-4 shrink-0" />}
                onClick={() => setIsPhotoOptionsOpen(true)}
              >
                {recipe.image_url ? 'Podmień zdjęcie' : 'Dobierz zdjęcie'}
              </GlassButton>
            </div>

            {/* Lista powiązanych przepisów z opcją odpięcia (X) w Trybie Edycji (Punkt 8) */}
            {linkedRecipes.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <span className="text-xs font-medium text-stone-600 dark:text-stone-300">
                  Aktualnie powiązane przepisy:
                </span>
                <div className="flex flex-wrap gap-2">
                  {linkedRecipes.map((linked) => {
                    const target = allRecipes.find((r) => r.id === linked.recipe_id)
                    const displayTitle = target?.title || linked.label || 'Powiązany przepis'
                    return (
                      <span
                        key={linked.recipe_id}
                        className="inline-flex items-center gap-1.5 rounded-full border border-stone-900/10 bg-white/70 px-3 py-1 text-xs text-stone-800 backdrop-blur-md dark:border-white/10 dark:bg-zinc-800/80 dark:text-stone-100"
                      >
                        <span className="max-w-[180px] truncate">
                          {linked.label ? `${linked.label} ` : ''}
                          {displayTitle}
                        </span>
                        <button
                          type="button"
                          aria-label={`Usuń powiązanie z ${displayTitle}`}
                          onClick={async () => {
                            const remaining = linkedRecipes.filter((l) => l.recipe_id !== linked.recipe_id)
                            await onUpdateRecipe(recipe.id, { linked_recipes: remaining })
                          }}
                          className="cursor-pointer rounded-full p-0.5 text-stone-400 transition-colors hover:bg-rose-500/20 hover:text-rose-500"
                        >
                          <X className="size-3.5" />
                        </button>
                      </span>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-500/20 pt-3 dark:border-amber-400/20">
              {safeSourceUrl ? (
                <a
                  href={safeSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-amber-500/30 bg-white/70 px-3.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-white dark:border-amber-400/30 dark:bg-zinc-800/75 dark:text-amber-300 dark:hover:bg-zinc-800"
                >
                  <span>Źródło przepisu</span>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ) : (
                <span />
              )}

              <GlassButton
                type="button"
                variant="danger"
                size="sm"
                leftIcon={<Trash2 className="size-4" />}
                onClick={() => {
                  setDeleteError(null)
                  setIsDeleteModalOpen(true)
                }}
              >
                Usuń przepis
              </GlassButton>
            </div>
          </section>
        )}
        <div aria-live="polite">
          {photoError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-red-500/35 bg-red-500/12 p-3.5 text-sm font-medium text-red-900 dark:border-red-400/35 dark:bg-red-500/15 dark:text-red-200"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{photoError}</span>
            </div>
          )}
        </div>

        {/* Opis, czasy i interaktywny przelicznik porcji */}
        <GlassCard variant="elevated" padding="md">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-2.5">
              {recipe.description && (
                <p className="max-w-xl text-base leading-relaxed text-stone-700 dark:text-stone-200">
                  {recipe.description}
                </p>
              )}

              {recipeTip && (
                <div className="flex max-w-xl items-start gap-2 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-sm leading-relaxed text-amber-950 dark:border-amber-400/25 dark:bg-amber-500/12 dark:text-amber-200">
                  <Lightbulb
                    className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
                    aria-hidden="true"
                  />
                  <span>
                    <span className="font-semibold">Wskazówka: </span>
                    {recipeTip}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {prepMinutes > 0 && (
                  <GlassPill
                    variant="tag"
                    size="sm"
                    leftIcon={<Clock className="size-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
                  >
                    <span className="tabular-nums">Przygotowanie: {prepMinutes} min</span>
                  </GlassPill>
                )}
                {cookMinutes > 0 && (
                  <GlassPill
                    variant="tag"
                    size="sm"
                    leftIcon={<Flame className="size-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
                  >
                    <span className="tabular-nums">Obróbka: {cookMinutes} min</span>
                  </GlassPill>
                )}
              </div>
            </div>

            {/* Interaktywny przelicznik porcji */}
            <div
              className={cn(
                'flex shrink-0 items-center justify-between gap-3 rounded-2xl p-2.5 sm:justify-start',
                'border border-stone-900/10 bg-white/60 dark:border-white/10 dark:bg-white/5',
              )}
            >
              <div className="flex items-center gap-2 pl-1.5 text-sm font-medium text-stone-700 dark:text-stone-200">
                <Users className="size-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>Porcje</span>
              </div>

              <div className="flex items-center gap-2">
                <GlassButton
                  type="button"
                  variant="secondary"
                  size="md"
                  aria-label="Zmniejsz liczbę porcji"
                  disabled={targetServings <= 1}
                  onClick={() => setTargetServings((prev) => Math.max(1, prev - 1))}
                  className="size-11 px-0"
                >
                  <Minus className="size-4" aria-hidden="true" />
                </GlassButton>

                <span
                  aria-live="polite"
                  className="min-w-10 text-center text-lg font-semibold text-stone-900 tabular-nums dark:text-stone-50"
                >
                  {targetServings}
                </span>

                <GlassButton
                  type="button"
                  variant="secondary"
                  size="md"
                  aria-label="Zwiększ liczbę porcji"
                  onClick={() => setTargetServings((prev) => Math.min(24, prev + 1))}
                  className="size-11 px-0"
                >
                  <Plus className="size-4" aria-hidden="true" />
                </GlassButton>
              </div>
            </div>
          </div>
        </GlassCard>

        {/* Siatka: Składniki + Kroki w stylu Thermomix */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Pełna lista składników */}
          <section aria-labelledby="ingredients-heading" className="lg:col-span-5">
            <GlassCard variant="default" padding="md">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2
                  id="ingredients-heading"
                  className="text-xl font-semibold tracking-tight text-stone-900 dark:text-stone-50"
                >
                  Składniki
                </h2>
                <GlassPill variant="tag" size="sm">
                  <span className="tabular-nums">
                    {targetServings} {targetServings === 1 ? 'porcja' : targetServings < 5 ? 'porcje' : 'porcji'}
                  </span>
                </GlassPill>
              </div>

              {ingredients.length === 0 ? (
                <p className="text-sm text-stone-600 dark:text-stone-300">
                  Ten przepis nie ma jeszcze zapisanej listy składników.
                </p>
              ) : (
                <div className="space-y-5">
                  {groupIngredientsBySection(ingredients).map((group, groupIdx) => (
                    <div
                      key={group.section ?? `group-${groupIdx}`}
                      className={cn(
                        groupIdx > 0
                          ? 'border-t border-stone-900/10 pt-4 dark:border-white/10'
                          : undefined,
                      )}
                    >
                      {group.section && (
                        <h3 className="mb-2.5 text-sm font-semibold tracking-wide text-amber-800 dark:text-amber-300">
                          {group.section}:
                        </h3>
                      )}

                      <ul className="divide-y divide-stone-900/10 dark:divide-white/10">
                        {group.items.map((ing, index) => {
                          const scaled =
                            ing.amount > 0
                              ? formatScaledAmount(ing.amount, baseServings, targetServings)
                              : ''
                          const amountLabel = scaled
                            ? `${scaled} ${ing.unit}`.trim()
                            : ing.unit || 'wg uznania'

                          return (
                            <li
                              key={`${ing.name}-${index}`}
                              className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
                            >
                              <span className="text-base text-stone-800 dark:text-stone-100">
                                {ing.name}
                              </span>
                              <span className="shrink-0 text-base font-semibold text-amber-800 tabular-nums dark:text-amber-300">
                                {amountLabel}
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>
          </section>

          {/* Lista kroków w stylu Thermomix */}
          <section aria-labelledby="steps-heading" className="space-y-4 lg:col-span-7">
            <div className="flex items-center justify-between px-1">
              <h2
                id="steps-heading"
                className="text-xl font-semibold tracking-tight text-stone-900 dark:text-stone-50"
              >
                Przygotowanie krok po kroku
              </h2>
              <span className="text-sm font-medium text-stone-600 tabular-nums dark:text-stone-300">
                {steps.length} {steps.length === 1 ? 'krok' : 'kroków'}
              </span>
            </div>

            {steps.length === 0 ? (
              <GlassCard variant="default" padding="md">
                <p className="text-sm text-stone-600 dark:text-stone-300">
                  Brak zapisanych kroków przygotowania dla tego przepisu.
                </p>
              </GlassCard>
            ) : (
              <ol className="space-y-4">
                {steps.map((step) => {
                  const timerLabel = formatTimerLabel(step.timer_seconds)
                  return (
                    <li key={step.step_number}>
                      <GlassCard variant="default" padding="md">
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
                              <span className="inline-flex size-7 items-center justify-center rounded-full bg-amber-600 text-xs font-bold text-white dark:bg-amber-500 dark:text-zinc-950">
                                {step.step_number}
                              </span>
                              <span>Krok {step.step_number}</span>
                            </span>

                            {step.timer_seconds > 0 && (
                              <GlassPill
                                variant="tag"
                                size="sm"
                                leftIcon={
                                  <Timer
                                    className="size-3.5 text-amber-700 dark:text-amber-400"
                                    aria-hidden="true"
                                  />
                                }
                              >
                                <span className="tabular-nums">Minutnik: {timerLabel}</span>
                              </GlassPill>
                            )}
                          </div>

                          {/* Przeliczone step_ingredients dla tego kroku */}
                          {step.step_ingredients && step.step_ingredients.length > 0 && (
                            <div className="flex flex-wrap gap-2 rounded-2xl border border-amber-700/15 bg-amber-500/10 p-2.5 dark:border-amber-400/20 dark:bg-amber-500/10">
                              {step.step_ingredients.map((si, siIndex) => {
                                const scaled =
                                  si.amount > 0
                                    ? formatScaledAmount(si.amount, baseServings, targetServings)
                                    : ''
                                const qty = scaled ? `${scaled} ${si.unit}`.trim() : si.unit
                                return (
                                  <span
                                    key={`${si.name}-${siIndex}`}
                                    className="inline-flex items-center gap-1.5 rounded-full border border-white/50 bg-white/75 px-3 py-1 text-xs font-medium text-stone-900 dark:border-white/15 dark:bg-zinc-900/75 dark:text-stone-100"
                                  >
                                    {qty && (
                                      <strong className="font-semibold text-amber-800 tabular-nums dark:text-amber-300">
                                        {qty}
                                      </strong>
                                    )}
                                    <span>{si.name}</span>
                                  </span>
                                )
                              })}
                            </div>
                          )}

                          <p className="text-base leading-relaxed text-stone-900 sm:text-lg dark:text-stone-100">
                            {step.instruction}
                          </p>

                          {step.tip && (
                            <div className="flex items-start gap-2 rounded-2xl border border-emerald-700/15 bg-emerald-500/10 p-3 text-sm text-emerald-950 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:text-emerald-200">
                              <Lightbulb className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                              <span>{step.tip}</span>
                            </div>
                          )}
                        </div>
                      </GlassCard>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
        </div>
      </main>

      {/* Asystent głosowej/tekstowej edycji przepisu (otwierany z Trybu Edycji) */}
      <RecipeVoiceEditor
        recipe={recipe}
        isOpen={isVoiceEditorOpen}
        onOpenChange={setIsVoiceEditorOpen}
        onApplyChanges={handleApplyVoiceChanges}
        hideFloatingTrigger={true}
        onOpenLinkedRecipesModal={() => setIsLinkedModalOpen(true)}
      />

      {/* Pływający przycisk na dole ekranu (Thumb Zone) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 flex justify-center px-4">
        <div className="pointer-events-auto w-full max-w-md">
          <GlassButton
            type="button"
            variant="primary"
            size="lg"
            fullWidth
            leftIcon={<Play className="size-5 fill-current" aria-hidden="true" />}
            onClick={() => onStartCooking(recipe, targetServings)}
            className="rounded-full"
          >
            Rozpocznij gotowanie
          </GlassButton>
        </div>
      </div>

      {/* Modal wyboru źródła zdjęcia potrawy */}
      <GlassModal
        isOpen={isPhotoOptionsOpen}
        onClose={() => setIsPhotoOptionsOpen(false)}
        title="Zdjęcie potrawy"
        subtitle={`Wybierz sposób dodania okładki dla „${recipe.title}”.`}
        size="sm"
      >
        <div className="flex flex-col gap-3">
          <GlassButton
            type="button"
            variant="secondary"
            size="lg"
            fullWidth
            leftIcon={<ImagePlus className="size-5" aria-hidden="true" />}
            onClick={() => {
              setIsPhotoOptionsOpen(false)
              photoInputRef.current?.click()
            }}
          >
            Wybierz z galerii lub aparatu
          </GlassButton>

          <GlassButton
            type="button"
            variant="secondary"
            size="lg"
            fullWidth
            leftIcon={<Globe className="size-5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />}
            onClick={handleOpenPhotoSearch}
          >
            Znajdź zdjęcie w internecie (Google Grafika)
          </GlassButton>
        </div>
      </GlassModal>

      {/* Modal potwierdzenia usunięcia przepisu */}
      <GlassModal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          if (!isDeleting) setIsDeleteModalOpen(false)
        }}
        title="Usunąć ten przepis?"
        subtitle={`Przepis „${recipe.title}” zostanie trwale usunięty ze wspólnej książki kucharskiej.`}
        size="sm"
        footer={
          <>
            <GlassButton
              variant="ghost"
              size="md"
              disabled={isDeleting}
              onClick={() => setIsDeleteModalOpen(false)}
            >
              Anuluj
            </GlassButton>
            <GlassButton
              variant="danger"
              size="md"
              isLoading={isDeleting}
              loadingText="Usuwanie..."
              leftIcon={<Trash2 className="size-4" aria-hidden="true" />}
              onClick={() => void handleConfirmDelete()}
            >
              Usuń przepis
            </GlassButton>
          </>
        }
      >
        {deleteError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl border border-red-500/35 bg-red-500/12 p-3 text-sm text-red-900 dark:text-red-200"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{deleteError}</span>
          </div>
        )}
      </GlassModal>

      {/* Modal zarządzania powiązanymi przepisami */}
      <LinkedRecipesModal
        isOpen={isLinkedModalOpen}
        onClose={() => setIsLinkedModalOpen(false)}
        recipe={recipe}
        allRecipes={allRecipes}
        onSave={async (newLinks) => {
          await onUpdateRecipe(recipe.id, { linked_recipes: newLinks })
        }}
      />

      {/* Modal ręcznej edycji przepisu i kroków */}
      <RecipeEditModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        recipe={recipe}
        onSave={async (payload) => {
          await onUpdateRecipe(recipe.id, payload)
        }}
      />

      {/* Modal wyboru 4 zdjęć z sieci lub generatora AI */}
      <RecipePhotoPickerModal
        isOpen={isPhotoPickerOpen}
        onClose={() => {
          setIsPhotoPickerOpen(false)
          setPhotoPickerNotice(null)
        }}
        recipeTitle={recipe.title}
        recipeId={recipe.id}
        initialNotice={photoPickerNotice}
        onPhotoSelected={async (imageUrl) => {
          await onUpdateRecipe(recipe.id, { image_url: imageUrl })
        }}
      />
    </div>
  )
}
