import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { loadGeminiConfig, GeminiConfigError } from "../_shared/geminiConfig.ts";
import { generateStructuredRecipe, GeminiOperationError } from "../_shared/geminiClient.ts";
import { resolveRecipeImage } from "../_shared/imageResolver.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const APIFY_TIMEOUT_MS = 25000;
const JINA_TIMEOUT_MS = 7000;
const DIRECT_FETCH_TIMEOUT_MS = 6000;
const IMAGE_RESOLVE_TIMEOUT_MS = 3000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`${label} timed out after ${ms} ms`, "TimeoutError"));
  }, ms);
  try {
    return await operation(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

function logStageTiming(stage: string, startedAt: number): void {
  console.info("[recipe-import]", { stage, ms: Date.now() - startedAt });
}

function normalizeCacheUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const trackingParams = [
      "fbclid",
      "igshid",
      "gclid",
      "mc_cid",
      "mc_eid",
      "ref",
      "s",
    ];
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (key.toLowerCase().startsWith("utm_") || trackingParams.includes(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return null;
  }
}

function getOptionalCacheClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey);
}

async function readCachedImport(urlKey: string): Promise<Record<string, unknown> | null> {
  try {
    const client = getOptionalCacheClient();
    if (!client) return null;
    const { data, error } = await client
      .from("recipe_import_cache")
      .select("recipe_payload, expires_at")
      .eq("url_key", urlKey)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (error || !data || typeof data.recipe_payload !== "object" || !data.recipe_payload) {
      return null;
    }
    return data.recipe_payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeCachedImport(urlKey: string, recipePayload: Record<string, unknown>): Promise<void> {
  try {
    const client = getOptionalCacheClient();
    if (!client) return;
    const expiresAt = new Date(Date.now() + CACHE_TTL_MS).toISOString();
    await client.from("recipe_import_cache").upsert(
      {
        url_key: urlKey,
        recipe_payload: recipePayload,
        expires_at: expiresAt,
      },
      { onConflict: "url_key" },
    );
  } catch {
    // Cache jest opcjonalny i nie może blokować odpowiedzi
  }
}

function extractInstagramOgMeta(html: string, baseUrl: string): { text: string; imageUrl: string | null } {
  const ogDesc =
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i)?.[1] ||
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1] ||
    "";

  const decodeHtmlEntities = (value: string) =>
    value
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
      .trim();

  const decoded = decodeHtmlEntities(ogDesc);
  const imageUrl = extractMetaImage(html, baseUrl);
  return { text: decoded, imageUrl };
}

function extractMetaImage(html: string, baseUrl: string): string | null {
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  if (!ogMatch?.[1]) return null;
  try {
    return new URL(ogMatch[1], baseUrl).toString();
  } catch {
    return null;
  }
}

function extractJsonLdRecipes(html: string): string {
  const matches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  const extracted: string[] = [];
  for (const m of matches) {
    const raw = m[1]?.trim();
    if (!raw) continue;
    if (raw.toLowerCase().includes("recipe")) {
      extracted.push(raw.slice(0, 12000));
    }
  }
  return extracted.length > 0 ? `DANE STRUKTURALNE JSON-LD:\n${extracted.join("\n")}\n\n` : "";
}

function stripHtmlToText(html: string): string {
  const jsonLd = extractJsonLdRecipes(html);
  const cleanText = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside[\s\S]*?<\/aside>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return `${jsonLd}${cleanText}`.slice(0, 25000);
}

function looksLikeRecipeText(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("przygotowanie") ||
    lower.includes("wykonanie") ||
    lower.includes("sposób przygotowania") ||
    lower.includes("instructions") ||
    lower.includes("\"@type\":\"recipe\"") ||
    lower.includes("\"@type\": \"recipe\"") ||
    /(?:^|\n)#{1,4}\s*składnik|\bskładniki\s*:|\bingredients\s*:/i.test(text)
  );
}

function hasIngredientsSection(text: string): boolean {
  return /(?:^|\n)#{1,4}\s*składnik|\bskładniki\b|\bingredients\b/i.test(text);
}

function hasInstructionsSection(text: string): boolean {
  return /przygotowanie|wykonanie|instructions/i.test(text);
}

/**
 * Usuwa szum nawigacyjny (listy linków menu) oraz długie banery cookies,
 * wydobywając właściwy przepis nawet z bardzo rozbudowanych stron kulinarnych.
 */
