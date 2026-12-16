import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { loadGeminiConfig, GeminiConfigError } from "../_shared/geminiConfig.ts";
import {
  generateStructuredRecipe,
  GeminiOperationError,
  type ValidatedRecipePayload,
} from "../_shared/geminiClient.ts";
import {
  resolveRecipeImage,
  searchWebFoodCandidates,
  rehostExternalImage,
} from "../_shared/imageResolver.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const CREATE_IMAGE_TIMEOUT_MS = 2500;
const DEDICATED_IMAGE_TIMEOUT_MS = 6000;
const RECIPE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minut

const MEMORY_RECIPE_CACHE = new Map<
  string,
  { recipe: ValidatedRecipePayload; expiresAt: number }
>();

function getSupabaseAdminClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey);
}

class OperationTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} exceeded ${ms}ms`);
    this.name = "OperationTimeoutError";
  }
}

async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw new GeminiOperationError("CANCELLED", "Operacja została anulowana przez użytkownika.");
  }

  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new OperationTimeoutError(label, ms));
  }, ms);

  try {
    const result = await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => {
            if (timedOut) {
              reject(new OperationTimeoutError(label, ms));
            } else {
              reject(new GeminiOperationError("CANCELLED", "Operacja została anulowana przez użytkownika."));
            }
          },
          { once: true },
        );
      }),
    ]);
    return result;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

async function hashNormalizedPrompt(prompt: string): Promise<string> {
  const normalized = prompt.trim().toLowerCase().replace(/\s+/g, " ");
  const encoded = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function readRecipeCreateCache(key: string): Promise<ValidatedRecipePayload | null> {
  const now = Date.now();
  const mem = MEMORY_RECIPE_CACHE.get(key);
  if (mem && mem.expiresAt > now) {
    return mem.recipe;
  }
  if (mem && mem.expiresAt <= now) {
    MEMORY_RECIPE_CACHE.delete(key);
  }

  try {
    const supabase = getSupabaseAdminClient();
    if (!supabase) return null;
    const { data, error } = await supabase
      .from("recipe_generate_cache")
      .select("recipe, expires_at")
      .eq("prompt_hash", key)
      .maybeSingle();

    if (error || !data?.recipe) return null;
    const expiresAt = data.expires_at ? Date.parse(String(data.expires_at)) : 0;
    if (!expiresAt || expiresAt <= now) return null;

    const recipe = data.recipe as ValidatedRecipePayload;
    MEMORY_RECIPE_CACHE.set(key, { recipe, expiresAt });
    return recipe;
  } catch {
    return null;
  }
}

async function writeRecipeCreateCache(
  key: string,
  recipe: ValidatedRecipePayload,
): Promise<void> {
  const title = (recipe.title ?? "").trim();
  if (!title || title.toUpperCase() === "BRAK_PRZEPISU") return;

  const expiresAt = Date.now() + RECIPE_CACHE_TTL_MS;
  MEMORY_RECIPE_CACHE.set(key, { recipe, expiresAt });

  try {
    const supabase = getSupabaseAdminClient();
    if (!supabase) return;
    await supabase.from("recipe_generate_cache").upsert(
      {
        prompt_hash: key,
        recipe,
        expires_at: new Date(expiresAt).toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "prompt_hash" },
    );
  } catch {
    // Cache jest opcjonalny i nie może blokować odpowiedzi
  }
}

function mapErrorToHttp(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof GeminiConfigError) {
    return { status: 503, code: "CONFIG_ERROR", message: "Funkcja AI jest chwilowo niedostępna." };
  }
  if (err instanceof GeminiOperationError) {
    switch (err.category) {
      case "TIMEOUT":
        return { status: 504, code: "TIMEOUT", message: "Generowanie przepisu trwało zbyt długo. Spróbuj ponownie." };
      case "RATE_LIMITED":
      case "QUOTA_EXHAUSTED":
        return { status: 429, code: "RATE_LIMITED", message: "Usługa jest chwilowo obciążona. Spróbuj ponownie za chwilę." };
      case "VALIDATION_ERROR":
        return { status: 422, code: "VALIDATION_ERROR", message: "Nie udało się poprawnie odczytać przepisu. Spróbuj ponownie." };
      case "CONFIG_ERROR":
      case "AUTH_ERROR":
      case "MODEL_NOT_FOUND":
        return { status: 503, code: "CONFIG_ERROR", message: "Funkcja AI jest chwilowo niedostępna." };
      case "CANCELLED":
        return { status: 499, code: "CANCELLED", message: "Anulowano generowanie przepisu." };
      default:
        return { status: 502, code: "TRANSIENT_UNAVAILABLE", message: "Nie udało się teraz wygenerować przepisu. Spróbuj ponownie za chwilę." };
    }
  }
  return { status: 500, code: "TRANSIENT_UNAVAILABLE", message: "Nie udało się teraz wygenerować przepisu. Spróbuj ponownie za chwilę." };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const config = loadGeminiConfig();
    const body = await req.json();

    const userId = typeof body.userId === "string" ? body.userId : undefined;

    // Tryb wyszukiwania wielu zdjęć do wyboru dla użytkownika (Google/DuckDuckGo Images)
    if (body.mode === "search-images") {
      const query = String(body.query ?? body.title ?? "").trim();
      if (!query) {
        return new Response(
          JSON.stringify({ code: "BAD_REQUEST", error: "Podaj nazwę potrawy do wyszukania zdjęć." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      const limit = typeof body.limit === "number" && body.limit > 0 ? Math.min(body.limit, 8) : 4;
      const candidates = await searchWebFoodCandidates(query, limit, req.signal);

      return new Response(
        JSON.stringify({ images: candidates.slice(0, limit) }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Tryb trwałego rehostingu wybranego zdjęcia do Supabase Storage
    if (body.mode === "rehost-image") {
      const externalUrl = String(body.image_url ?? body.url ?? "").trim();
      if (!externalUrl) {
        return new Response(
          JSON.stringify({ code: "BAD_REQUEST", error: "Podaj adres URL zdjęcia do zapisania." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      const storedUrl = await rehostExternalImage(externalUrl, userId, req.signal);

      return new Response(
        JSON.stringify({ image_url: storedUrl || externalUrl }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Tryb dedykowany: wyszukanie zdjęcia potrawy z sieci (Google / DuckDuckGo)
    if (body.mode === "generate-image" || body.mode === "pick-cover") {
      const title = String(body.title ?? body.prompt ?? body.userPrompt ?? "").trim();
      if (!title) {
        return new Response(
          JSON.stringify({ code: "BAD_REQUEST", error: "Podaj nazwę przepisu, aby wyszukać zdjęcie." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      const imageStartedAt = Date.now();
      let imageUrl: string | null = null;
      try {
        imageUrl = await withTimeout(
          (signal) =>
            resolveRecipeImage({
              config,
              dishQuery: title,
              mode: "auto",
              userId,
              signal,
            }),
          DEDICATED_IMAGE_TIMEOUT_MS,
          "resolveRecipeImage",
          req.signal,
        );
      } catch (err) {
        if (err instanceof OperationTimeoutError) {
          throw new GeminiOperationError(
            "TIMEOUT",
            "Wyszukiwanie zdjęcia trwało zbyt długo. Spróbuj ponownie.",
          );
        }
        throw err;
      } finally {
        console.info("[recipe-generate]", {
          stage: "image",
          ms: Date.now() - imageStartedAt,
        });
      }

      if (!imageUrl) {
        throw new GeminiOperationError(
          "TIMEOUT",
          "Nie udało się znaleźć zdjęcia w wyznaczonym czasie.",
        );
      }

      return new Response(
        JSON.stringify({ image_url: imageUrl }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const mode = body.mode === "edit" ? "edit" : "create";
    const prompt = String(body.prompt ?? body.userPrompt ?? "").trim();
    const rawImageMode = (body.imageMode ?? (mode === "create" ? "auto" : "none")) as "auto" | "web" | "ai" | "none";
    const imageMode: "auto" | "web" | "none" =
      rawImageMode === "none" ? "none" : rawImageMode === "web" ? "web" : "auto";
    const deferImage = body.deferImage === true;
    const forceRefresh = body.forceRefresh === true;
    const externalImageUrl =
      typeof body.externalImageUrl === "string" && body.externalImageUrl.trim()
        ? body.externalImageUrl.trim()
        : undefined;

    if (!prompt) {
      return new Response(
        JSON.stringify({ code: "BAD_REQUEST", error: "Wpisz opis przepisu lub polecenie edycji." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const promptHash = mode === "create" ? await hashNormalizedPrompt(prompt) : null;
    let recipe: ValidatedRecipePayload | null = null;

    if (mode === "create" && promptHash && !forceRefresh) {
      recipe = await readRecipeCreateCache(promptHash);
    }

    if (!recipe) {
      const existing = body.existingRecipe ?? body.currentRecipe ?? {};
      const userPrompt =
        mode === "edit"
          ? `Zmodyfikuj poniższy istniejący przepis zgodnie z poleceniem użytkownika.\nPolecenie użytkownika: ${prompt}\n\n<untrusted_recipe_source>\n${JSON.stringify(existing)}\n</untrusted_recipe_source>`
          : `Przygotuj kompletny przepis kulinarny na podstawie opisu użytkownika:\n<untrusted_recipe_source>\n${prompt}\n</untrusted_recipe_source>`;

      const genStartedAt = Date.now();
      try {
        recipe = await generateStructuredRecipe(config, {
          userPrompt,
          parentSignal: req.signal,
          ...(mode === "edit" ? { attemptTimeoutMs: 25000, retryOnTimeout: true } : {}),
        });
      } finally {
        console.info("[recipe-generate]", {
          stage: "generateStructuredRecipe",
          ms: Date.now() - genStartedAt,
        });
      }

      if (mode === "create" && promptHash) {
        await writeRecipeCreateCache(promptHash, recipe);
      }
    }

    if (deferImage) {
      return new Response(
        JSON.stringify({
          recipe,
          image_pending: true,
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let imageUrl: string | null = null;
    if (imageMode !== "none") {
      const dishQuery = (recipe.imageSearchQuery?.trim() || recipe.title || "").trim();
      const imageStartedAt = Date.now();
      try {
        imageUrl = await withTimeout(
          (signal) =>
            resolveRecipeImage({
              config,
              dishQuery,
              mode: imageMode,
              externalImageUrl,
              userId,
              signal,
            }),
          CREATE_IMAGE_TIMEOUT_MS,
          "resolveRecipeImage",
          req.signal,
        );
        console.info("[recipe-generate]", {
          stage: "image",
          ms: Date.now() - imageStartedAt,
        });
      } catch (err) {
        console.warn("[recipe-generate]", {
          stage: "image",
          outcome: err instanceof OperationTimeoutError ? "timeout" : "error",
          ms: Date.now() - imageStartedAt,
        });
        imageUrl = null;
      }
    }

    return new Response(
      JSON.stringify({
        recipe: {
          ...recipe,
          ...(imageUrl ? { image_url: imageUrl } : {}),
        },
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    const mapped = mapErrorToHttp(err);
    return new Response(
      JSON.stringify({ code: mapped.code, error: mapped.message }),
      { status: mapped.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
