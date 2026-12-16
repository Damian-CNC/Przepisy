import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { GeminiConfig } from "./geminiConfig.ts";

export interface WebImageCandidate {
  url: string;
  thumbnail: string;
  title: string;
}

const IMAGE_PROVIDER_TIMEOUT_MS = 2500;
const REHOST_TIMEOUT_MS = 4000;
const MAX_REHOST_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_REDIRECTS = 3;
const MIN_IMAGE_WIDTH = 300;
const MIN_IMAGE_HEIGHT = 200;
const MAX_CACHED_CANDIDATES = 8;
const IMAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 godziny
const EMPTY_IMAGE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minut

const MEMORY_IMAGE_CACHE = new Map<
  string,
  { candidates: WebImageCandidate[]; expiresAt: number }
>();

function getStorageClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey);
}

async function withImageTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw new DOMException(`${label} aborted`, "AbortError");
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    controller.abort(new Error(`${label} timeout after ${ms}ms`));
  }, ms);

  try {
    return await operation(controller.signal);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

function normalizeDishCacheKey(query: string): string {
  return query
    .replace(/ł/g, "l")
    .replace(/Ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const trackingParams = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"];
    for (const key of trackingParams) {
      parsed.searchParams.delete(key);
    }
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim();
  }
}

function isLargeEnough(width?: number, height?: number): boolean {
  if (typeof width === "number" && width > 0 && width < MIN_IMAGE_WIDTH) return false;
  if (typeof height === "number" && height > 0 && height < MIN_IMAGE_HEIGHT) return false;
  return true;
}

async function readImageSearchCache(key: string): Promise<WebImageCandidate[] | null> {
  const now = Date.now();
  const mem = MEMORY_IMAGE_CACHE.get(key);
  if (mem && mem.expiresAt > now) {
    return mem.candidates;
  }
  if (mem && mem.expiresAt <= now) {
    MEMORY_IMAGE_CACHE.delete(key);
  }

  try {
    const supabase = getStorageClient();
    if (!supabase) return null;
    const { data, error } = await supabase
      .from("image_search_cache")
      .select("candidates, expires_at")
      .eq("cache_key", key)
      .maybeSingle();

    if (error || !data) return null;
    const expiresAt = data.expires_at ? Date.parse(String(data.expires_at)) : 0;
    if (!expiresAt || expiresAt <= now) return null;

    const candidates = Array.isArray(data.candidates)
      ? (data.candidates as WebImageCandidate[]).slice(0, MAX_CACHED_CANDIDATES)
      : null;
    if (!candidates) return null;

    MEMORY_IMAGE_CACHE.set(key, { candidates, expiresAt });
    return candidates;
  } catch {
    return null;
  }
}

async function writeImageSearchCache(
  key: string,
  candidates: WebImageCandidate[],
): Promise<void> {
  const trimmed = candidates.slice(0, MAX_CACHED_CANDIDATES);
  const ttlMs = trimmed.length > 0 ? IMAGE_CACHE_TTL_MS : EMPTY_IMAGE_CACHE_TTL_MS;
  const expiresAt = Date.now() + ttlMs;

  MEMORY_IMAGE_CACHE.set(key, { candidates: trimmed, expiresAt });

  try {
    const supabase = getStorageClient();
    if (!supabase) return;
    await supabase.from("image_search_cache").upsert(
      {
        cache_key: key,
        candidates: trimmed,
        expires_at: new Date(expiresAt).toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "cache_key" },
    );
  } catch {
    // Cache jest opcjonalny i nie może blokować odpowiedzi
  }
}

async function uploadBufferToStorage(
  bytes: Uint8Array,
  mimeType: string,
  userId?: string,
): Promise<string | null> {
  const supabase = getStorageClient();
  if (!supabase) return null;

  const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
  const folder = userId || "public";
  const filePath = `${folder}/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage
    .from("recipe-images")
    .upload(filePath, bytes, {
      contentType: mimeType,
      upsert: false,
    });

  if (error) {
    console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "storage_upload_failed" });
    return null;
  }

  const { data } = supabase.storage.from("recipe-images").getPublicUrl(filePath);
  return data?.publicUrl ?? null;
}

async function fetchWithRedirectLimit(
  initialUrl: string,
  signal: AbortSignal,
): Promise<Response> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl, {
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
      signal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      try {
        await res.body?.cancel();
      } catch {
        // Ignoruj błąd zamknięcia strumienia przekierowania
      }
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error("too_many_redirects");
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!/^https?:\/\//i.test(nextUrl)) {
        throw new Error("invalid_redirect_protocol");
      }
      currentUrl = nextUrl;
      continue;
    }

    return res;
  }

  throw new Error("too_many_redirects");
}

export async function rehostExternalImage(
  externalUrl: string,
  userId?: string,
  parentSignal?: AbortSignal,
): Promise<string | null> {
  const startedAt = Date.now();
  try {
    if (!externalUrl || !/^https?:\/\//i.test(externalUrl)) return null;
    if (externalUrl.includes("/storage/v1/object/public/recipe-images/")) {
      return externalUrl;
    }
    if (/\.svg(?:$|[?#])/i.test(externalUrl)) {
      console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "svg_rejected" });
      return externalUrl;
    }

    return await withImageTimeout(
      async (signal) => {
        const res = await fetchWithRedirectLimit(externalUrl, signal);
        if (!res.ok) {
          console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: `http_${res.status}` });
          return externalUrl;
        }

        const rawContentType = (res.headers.get("content-type") ?? "").toLowerCase().trim();
        const mimeType = rawContentType.split(";")[0].trim();
        if (!mimeType.startsWith("image/") || mimeType.includes("svg")) {
          try {
            await res.body?.cancel();
          } catch {
            // Ignoruj błąd zamknięcia strumienia
          }
          console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "invalid_content_type" });
          return externalUrl;
        }

        const contentLengthHeader = res.headers.get("content-length");
        if (contentLengthHeader) {
          const declaredBytes = Number(contentLengthHeader);
          if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REHOST_BYTES) {
            try {
              await res.body?.cancel();
            } catch {
              // Ignoruj błąd zamknięcia strumienia
            }
            console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "file_too_large" });
            return externalUrl;
          }
        }

        const arrayBuffer = await res.arrayBuffer();
        if (arrayBuffer.byteLength < 1024 || arrayBuffer.byteLength > MAX_REHOST_BYTES) {
          console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "invalid_byte_length" });
          return externalUrl;
        }

        // Dodatkowe sprawdzenie sygnatury SVG w treści pliku
        const headText = new TextDecoder().decode(new Uint8Array(arrayBuffer.slice(0, 128))).trimStart().toLowerCase();
        if (headText.startsWith("<svg") || headText.startsWith("<?xml")) {
          console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason: "svg_payload_rejected" });
          return externalUrl;
        }

        const uploaded = await uploadBufferToStorage(new Uint8Array(arrayBuffer), mimeType, userId);
        return uploaded || externalUrl;
      },
      REHOST_TIMEOUT_MS,
      "rehostExternalImage",
      parentSignal,
    );
  } catch (err) {
    const reason = err instanceof Error && err.name === "AbortError" ? "timeout_or_aborted" : "fetch_failed";
    console.warn("[recipe-generate]", { stage: "rehostExternalImage", reason });
    return externalUrl || null;
  } finally {
    console.info("[recipe-generate]", {
      stage: "rehostExternalImage",
      ms: Date.now() - startedAt,
    });
  }
}

function cleanDishTitle(raw: string): string {
  return raw
    .replace(
      /^(przepis na|jak zrobić|jak upiec|domowe|domowy|domowa|tradycyjny|tradycyjna|klasyczny|klasyczna|prosty|prosta|szybki|szybka|pyszny|pyszna|wyśmienity|wyśmienita|najlepszy|najlepsza|chrupiący|chrupiąca|pieczony|pieczona|smażony|smażona|kremowa|kremowy)\s+/gi,
      "",
    )
    .trim();
}

function isFoodPhotoCandidate(url: string, title?: string): boolean {
  if (!url || typeof url !== "string") return false;
  const combined = `${url} ${title ?? ""}`.toLowerCase();

  if (
    combined.endsWith(".pdf") ||
    combined.endsWith(".svg") ||
    combined.includes(".svg?") ||
    combined.endsWith(".gif") ||
    combined.endsWith(".ogg") ||
    combined.endsWith(".webm") ||
    combined.endsWith(".tif") ||
    combined.endsWith(".tiff")
  ) {
    return false;
  }

  const excludedKeywords = [
    "map", "mapa", "flag", "flaga", "logo", "diagram", "icon", "ikona", "herb",
    "chart", "poster", "plakat", "portrait", "portret", "stamp", "znaczek", "sign",
    "symbol", "building", "budynek", "maklowicz", "person", "osoba", "poseł", "posel",
    "minister", "sejm", "senat", "parliament", "author", "locator", "location", "schema",
    "monument", "pomnik", "church", "kościół", "street", "ulica", "city", "miasto",
    "town", "politician", "polityk", "deputy", "gurudwara", "temple", "świątynia",
    "still life", "martwa natura", "painting", "obraz", "drawing", "rysunek",
    "oil on canvas", "sketch", "szkic", "museum", "muzeum", "eierdoos",
  ];

  return !excludedKeywords.some((bad) => combined.includes(bad));
}

export const CURATED_FOOD_IMAGES: Array<{ pattern: RegExp; url: string }> = [
  { pattern: /(?:chleb|bułk|shokupan|naan|bagiet|pieczyw|toast|tost|chałk|flatbread)/i, url: "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:makaron|pasta|spaghetti|carbonara|penne|tagliatelle|lasagn|bolognese)/i, url: "https://images.unsplash.com/photo-1551183053-bf91a1d81141?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:pizza|focaccia)/i, url: "https://images.unsplash.com/photo-1513104890138-7c749659a591?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:burger|cheeseburger)/i, url: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:zupa|krem|rosół|barszcz|żur|gulasz|chłodnik)/i, url: "https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:naleśnik|pancake|gofry|omlet|jajeczn)/i, url: "https://images.unsplash.com/photo-1528207776546-365bb710ee93?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:ciasto|sernik|szarlotka|tort|muffink|babeczk|deser|lody|tiramisu)/i, url: "https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:sałatk|salad|warzyw)/i, url: "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:schabow|kotlet|stek|kurczak|mięs|indyk|kebab)/i, url: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:ryb|łosoś|dorsz|krewetk|tuna|sushi|owoce morza)/i, url: "https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?auto=format&fit=crop&w=1200&q=80" },
  { pattern: /(?:kawa|herbata|smoothie|koktajl|napój|sok)/i, url: "https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=1200&q=80" },
];

export function getCuratedFoodFallback(query: string): string {
  for (const item of CURATED_FOOD_IMAGES) {
    if (item.pattern.test(query)) {
      return item.url;
    }
  }
  return "https://images.unsplash.com/photo-1498837167922-ddd27525d352?auto=format&fit=crop&w=1200&q=80";
}

async function searchDuckDuckGoImages(
  cleanQuery: string,
  limit: number,
  parentSignal?: AbortSignal,
): Promise<WebImageCandidate[]> {
  return await withImageTimeout(
    async (signal) => {
      const q = `${cleanQuery} przepis`;
      const tokenRes = await fetch(`https://duckduckgo.com/?q=${encodeURIComponent(q)}`, {
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        },
      });
      if (!tokenRes.ok) return [];
      const tokenText = await tokenRes.text();
      const vqdMatch = tokenText.match(/vqd=([^&"']+)/i) || tokenText.match(/vqd=["']([^"']+)["']/i);
      if (!vqdMatch?.[1]) return [];

      const vqd = vqdMatch[1];
      const imgSearchUrl = `https://duckduckgo.com/i.js?l=pl-pl&o=json&q=${encodeURIComponent(q)}&vqd=${vqd}&f=,,,type:photo,&p=1`;

      const imgRes = await fetch(imgSearchUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: "https://duckduckgo.com/",
        },
        signal,
      });
      if (!imgRes.ok) return [];

      const json = await imgRes.json();
      const rawResults = json?.results as
        | Array<{ image?: string; thumbnail?: string; title?: string; width?: number; height?: number }>
        | undefined;
      if (!Array.isArray(rawResults)) return [];

      return rawResults
        .filter((item) => {
          const u = item.image || "";
          const t = item.title || "";
          return (
            u.startsWith("http") &&
            isFoodPhotoCandidate(u, t) &&
            isLargeEnough(item.width, item.height)
          );
        })
        .slice(0, limit)
        .map((item) => ({
          url: item.image!,
          thumbnail: item.thumbnail || item.image!,
          title: item.title || cleanQuery,
        }));
    },
    IMAGE_PROVIDER_TIMEOUT_MS,
    "duckduckgoImages",
    parentSignal,
  );
}

