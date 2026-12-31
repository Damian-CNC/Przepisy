import { supabase, isSupabaseConfigured } from './supabase'
import { extractValidHttpUrl } from './shareTarget'

export interface PendingSharePayload {
  id: string
  url: string
  rawText: string
  sourcePlatform: string
}

function normalizePendingShareRow(row: {
  id: string
  url?: string | null
  raw_text?: string | null
  source_platform?: string | null
}): PendingSharePayload | null {
  const rawUrlField = (row.url ?? '').trim()
  const rawTextField = (row.raw_text ?? '').trim()

  const extracted =
    extractValidHttpUrl(rawUrlField) ?? extractValidHttpUrl(rawTextField)

  const cleanUrl = extracted?.url ?? ''
  const remainingText = extracted
    ? rawTextField
        .replace(extracted.rawMatch, '')
        .replace(extracted.url, '')
        .trim()
    : rawTextField

  if (!cleanUrl && !remainingText) {
    return null
  }

  return {
    id: row.id,
    url: cleanUrl,
    rawText: remainingText,
    sourcePlatform: row.source_platform || (cleanUrl.toLowerCase().includes('tiktok.com') ? 'tiktok' : 'instagram'),
  }
}

/**
 * Sprawdza w Supabase, czy w ciągu ostatnich 3 minut Skrót iOS dodał oczekujący link.
 * Jeśli tak, natychmiast oznacza go jako zużyty (`consumed = true`) i zwraca link.
 */
export async function fetchAndConsumePendingShare(): Promise<PendingSharePayload | null> {
  if (!isSupabaseConfigured()) return null

  try {
    const threeMinutesAgo = new Date(Date.now() - 3 * 60 * 1000).toISOString()

    const { data, error } = await supabase
      .from('pending_shares')
      .select('id, url, raw_text, source_platform, created_at')
      .eq('consumed', false)
      .gt('created_at', threeMinutesAgo)
      .order('created_at', { ascending: false })
      .limit(1)

    if (error || !data || data.length === 0) {
      return null
    }

    const share = data[0]

    // Natychmiastowe oznaczenie jako skonsumowane, aby nie otworzyło się dwukrotnie
    await supabase
      .from('pending_shares')
      .update({
        consumed: true,
        consumed_at: new Date().toISOString(),
      })
      .eq('id', share.id)

    return normalizePendingShareRow(share)
  } catch {
    return null
  }
}

/**
 * Subskrybuje zdarzenia Supabase Realtime dla tabeli `pending_shares`.
 * Gdy Skrót Apple doda nowy link w czasie rzeczywistym (np. gdy aplikacja była już włączona),
 * od razu odpala callback z nowym linkiem.
 */
export function subscribeToPendingShares(
  onNewShare: (payload: PendingSharePayload) => void,
): () => void {
  if (!isSupabaseConfigured()) return () => {}

  try {
    const channelName = `realtime-pending-shares-${Math.random().toString(36).slice(2, 8)}`
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'pending_shares' },
        async (change) => {
          const row = change.new as {
            id?: string
            url?: string | null
            raw_text?: string | null
            source_platform?: string | null
            consumed?: boolean
            created_at?: string
          }

          if (!row || !row.id || row.consumed) return

          // Sprawdzamy, czy link nie jest przedawniony
          if (row.created_at) {
            const ageMs = Date.now() - new Date(row.created_at).getTime()
            if (ageMs > 3 * 60 * 1000) return
          }

          const normalized = normalizePendingShareRow({
            id: row.id,
            url: row.url,
            raw_text: row.raw_text,
            source_platform: row.source_platform,
          })
          if (!normalized) return

          // Oznaczamy jako skonsumowane
          await supabase
            .from('pending_shares')
            .update({
              consumed: true,
              consumed_at: new Date().toISOString(),
            })
            .eq('id', row.id)

          onNewShare(normalized)
        },
      )
      .subscribe()

    return () => {
      void supabase.removeChannel(channel)
    }
  } catch {
    return () => {}
  }
}