function cleanRecipeMarkdown(raw: string): string {
  if (!raw) return "";
  const titleMatch = raw.match(/^Title:.*$/m);
  const titleLine = titleMatch ? `${titleMatch[0]}\n\n` : "";

  const lines = raw.split("\n").filter((line) => {
    const t = line.trim();
    if (!t) return true;
    if (/^[-*•]\s*\[[^\]]+\]\([^)]+\)\s*$/.test(t)) return false;
    if (/^\[[^\]]+\]\([^)]+\)\s*$/.test(t) && t.length < 120) return false;
    return true;
  });

  let cleaned = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  const lower = cleaned.toLowerCase();
  if (
    lower.includes("korzystamy z plików cookies") ||
    lower.includes("dbamy o twoją prywatność") ||
    lower.includes("zarządzaj plikami cookie") ||
    lower.includes("wykorzystuje pliki cookie")
  ) {
    const m = /(?:^|\n)#{1,4}\s*składnik|\bskładniki\s*:|\bingredients\s*:/i.exec(cleaned);
    if (m && m.index > 300) {
      cleaned = `${titleLine}${cleaned.slice(Math.max(0, m.index - 400))}`;
    }
  }

  if (cleaned.length > 25000) {
    const lowerCleaned = cleaned.toLowerCase();
    const anchorIdx = Math.max(
      lowerCleaned.lastIndexOf("przygotowanie"),
      lowerCleaned.lastIndexOf("sposób przygotowania"),
      lowerCleaned.lastIndexOf("instructions"),
    );
    if (anchorIdx > 4000) {
      cleaned = `${titleLine}${cleaned.slice(Math.max(0, anchorIdx - 4000), anchorIdx + 15000)}`;
    } else {
      cleaned = cleaned.slice(0, 25000);
    }
  }

  return cleaned.slice(0, 25000);
}

/**
 * Wykrywa ściany logowania, blokady botów i strony przekierowań społecznościowych,
 * które nie zawierają przepisu, a powodowałyby halucynacje modelu AI.
 */
function isLoginWallOrAuthBlock(content: string): boolean {
  if (!content) return false;
  const lower = content.toLowerCase();
  return (
    lower.includes("log in or sign up to view") ||
    lower.includes("log into facebook") ||
    lower.includes("zaloguj się do facebooka") ||
    lower.includes("zaloguj się lub zarejestruj") ||
    lower.includes("musisz się zalogować") ||
    lower.includes("zobacz posty, zdjęcia i nie tylko na facebooku") ||
    lower.includes("explore the things you love") ||
    lower.includes("facebook - log in or sign up") ||
    lower.includes("login • instagram") ||
    lower.includes("welcome back to instagram") ||
    lower.includes("attention required! | cloudflare") ||
    lower.includes("challenge-platform") ||
    lower.includes("just a moment...") ||
    lower.includes("please verify you are a human") ||
    lower.includes("enable javascript and cookies to continue") ||
    (lower.includes("access denied") && lower.includes("forbidden"))
  );
}

interface SourceFetchOutcome {
  text: string;
  imageUrl: string | null;
  loginWall: boolean;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const config = loadGeminiConfig();
    const body = await req.json();

    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    const rawText = String(body.text ?? body.rawText ?? "").trim();
    const userId = typeof body.userId === "string" ? body.userId : undefined;
    const inlineImages = Array.isArray(body.images)
      ? body.images
      : body.imageBase64
        ? [{ mimeType: String(body.mimeType || "image/jpeg"), dataBase64: String(body.imageBase64) }]
        : undefined;

    const normalizedCacheKey =
      rawUrl && !rawText && (!inlineImages || inlineImages.length === 0)
        ? normalizeCacheUrl(rawUrl)
        : null;