async function searchGoogleImages(
  cleanQuery: string,
  limit: number,
  parentSignal?: AbortSignal,
): Promise<WebImageCandidate[]> {
  return await withImageTimeout(
    async (signal) => {
      const q = `${cleanQuery} przepis`;
      const searchUrl = `https://www.google.com/search?udm=2&hl=pl&q=${encodeURIComponent(q)}`;
      const res = await fetch(searchUrl, {
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.8",
        },
      });
      if (!res.ok) return [];

      const html = await res.text();
      const results: WebImageCandidate[] = [];
      const pattern = /\["(https?:\/\/[^"\\]+)",\s*(\d+),\s*(\d+)\]/g;

      let match: RegExpExecArray | null;
      while ((match = pattern.exec(html)) !== null && results.length < limit * 2) {
        const rawUrl = match[1].replace(/\\u003d/gi, "=").replace(/\\u0026/gi, "&");
        const height = Number(match[2]);
        const width = Number(match[3]);

        if (
          rawUrl.includes("gstatic.com") ||
          rawUrl.includes("googleusercontent.com") ||
          rawUrl.includes("google.com")
        ) {
          continue;
        }
        if (!isLargeEnough(width, height)) continue;
        if (!isFoodPhotoCandidate(rawUrl, cleanQuery)) continue;

        results.push({
          url: rawUrl,
          thumbnail: rawUrl,
          title: cleanQuery,
        });
      }

      return results.slice(0, limit);
    },
    IMAGE_PROVIDER_TIMEOUT_MS,
    "googleImages",
    parentSignal,
  );
}

async function searchWikimediaCommons(
  cleanQuery: string,
  limit: number,
  parentSignal?: AbortSignal,
): Promise<WebImageCandidate[]> {
  return await withImageTimeout(
    async (signal) => {
      const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanQuery + " food")}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime|size&format=json&origin=*`;
      const res = await fetch(commonsUrl, {
        headers: { "User-Agent": "PrzepisyApp/2.0 (app@naszeprzepisy.pl)" },
        signal,
      });
      if (!res.ok) return [];

      const json = await res.json();
      const pages = Object.values(json?.query?.pages ?? {}) as Array<{
        title?: string;
        imageinfo?: Array<{ url?: string; mime?: string; width?: number; height?: number }>;
      }>;
      const list: WebImageCandidate[] = [];

      for (const p of pages) {
        if (list.length >= limit) break;
        const info = p?.imageinfo?.[0];
        const candidateUrl = info?.url;
        const mime = info?.mime || "";
        const titleStr = p?.title || "";

        if (
          candidateUrl &&
          (!mime || (mime.startsWith("image/") && !mime.includes("svg"))) &&
          isLargeEnough(info?.width, info?.height) &&
          isFoodPhotoCandidate(candidateUrl, titleStr)
        ) {
          list.push({
            url: candidateUrl,
            thumbnail: candidateUrl,
            title: titleStr.replace(/^File:/i, "").replace(/\.[^.]+$/, ""),
          });
        }
      }

      return list;
    },
    IMAGE_PROVIDER_TIMEOUT_MS,
    "wikimediaCommons",
    parentSignal,
  );
}

/**
 * Zwraca dopasowane zdjęcia kulinarne z sieci do wyboru dla użytkownika.
 * Odpytuje Google i DuckDuckGo równolegle z limitem 2500 ms i cache'uje wyniki.
 */
export async function searchWebFoodCandidates(
  query: string,
  limit = 4,
  parentSignal?: AbortSignal,
): Promise<WebImageCandidate[]> {
  const startedAt = Date.now();
  const safeLimit = Math.max(1, Math.min(limit, MAX_CACHED_CANDIDATES));
  const clean = cleanDishTitle(query) || query.trim();
  const cacheKey = normalizeDishCacheKey(clean);

  try {
    if (cacheKey) {
      const cached = await readImageSearchCache(cacheKey);
      if (cached !== null) {
        if (cached.length > 0) {
          return cached.slice(0, safeLimit);
        }
        const fallbackUrl = getCuratedFoodFallback(clean);
        return [{ url: fallbackUrl, thumbnail: fallbackUrl, title: clean }];
      }
    }

    const [googleSettled, ddgSettled] = await Promise.allSettled([
      searchGoogleImages(clean, MAX_CACHED_CANDIDATES, parentSignal),
      searchDuckDuckGoImages(clean, MAX_CACHED_CANDIDATES, parentSignal),
    ]);

    const combined: WebImageCandidate[] = [];
    const seen = new Set<string>();

    const pushUnique = (items: WebImageCandidate[]) => {
      for (const item of items) {
        const normalized = normalizeImageUrl(item.url);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        combined.push(item);
        if (combined.length >= MAX_CACHED_CANDIDATES) break;
      }
    };

    if (googleSettled.status === "fulfilled") {
      pushUnique(googleSettled.value);
    }
    if (combined.length < MAX_CACHED_CANDIDATES && ddgSettled.status === "fulfilled") {
      pushUnique(ddgSettled.value);
    }

    if (combined.length === 0) {
      try {
        const commons = await searchWikimediaCommons(clean, MAX_CACHED_CANDIDATES, parentSignal);
        pushUnique(commons);
      } catch {
        // Ignoruj błąd fallbacku Wikimedia
      }
    }

    if (cacheKey) {
      await writeImageSearchCache(cacheKey, combined);
    }

    if (combined.length > 0) {
      return combined.slice(0, safeLimit);
    }

    const fallbackUrl = getCuratedFoodFallback(clean);
    return [{ url: fallbackUrl, thumbnail: fallbackUrl, title: clean }];
  } finally {
    console.info("[recipe-generate]", {
      stage: "searchWebFoodCandidates",
      ms: Date.now() - startedAt,
    });
  }
}

/**
 * Wyszukuje jedno najlepsze zdjęcie dania w sieci (do automatycznego doboru).
 */
export async function searchWebDishImage(
  query: string,
  userId?: string,
  parentSignal?: AbortSignal,
): Promise<string | null> {
  const candidates = await searchWebFoodCandidates(query, 1, parentSignal);
  if (candidates.length > 0) {
    const candidate = candidates[0].url;
    const stored = await rehostExternalImage(candidate, userId, parentSignal);
    return stored || candidate;
  }
  return null;
}

export async function resolveRecipeImage(params: {
  config: GeminiConfig;
  dishQuery: string;
  mode?: "auto" | "web" | "none";
  externalImageUrl?: string | null;
  userId?: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  if (params.mode === "none") return null;

  const startedAt = Date.now();
  try {
    if (params.externalImageUrl) {
      const rehosted = await rehostExternalImage(
        params.externalImageUrl,
        params.userId,
        params.signal,
      );
      return rehosted || params.externalImageUrl;
    }

    const query = params.dishQuery.trim();
    if (!query) {
      return getCuratedFoodFallback("obiad");
    }

    const web = await searchWebDishImage(query, params.userId, params.signal);
    if (web) return web;

    return getCuratedFoodFallback(query);
  } finally {
    console.info("[recipe-generate]", {
      stage: "resolveRecipeImage",
      ms: Date.now() - startedAt,
    });
  }
}