    if (normalizedCacheKey) {
      const cached = await readCachedImport(normalizedCacheKey);
      if (cached) {
        console.info("[recipe-import]", { stage: "cache_hit", ms: 0 });
        return new Response(
          JSON.stringify({
            recipe: {
              ...cached,
              source_url: rawUrl || null,
            },
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    let fetchedContent = "";
    let extractedImageUrl: string | null = null;
    let hitLoginWall = false;
    let isFacebook = false;
    let isInstagram = false;

    if (rawUrl) {
      const lowerUrl = rawUrl.toLowerCase();
      isInstagram = lowerUrl.includes("instagram.com") || lowerUrl.includes("instagr.am");
      isFacebook =
        lowerUrl.includes("facebook.com") ||
        lowerUrl.includes("fb.watch") ||
        lowerUrl.includes("fb.me");
      const isTikTok = lowerUrl.includes("tiktok.com");
      const apifyToken = Deno.env.get("APIFY_API_TOKEN");

      // 0. Szybka ścieżka dla TikToka przez publiczne API oEmbed (z rozwiązaniem krótkich linków vm/vt)
      if (isTikTok) {
        const tiktokStart = Date.now();
        try {
          let canonicalTikTokUrl = rawUrl;
          if (
            lowerUrl.includes("vm.tiktok.com") ||
            lowerUrl.includes("vt.tiktok.com") ||
            lowerUrl.includes("/t/")
          ) {
            try {
              const resolveRes = await withTimeout(
                (signal) =>
                  fetch(rawUrl, {
                    method: "GET",
                    redirect: "follow",
                    headers: {
                      "User-Agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                    },
                    signal,
                  }),
                5000,
                "tiktok_resolve",
              );
              if (resolveRes.url && resolveRes.url.includes("tiktok.com")) {
                canonicalTikTokUrl = resolveRes.url.split("?")[0];
              }
              try {
                await resolveRes.body?.cancel();
              } catch {
                // Ignoruj błąd zamykania strumienia
              }
            } catch {
              // Jeśli rozwiązanie krótkiego linku nie powiodło się, próbuj oEmbed z oryginalnym URL
            }
          }

          const oembedRes = await withTimeout(
            (signal) =>
              fetch(
                `https://www.tiktok.com/oembed?url=${encodeURIComponent(canonicalTikTokUrl)}`,
                {
                  headers: { Accept: "application/json" },
                  signal,
                },
              ),
            5000,
            "tiktok_oembed",
          );

          if (oembedRes.ok) {
            const oembed = (await oembedRes.json()) as {
              title?: string;
              author_name?: string;
              thumbnail_url?: string;
            };
            const caption = typeof oembed.title === "string" ? oembed.title.trim() : "";
            const author = typeof oembed.author_name === "string" ? oembed.author_name.trim() : "";
            if (caption && !isLoginWallOrAuthBlock(caption)) {
              fetchedContent = `OPIS FILMU TIKTOK${author ? ` (${author})` : ""}:\n${caption}`;
            }
            if (typeof oembed.thumbnail_url === "string" && oembed.thumbnail_url.trim()) {
              extractedImageUrl = oembed.thumbnail_url.trim();
            }
          }
        } catch (err) {
          console.warn(
            "[recipe-import] TikTok oEmbed error:",
            err instanceof Error ? err.message : "unknown",
          );
        } finally {
          logStageTiming("tiktok_oembed", tiktokStart);
        }
      }

      // 1. Szybka ścieżka dla Instagrama i Facebooka przez Apify (bez uruchamiania Jina/HTML)
      if (!fetchedContent && (isInstagram || isFacebook)) {
        let apifyTimedOut = false;
        if (apifyToken) {
          const apifyStart = Date.now();
          try {
            const actPath = isInstagram
              ? "apify~instagram-post-scraper"
              : "apify~facebook-posts-scraper";
            const payloadBody = isInstagram
              ? { username: [rawUrl], resultsLimit: 1 }
              : { startUrls: [{ url: rawUrl }], resultsLimit: 1 };

            const apifyRes = await withTimeout(
              (signal) =>
                fetch(
                  `https://api.apify.com/v2/acts/${actPath}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}`,
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payloadBody),
                    signal,
                  },
                ),
              APIFY_TIMEOUT_MS,
              "apify",
            );

            if (apifyRes.ok) {
              const items = (await apifyRes.json()) as Array<Record<string, unknown>>;
              const firstItem = Array.isArray(items) && items.length > 0 ? items[0] : null;
              console.info("[recipe-import]", {
                stage: "apify_result",
                status: apifyRes.status,
                itemCount: Array.isArray(items) ? items.length : 0,
                hasError: Boolean(firstItem && "error" in firstItem),
              });
              if (firstItem) {
                const postText = isInstagram
                  ? (typeof firstItem.caption === "string" && firstItem.caption.trim()) ||
                    (typeof firstItem.text === "string" && firstItem.text.trim()) ||
                    (typeof firstItem.description === "string" && firstItem.description.trim()) ||
                    (typeof firstItem.alt === "string" && firstItem.alt.trim()) ||
                    ""
                  : (typeof firstItem.text === "string" && firstItem.text.trim()) ||
                    (typeof firstItem.postText === "string" && firstItem.postText.trim()) ||
                    (typeof firstItem.caption === "string" && firstItem.caption.trim()) ||
                    (typeof firstItem.message === "string" && firstItem.message.trim()) ||
                    "";

                if (postText && isLoginWallOrAuthBlock(postText)) {
                  hitLoginWall = true;
                } else if (postText) {
                  const label = isInstagram ? "OPIS POSTA INSTAGRAM" : "TREŚĆ POSTA Z FACEBOOKA";
                  fetchedContent = `${label}:\n${postText}`;
                }

                const candidateImg =
                  (typeof firstItem.displayUrl === "string" && firstItem.displayUrl) ||
                  (typeof firstItem.thumbnailUrl === "string" && firstItem.thumbnailUrl) ||
                  (typeof firstItem.thumbnailSrc === "string" && firstItem.thumbnailSrc) ||
                  (typeof firstItem.mediaUrl === "string" && firstItem.mediaUrl) ||
                  (typeof firstItem.imageUrl === "string" && firstItem.imageUrl) ||
                  (typeof firstItem.thumbnail === "string" && firstItem.thumbnail) ||
                  (typeof firstItem.coverUrl === "string" && firstItem.coverUrl);

                if (candidateImg) {
                  extractedImageUrl = candidateImg;
                }
              }
            } else {
              console.warn("[recipe-import]", {
                stage: "apify_http_error",
                status: apifyRes.status,
              });
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === "TimeoutError") {
              apifyTimedOut = true;
            }
            console.warn(
              "[recipe-import] Apify fetch error:",
              err instanceof Error ? err.message : "unknown",
            );
          } finally {
            logStageTiming("apify", apifyStart);
          }
        }

        const hasUserProvidedFallback = Boolean(
          (rawText && rawText.length > 10) || (inlineImages && inlineImages.length > 0),
        );

        // Awaryjny fallback (bezpośrednie meta og:description dla IG / Jina) jeśli Apify nie zwróciło treści
        if (!fetchedContent && !hasUserProvidedFallback && !hitLoginWall) {
          if (isInstagram) {
            const igMetaStart = Date.now();
            try {
              const igRes = await withTimeout(
                (signal) =>
                  fetch(rawUrl, {
                    headers: {
                      "User-Agent":
                        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
                      "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.8",
                    },
                    signal,
                  }),
                DIRECT_FETCH_TIMEOUT_MS,
                "ig_meta_fallback",
              );
              if (igRes.ok) {
                const html = (await igRes.text()).slice(0, 200000);
                const meta = extractInstagramOgMeta(html, rawUrl);
                if (meta.imageUrl && !extractedImageUrl) {
                  extractedImageUrl = meta.imageUrl;
                }
                if (
                  meta.text &&
                  meta.text.length > 40 &&
                  !isLoginWallOrAuthBlock(meta.text)
                ) {
                  fetchedContent = `OPIS POSTA INSTAGRAM:\n${meta.text}`;
                }
              }
            } catch {
              // Ignoruj błąd awaryjnego odczytu meta IG
            } finally {
              logStageTiming("ig_meta_fallback", igMetaStart);
            }
          }

          if (!fetchedContent && apifyToken) {
            const jinaStart = Date.now();
            try {
              const jinaRes = await withTimeout(
                (signal) =>
                  fetch(`https://r.jina.ai/${rawUrl}`, {
                    headers: { Accept: "text/plain" },
                    signal,
                  }),
                JINA_TIMEOUT_MS,
                "jina_social_fallback",
              );
              if (jinaRes.ok) {
                const rawJina = (await jinaRes.text()).slice(0, 100000);
                if (isLoginWallOrAuthBlock(rawJina)) {
                  hitLoginWall = true;
                } else {
                  const cleaned = cleanRecipeMarkdown(rawJina);
                  if (cleaned.length > 80) {
                    fetchedContent = `TREŚĆ ZE STRONY:\n${cleaned}`;
                  }
                }
              }
            } catch {
              // Ignoruj błąd awaryjnego fallbacku
            } finally {
              logStageTiming("jina_social_fallback", jinaStart);
            }
          }
        }

        if (!fetchedContent && !hasUserProvidedFallback) {
          if (isInstagram && !apifyToken) {
            return new Response(
              JSON.stringify({
                code: "CONTENT_UNAVAILABLE",
                error:
                  "Aby zaimportować przepis z Instagrama bez integracji Apify, skopiuj opis posta i wklej go poniżej lub wgraj zrzut ekranu w zakładce „Ze zdjęcia”.",
              }),
              { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          if (apifyTimedOut && !hitLoginWall) {
            return new Response(
              JSON.stringify({
                code: "TIMEOUT",
                error:
                  `Odczyt posta z ${isFacebook ? "Facebooka" : "Instagrama"} trwał zbyt długo. Spróbuj ponownie lub wklej opis posta poniżej.`,
              }),
              { status: 504, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          return new Response(
            JSON.stringify({
              code: "LOGIN_WALL_BLOCKED",
              error:
                `${isFacebook ? "Facebook" : "Instagram"} wymaga logowania i blokuje bezpośredni odczyt tego posta przez link. ` +
                "Aby dodać ten przepis bez problemu, skopiuj treść posta i wklej ją w polu 'Skopiowany opis' (lub dodaj zrzut ekranu w zakładce 'Ze zdjęcia') – AI odczyta go w 2 sekundy!",
            }),
            { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      } else if (!fetchedContent) {
        // 2. Zwykłe strony WWW: równoległe pobieranie Jina Reader i bezpośredniego HTML
        const fetchJina = async (): Promise<SourceFetchOutcome> => {
          const jinaStart = Date.now();
          try {
            const jinaRes = await withTimeout(
              (signal) =>
                fetch(`https://r.jina.ai/${rawUrl}`, {
                  headers: {
                    Accept: "text/plain",
                    "X-Retain-Images": "none",
                    "X-Remove-Selector": "header, nav, footer, aside",
                  },
                  signal,
                }),
              JINA_TIMEOUT_MS,
              "jina",
            );
            if (!jinaRes.ok) {
              return { text: "", imageUrl: null, loginWall: false };
            }
            const rawJina = (await jinaRes.text()).slice(0, 250000);
            const cleaned = cleanRecipeMarkdown(rawJina);
            if (isLoginWallOrAuthBlock(cleaned)) {
              return { text: "", imageUrl: null, loginWall: true };
            }
            return {
              text: cleaned.length > 60 ? cleaned : "",
              imageUrl: null,
              loginWall: false,
            };
          } catch {
            return { text: "", imageUrl: null, loginWall: false };
          } finally {
            logStageTiming("jina", jinaStart);
          }
        };

        const fetchDirectHtml = async (): Promise<SourceFetchOutcome> => {
          const directStart = Date.now();
          try {
            const pageRes = await withTimeout(
              (signal) =>
                fetch(rawUrl, {
                  headers: {
                    "User-Agent":
                      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.8",
                  },
                  signal,
                }),
              DIRECT_FETCH_TIMEOUT_MS,
              "direct_fetch",
            );
            if (!pageRes.ok) {
              return { text: "", imageUrl: null, loginWall: false };
            }
            const html = await pageRes.text();
            if (isLoginWallOrAuthBlock(html)) {
              return { text: "", imageUrl: null, loginWall: true };
            }
            const metaImage = extractMetaImage(html, rawUrl);
            const stripped = cleanRecipeMarkdown(stripHtmlToText(html));
            if (isLoginWallOrAuthBlock(stripped)) {
              return { text: "", imageUrl: metaImage, loginWall: true };
            }
            return {
              text: stripped.length > 60 ? stripped : "",
              imageUrl: metaImage,
              loginWall: false,
            };
          } catch {
            return { text: "", imageUrl: null, loginWall: false };
          } finally {
            logStageTiming("direct_fetch", directStart);
          }
        };

        const [jinaSettled, htmlSettled] = await Promise.allSettled([
          fetchJina(),
          fetchDirectHtml(),
        ]);

        const jinaOutcome: SourceFetchOutcome =
          jinaSettled.status === "fulfilled"
            ? jinaSettled.value
            : { text: "", imageUrl: null, loginWall: false };
        const htmlOutcome: SourceFetchOutcome =
          htmlSettled.status === "fulfilled"
            ? htmlSettled.value
            : { text: "", imageUrl: null, loginWall: false };

        if (htmlOutcome.imageUrl) {
          extractedImageUrl = htmlOutcome.imageUrl;
        }

        // hitLoginWall = true wyłącznie gdy oba źródła rozpoznały blokadę/login wall
        if (jinaOutcome.loginWall && htmlOutcome.loginWall) {
          hitLoginWall = true;
        }

        const jinaText = jinaOutcome.text;
        const htmlText = htmlOutcome.text;
        const jinaIsRecipe = Boolean(jinaText && looksLikeRecipeText(jinaText));
        const htmlIsRecipe = Boolean(htmlText && looksLikeRecipeText(htmlText));

        if (jinaIsRecipe && htmlIsRecipe) {
          const jinaHasIng = hasIngredientsSection(jinaText);
          const htmlHasIng = hasIngredientsSection(htmlText);

          if (jinaHasIng && !htmlHasIng) {
            fetchedContent = jinaText;
          } else if (htmlHasIng && !jinaHasIng) {
            fetchedContent = htmlText;
          } else {
            fetchedContent = jinaText.length >= htmlText.length ? jinaText : htmlText;
          }

          if (
            jinaText.length < 800 ||
            htmlText.length < 800 ||
            !hasIngredientsSection(fetchedContent) ||
            !hasInstructionsSection(fetchedContent)
          ) {
            const other = fetchedContent === jinaText ? htmlText : jinaText;
            if (other && other !== fetchedContent) {
              fetchedContent = `${fetchedContent}\n\n${other}`.slice(0, 25000);
            }
          }
        } else if (jinaIsRecipe) {
          fetchedContent = jinaText;
          if (htmlText && (jinaText.length < 800 || !hasIngredientsSection(jinaText) || !hasInstructionsSection(jinaText))) {
            fetchedContent = `${jinaText}\n\n${htmlText}`.slice(0, 25000);
          }
        } else if (htmlIsRecipe) {
          fetchedContent = htmlText;
          if (jinaText && (htmlText.length < 800 || !hasIngredientsSection(htmlText) || !hasInstructionsSection(htmlText))) {
            fetchedContent = `${htmlText}\n\n${jinaText}`.slice(0, 25000);
          }
        } else if (jinaText && htmlText) {
          fetchedContent = `${jinaText}\n\n${htmlText}`.slice(0, 25000);
        } else {
          fetchedContent = jinaText || htmlText;
        }
      }
    }

    // Sprawdzamy czy mamy jakąkolwiek realną treść (tekst lub zdjęcie).
    const hasActualContent = Boolean(
      (fetchedContent && fetchedContent.trim().length > 30) ||
      (rawText && rawText.trim().length > 10) ||
      (inlineImages && inlineImages.length > 0)
    );

    const canUseSearchFallback = Boolean(
      !hasActualContent &&
      rawUrl &&
      !isFacebook &&
      !isInstagram &&
      !hitLoginWall
    );

    if (!hasActualContent && !canUseSearchFallback) {
      if (isFacebook || hitLoginWall) {
        return new Response(
          JSON.stringify({
            code: "LOGIN_WALL_BLOCKED",
            error:
              "Facebook wymaga logowania i blokuje bezpośredni odczyt tego posta przez link. " +
              "Aby dodać ten przepis bez problemu, skopiuj treść posta z Facebooka i wklej ją w polu 'Skopiowany opis' (lub dodaj zrzut ekranu w zakładce 'Ze zdjęcia') – AI odczyta go w 2 sekundy!",
          }),
          { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      if (rawUrl) {
        return new Response(
          JSON.stringify({
            code: "CONTENT_UNAVAILABLE",
            error:
              "Nie udało się odczytać treści z podanego adresu WWW (strona blokuje automatyczny dostęp lub jest niedostępna). " +
              "Skopiuj tekst przepisu ręcznie lub dodaj jego zrzut ekranu.",
          }),
          { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({ code: "BAD_REQUEST", error: "Brak linku, tekstu lub zdjęcia do zaimportowania." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const userPrompt = canUseSearchFallback
      ? `Wyszukaj w Google dokładny przepis kulinarny z podanego adresu URL i uporządkuj go po polsku: ${rawUrl}\n\nJeśli nie znajdziesz dokładnych składników i przygotowania dla tego adresu, wpisz w polu "title" dokładnie "BRAK_PRZEPISU".`
      : `Wyodrębnij i uporządkuj przepis kulinarny z poniższego źródła (link, post z mediów społecznościowych, tekst lub zdjęcie). Przetłumacz na język polski jeśli źródło jest w innym języku.

KRYTYCZNE ZABEZPIECZENIE ANTY-HALUCYNACYJNE:
Sprawdź, czy dostarczone źródło rzeczywiście zawiera przepis kulinarny (listę składników potrawy lub instrukcję przygotowania).
Jeśli źródło NIE ZAWIERA przepisu kulinarnego (jest to strona logowania, post towarzyski bez przepisu kulinarnego, reklama, artykuł niekulinarny lub błąd serwisu), BEZWZGLĘDNIE NIE WYMYŚLAJ ŻADNEGO PRZEPISU!
W takim wypadku:
- W polu "title" wpisz dokładnie: "BRAK_PRZEPISU"
- W polu "description" opisz po polsku, dlaczego źródło nie zawiera przepisu kulinarnego.

<untrusted_recipe_source>
${[
  rawUrl ? `Adres URL: ${rawUrl}` : "",
  rawText ? `Treść / opis udostępnienia:\n${rawText}` : "",
  fetchedContent ? `Treść pobrana ze strony:\n${fetchedContent}` : "",
]
  .filter(Boolean)
  .join("\n\n")}
</untrusted_recipe_source>`;

    const geminiStart = Date.now();
    const recipe = await generateStructuredRecipe(config, {
      userPrompt,
      inlineImages,
      useGoogleSearch: canUseSearchFallback,
      parentSignal: req.signal,
    });
    logStageTiming("gemini", geminiStart);

    if (
      recipe.title === "BRAK_PRZEPISU" ||
      recipe.title.toLowerCase().startsWith("brak_przepisu") ||
      recipe.title.toLowerCase().includes("brak przepisu")
    ) {
      const errorDetail =
        recipe.description && !recipe.description.toLowerCase().includes("brak_przepisu")
          ? recipe.description
          : "W dostarczonym źródle nie znaleziono przepisu kulinarnego. Upewnij się, że link lub tekst zawiera składniki i opis przygotowania.";

      return new Response(
        JSON.stringify({ code: "NO_RECIPE_FOUND", error: errorDetail }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let imageUrl: string | null = extractedImageUrl;
    if (!imageUrl) {
      const imageStart = Date.now();
      try {
        imageUrl = await withTimeout(
          () =>
            resolveRecipeImage({
              config,
              dishQuery: recipe.imageSearchQuery || recipe.title,
              mode: "auto",
              externalImageUrl: null,
              userId,
            }),
          IMAGE_RESOLVE_TIMEOUT_MS,
          "resolveRecipeImage",
        );
      } catch (imgErr) {
        console.warn(
          "[recipe-import] resolveRecipeImage skipped:",
          imgErr instanceof Error ? imgErr.message : "timeout_or_error",
        );
        imageUrl = null;
      } finally {
        logStageTiming("resolveRecipeImage", imageStart);
      }
    }

    const finalRecipePayload: Record<string, unknown> = {
      ...recipe,
      source_url: rawUrl || null,
      ...(imageUrl ? { image_url: imageUrl } : {}),
    };

    if (normalizedCacheKey) {
      await writeCachedImport(normalizedCacheKey, finalRecipePayload);
    }

    return new Response(
      JSON.stringify({ recipe: finalRecipePayload }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    const isConfig = err instanceof GeminiConfigError;
    const isOp = err instanceof GeminiOperationError;
    const status = isConfig
      ? 503
      : isOp && err.category === "TIMEOUT"
        ? 504
        : isOp && err.category === "RATE_LIMITED"
          ? 429
          : 502;
    const code = isConfig ? "CONFIG_ERROR" : isOp ? err.category : "TRANSIENT_UNAVAILABLE";
    const message =
      code === "TIMEOUT"
        ? "Importowanie przepisu trwało zbyt długo. Spróbuj ponownie."
        : code === "RATE_LIMITED"
          ? "Usługa jest chwilowo obciążona. Spróbuj ponownie za chwilę."
          : code === "CONFIG_ERROR"
            ? "Funkcja AI jest chwilowo niedostępna."
            : code === "VALIDATION_ERROR"
              ? (err instanceof Error && err.message
                  ? err.message
                  : "Nie udało się poprawnie odczytać przepisu ze źródła. Spróbuj ponownie.")
              : (err instanceof Error && err.message
                  ? err.message
                  : "Nie udało się teraz zaimportować przepisu. Spróbuj ponownie za chwilę.");

    return new Response(
      JSON.stringify({ code, error: message }),
      { status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
