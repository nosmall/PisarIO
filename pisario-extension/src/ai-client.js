/**
 * OpenAI-kompatibilní HTTP/SSE klient s dvoustupňovým timeoutem (connect -> first-byte),
 * podporou okamžitého zrušení (AbortSignal) a automatickým Fallback řetězcem.
 */
import { LIMITS, OPENROUTER_HEADERS, REASONING_EFFORTS } from "./core/defaults.js";
import { resolveEffectiveOutputFormat } from "./core/config-schema.js";
import { isOpenRouterUrl, validateProfileBaseUrl } from "./core/domain-utils.js";
import { buildMessages, cleanModelOutput } from "./core/prompt-guard.js";
import {
  extractFinishReason,
  extractModelFromPayload,
  extractTextFromJsonPayload,
  extractUsageFromPayload,
  hasReasoningActivity,
  mapHttpError,
  readErrorSnippet,
  readSseCompletion
} from "./core/sse-parser.js";

const ABORT_REASON = Object.freeze({
  USER_CANCELLED: "USER_CANCELLED",
  CONNECT_TIMEOUT: "CONNECT_TIMEOUT",
  FIRST_BYTE_TIMEOUT: "FIRST_BYTE_TIMEOUT",
  STREAM_STALL: "STREAM_STALL",
  TOTAL_TIMEOUT: "TOTAL_TIMEOUT"
});

const VALID_REASONING_EFFORTS = new Set(Object.values(REASONING_EFFORTS));
const STREAM_OPTIONS_ERROR_RE = /stream_options|include_usage/i;
const REASONING_ERROR_RE = /reasoning|thinking|effort/i;
const MAX_PARAM_FALLBACK_RETRIES = 3;

export class PisarClientError extends Error {
  constructor(message, { code = "AI_ERROR", retryable = true, failures = [] } = {}) {
    super(message);
    this.name = "PisarClientError";
    this.code = code;
    this.retryable = retryable;
    this.failures = Array.isArray(failures) ? failures : [];
  }
}

export function resolveProviderKind(urlInfo) {
  if (urlInfo?.isOpenRouter) {
    return "openrouter";
  }
  if (urlInfo?.isLocalOrLan) {
    return "local";
  }
  return "cloud";
}

/**
 * Určí efektivní úroveň skrytého uvažování (`reasoningEffort`) pro daný AI profil.
 * Pro OpenRouter bez platné hodnoty automaticky volí `none`, pro ostatní endpointy `default`.
 */
export function resolveProfileReasoningEffort(profile, urlInfo) {
  const raw =
    typeof profile?.reasoningEffort === "string"
      ? profile.reasoningEffort.trim().toLowerCase()
      : "";
  if (VALID_REASONING_EFFORTS.has(raw)) {
    return raw;
  }
  const isOpenRouter =
    typeof urlInfo?.isOpenRouter === "boolean"
      ? urlInfo.isOpenRouter
      : isOpenRouterUrl(profile?.baseUrl);
  return isOpenRouter ? REASONING_EFFORTS.NONE : REASONING_EFFORTS.DEFAULT;
}

/**
 * Doplní do těla chat/completions dotazu pole pro řízení skrytého uvažování.
 * Při `default` nic nepřidává; pro OpenRouter používá `reasoning: { effort }`,
 * pro ostatní OpenAI-kompatibilní servery `reasoning_effort`.
 */
export function applyReasoningFields(body, effort, urlInfo) {
  if (!body || typeof body !== "object") {
    return body;
  }
  const normalized =
    typeof effort === "string" ? effort.trim().toLowerCase() : "";
  if (
    !normalized ||
    normalized === REASONING_EFFORTS.DEFAULT ||
    !VALID_REASONING_EFFORTS.has(normalized)
  ) {
    return body;
  }
  if (urlInfo?.isOpenRouter) {
    body.reasoning = { effort: normalized };
  } else {
    body.reasoning_effort = normalized;
  }
  return body;
}

/**
 * Určí uspořádaný seznam AI profilů k vyzkoušení pro danou šablonu.
 * Respektuje volbu `template.allowFallback === false` pro striktní lokální soukromí.
 */
export function resolveProfileChain(settings, template) {
  const profileMap = new Map(
    (settings.profiles ?? []).map((profile) => [profile.id, profile])
  );

  const isConfigured = (profile) =>
    Boolean(
      profile &&
        profile.enabled &&
        String(profile.baseUrl ?? "").trim() &&
        String(profile.model ?? "").trim()
    );

  const ordered = [];
  const added = new Set();

  if (template?.profileId) {
    const pinned = profileMap.get(template.profileId);
    if (!pinned) {
      throw new PisarClientError("Šablona odkazuje na neexistující AI profil.", {
        code: "INVALID_PROFILE",
        retryable: false
      });
    }

    if (template.allowFallback === false) {
      if (!isConfigured(pinned)) {
        throw new PisarClientError(
          `Profil "${pinned.name}" je vypnutý nebo nemá vyplněný model/URL (fallback je u šablony zakázán).`,
          { code: "STRICT_PROFILE_UNAVAILABLE", retryable: false }
        );
      }
      return [pinned];
    }

    if (isConfigured(pinned)) {
      ordered.push(pinned);
      added.add(pinned.id);
    }
  }

  for (const id of settings.fallbackChain ?? []) {
    if (added.has(id)) {
      continue;
    }
    const candidate = profileMap.get(id);
    if (isConfigured(candidate)) {
      ordered.push(candidate);
      added.add(candidate.id);
    }
  }

  if (ordered.length === 0) {
    throw new PisarClientError(
      "Není aktivní žádný platně nastavený AI profil. Zkontroluj Nastavení PísařIO.",
      { code: "NO_ACTIVE_PROFILES", retryable: false }
    );
  }

  return ordered;
}

function buildRequestHeaders(profile, urlInfo) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json"
  };

  if (profile.apiKey) {
    headers.Authorization = `Bearer ${profile.apiKey}`;
  }

  if (urlInfo.isOpenRouter) {
    headers["HTTP-Referer"] = OPENROUTER_HEADERS["HTTP-Referer"];
    headers["X-Title"] = OPENROUTER_HEADERS["X-Title"];
  }

  return headers;
}

function mapAbortError(abortReason, connectTimeoutMs, firstByteTimeoutMs) {
  if (abortReason === ABORT_REASON.USER_CANCELLED) {
    return new PisarClientError("Akce byla zrušena uživatelem.", {
      code: ABORT_REASON.USER_CANCELLED,
      retryable: false
    });
  }
  if (abortReason === ABORT_REASON.CONNECT_TIMEOUT) {
    return new PisarClientError(
      `Server neodpověděl v limitu připojení (${connectTimeoutMs} ms).`,
      { code: ABORT_REASON.CONNECT_TIMEOUT }
    );
  }
  if (abortReason === ABORT_REASON.FIRST_BYTE_TIMEOUT) {
    return new PisarClientError(
      `Model neposlal první slovo do ${Math.round(firstByteTimeoutMs / 1000)} s.`,
      { code: ABORT_REASON.FIRST_BYTE_TIMEOUT }
    );
  }
  if (abortReason === ABORT_REASON.STREAM_STALL) {
    return new PisarClientError("Přenos odpovědi z AI serveru se zasekl.", {
      code: ABORT_REASON.STREAM_STALL
    });
  }
  if (abortReason === ABORT_REASON.TOTAL_TIMEOUT) {
    return new PisarClientError("Překročen maximální čas požadavku.", {
      code: ABORT_REASON.TOTAL_TIMEOUT
    });
  }
  return null;
}

/**
 * Provede jeden AI dotaz na konkrétní profil s dvoustupňovým AbortController timeoutem.
 */
export async function callProfileCompletion(
  profile,
  messages,
  {
    temperature = 0.2,
    maxTokens = null,
    externalSignal = null,
    fetchImpl = globalThis.fetch
  } = {}
) {
  const urlInfo = validateProfileBaseUrl(profile?.baseUrl);
  if (!urlInfo.ok) {
    throw new PisarClientError(urlInfo.error, { code: "INVALID_URL" });
  }
  if (!String(profile?.model ?? "").trim()) {
    throw new PisarClientError("Profil nemá vyplněný název modelu.", {
      code: "MISSING_MODEL"
    });
  }
  if (urlInfo.isOpenRouter && !profile.apiKey) {
    throw new PisarClientError("Chybí API klíč pro OpenRouter.", {
      code: "MISSING_API_KEY"
    });
  }

  const controller = new AbortController();
  let abortReason = null;
  const triggerAbort = (reason) => {
    if (abortReason) return;
    abortReason = reason;
    controller.abort(reason);
  };

  if (externalSignal?.aborted) {
    throw mapAbortError(ABORT_REASON.USER_CANCELLED, 0, 0);
  }

  const onExternalAbort = () => triggerAbort(ABORT_REASON.USER_CANCELLED);
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const connectTimeoutMs = Math.max(
    LIMITS.MIN_TIMEOUT_MS,
    Number(profile.connectTimeoutMs) || 2500
  );
  const firstByteTimeoutMs = Math.max(
    connectTimeoutMs,
    Number(profile.firstByteTimeoutMs) || 10000
  );
  const stallTimeoutMs = Math.max(firstByteTimeoutMs, LIMITS.STREAM_STALL_TIMEOUT_MS);

  let connectTimer = null;
  let firstByteTimer = null;
  let stallTimer = null;
  let totalTimer = null;

  const resetStallTimer = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => triggerAbort(ABORT_REASON.STREAM_STALL), stallTimeoutMs);
  };

  const baseRequestBody = {
    model: profile.model.trim(),
    messages,
    temperature,
    stream: true
  };
  if (Number.isInteger(maxTokens) && maxTokens > 0) {
    baseRequestBody.max_tokens = maxTokens;
  }
  if (urlInfo.isOpenRouter && profile.denyDataCollection) {
    baseRequestBody.provider = { data_collection: "deny" };
  }

  const startedAt = Date.now();
  const providerKind = resolveProviderKind(urlInfo);
  const sendCompletionRequest = (includeStreamOptions, reasoningEffort) => {
    const body = { ...baseRequestBody };
    if (includeStreamOptions) {
      body.stream_options = { include_usage: true };
    }
    applyReasoningFields(body, reasoningEffort, urlInfo);
    return fetchImpl(`${urlInfo.normalizedUrl}/chat/completions`, {
      method: "POST",
      headers: buildRequestHeaders(profile, urlInfo),
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error"
    });
  };

  try {
    totalTimer = setTimeout(
      () => triggerAbort(ABORT_REASON.TOTAL_TIMEOUT),
      LIMITS.MAX_TOTAL_REQUEST_MS
    );

    // OpenRouter vrací usage i cost automaticky; u ostatních OpenAI-kompatibilních serverů žádáme include_usage
    let includeStreamOptions = !urlInfo.isOpenRouter;
    let activeReasoningEffort = resolveProfileReasoningEffort(profile, urlInfo);
    let response = null;

    for (let attempt = 0; attempt <= MAX_PARAM_FALLBACK_RETRIES; attempt += 1) {
      connectTimer = setTimeout(
        () => triggerAbort(ABORT_REASON.CONNECT_TIMEOUT),
        connectTimeoutMs
      );
      response = await sendCompletionRequest(includeStreamOptions, activeReasoningEffort);
      clearTimeout(connectTimer);
      connectTimer = null;

      if (response.ok) {
        break;
      }

      const snippet = await readErrorSnippet(response);
      const isParamError = response.status === 400 || response.status === 422;
      let shouldRetry = false;

      if (isParamError && attempt < MAX_PARAM_FALLBACK_RETRIES) {
        // Bezpečný fallback pro starší/nestandardní proxy servery odmítající stream_options
        if (includeStreamOptions && STREAM_OPTIONS_ERROR_RE.test(snippet)) {
          includeStreamOptions = false;
          shouldRetry = true;
        }
        // Bezpečný fallback při odmítnutí parametru reasoning / thinking (none -> minimal -> default)
        if (
          activeReasoningEffort !== REASONING_EFFORTS.DEFAULT &&
          REASONING_ERROR_RE.test(snippet)
        ) {
          activeReasoningEffort =
            activeReasoningEffort === REASONING_EFFORTS.NONE
              ? REASONING_EFFORTS.MINIMAL
              : REASONING_EFFORTS.DEFAULT;
          shouldRetry = true;
        }
      }

      if (!shouldRetry) {
        throw new PisarClientError(mapHttpError(response.status, snippet, urlInfo), {
          code: `HTTP_${response.status}`
        });
      }
    }

    firstByteTimer = setTimeout(
      () => triggerAbort(ABORT_REASON.FIRST_BYTE_TIMEOUT),
      firstByteTimeoutMs
    );

    const contentType = (response.headers?.get("content-type") ?? "").toLowerCase();
    let rawContent = "";
    let sawReasoning = false;
    let finishReason = "";
    let usage = null;
    let resolvedModel = profile.model.trim();

    if (contentType.includes("text/event-stream") && response.body?.getReader) {
      rawContent = await readSseCompletion(response, {
        onFirstToken: () => {
          clearTimeout(firstByteTimer);
          resetStallTimer();
        },
        onChunk: resetStallTimer,
        onMeta: (meta) => {
          if (meta?.sawReasoning) sawReasoning = true;
          if (meta?.finishReason) finishReason = meta.finishReason;
          if (meta?.usage) usage = meta.usage;
          if (meta?.model) resolvedModel = meta.model;
        },
        createStreamError: (msg, opts) => new PisarClientError(msg, opts)
      });
    } else {
      const payload = await response.json();
      clearTimeout(firstByteTimer);
      sawReasoning = hasReasoningActivity(payload);
      finishReason = extractFinishReason(payload);
      usage = extractUsageFromPayload(payload);
      const jsonModel = extractModelFromPayload(payload);
      if (jsonModel) {
        resolvedModel = jsonModel;
      }
      rawContent = extractTextFromJsonPayload(payload);
    }

    if (!rawContent || !rawContent.trim()) {
      const emptyMsg =
        sawReasoning || finishReason === "length"
          ? "AI model vyčerpal limit tokenů na interní uvažování (reasoning) a nevrátil žádný výsledný text."
          : "AI model vrátil prázdnou odpověď.";
      throw new PisarClientError(emptyMsg, {
        code: "EMPTY_RESPONSE"
      });
    }

    return {
      rawContent,
      latencyMs: Date.now() - startedAt,
      usage,
      model: resolvedModel,
      providerKind
    };
  } catch (err) {
    const mappedAbort = mapAbortError(abortReason, connectTimeoutMs, firstByteTimeoutMs);
    if (mappedAbort) throw mappedAbort;
    if (err instanceof PisarClientError) throw err;

    const msg = urlInfo.isLocalOrLan
      ? "Lokální/LAN AI server neběží nebo je nedostupný."
      : "Síťová chyba při spojení s AI serverem.";
    throw new PisarClientError(msg, { code: "NETWORK_ERROR" });
  } finally {
    clearTimeout(connectTimer);
    clearTimeout(firstByteTimer);
    clearTimeout(stallTimer);
    clearTimeout(totalTimer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Spustí šablonu s automatickým Fallback řetězcem a post-processing očištěním výstupu.
 */
export async function executeWithFallback(
  settings,
  template,
  userText,
  { signal = null, fetchImpl = globalThis.fetch } = {}
) {
  const chain = resolveProfileChain(settings, template);
  const outputFormat = resolveEffectiveOutputFormat(settings, template);
  const messages = buildMessages(template.instruction, userText, { outputFormat });
  const failures = [];

  for (let index = 0; index < chain.length; index += 1) {
    const profile = chain[index];
    try {
      const { rawContent, latencyMs, usage, model, providerKind } =
        await callProfileCompletion(profile, messages, {
          temperature: template.temperature ?? 0.2,
          externalSignal: signal,
          fetchImpl
        });

      const cleaned = cleanModelOutput(rawContent, userText);
      if (!cleaned) {
        throw new PisarClientError("Po očištění výstupu zůstal prázdný text.");
      }

      return {
        text: cleaned,
        outputFormat,
        profileId: profile.id,
        profileName: profile.name,
        model,
        providerKind,
        usage,
        usedFallback: index > 0,
        latencyMs,
        failures
      };
    } catch (err) {
      if (err instanceof PisarClientError && err.code === ABORT_REASON.USER_CANCELLED) {
        throw err;
      }
      const urlCheck = validateProfileBaseUrl(profile?.baseUrl);
      failures.push({
        profileId: profile.id,
        profileName: profile.name,
        model: String(profile?.model ?? "").trim(),
        providerKind: urlCheck.ok ? resolveProviderKind(urlCheck) : "cloud",
        reason: err instanceof Error ? err.message : "Neznámá chyba"
      });
    }
  }

  const summary = failures.map((f) => `${f.profileName}: ${f.reason}`).join(" | ");
  throw new PisarClientError(summary || "Všechny AI profily selhaly.", {
    code: "ALL_PROFILES_FAILED",
    retryable: false,
    failures
  });
}

/**
 * Otestuje spojení s jedním AI profilem z Options stránky a vrátí latenci v ms.
 */
export async function testProfileConnection(profile, { fetchImpl = globalThis.fetch } = {}) {
  const startedAt = Date.now();
  const testProfile = {
    ...profile,
    connectTimeoutMs: Math.max(
      Number(profile?.connectTimeoutMs) || 0,
      LIMITS.TEST_CONNECT_TIMEOUT_MS
    ),
    firstByteTimeoutMs: Math.max(
      Number(profile?.firstByteTimeoutMs) || 0,
      LIMITS.TEST_FIRST_BYTE_TIMEOUT_MS
    )
  };

  try {
    const { rawContent, latencyMs, usage, model, providerKind } =
      await callProfileCompletion(
        testProfile,
        [{ role: "user", content: "Odpověz pouze slovem OK." }],
        { temperature: 0, maxTokens: LIMITS.TEST_MAX_TOKENS, fetchImpl }
      );
    return {
      ok: true,
      latencyMs,
      usage,
      model,
      providerKind,
      reply: cleanModelOutput(rawContent, "").slice(0, 60)
    };
  } catch (err) {
    const urlCheck = validateProfileBaseUrl(profile?.baseUrl);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      model: String(profile?.model ?? "").trim(),
      providerKind: urlCheck.ok ? resolveProviderKind(urlCheck) : "cloud",
      error: err instanceof Error ? err.message : "Test spojení selhal."
    };
  }
}

/**
 * Načte seznam dostupných modelů ze standardního endpointu GET {baseUrl}/models.
 */
export async function fetchProfileModels(profile, { fetchImpl = globalThis.fetch } = {}) {
  const urlInfo = validateProfileBaseUrl(profile?.baseUrl);
  if (!urlInfo.ok) {
    return { ok: false, models: [], error: urlInfo.error };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.MODELS_FETCH_TIMEOUT_MS);

  try {
    const headers = { Accept: "application/json" };
    if (profile?.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`;
    if (urlInfo.isOpenRouter) {
      headers["HTTP-Referer"] = OPENROUTER_HEADERS["HTTP-Referer"];
      headers["X-Title"] = OPENROUTER_HEADERS["X-Title"];
    }

    const response = await fetchImpl(`${urlInfo.normalizedUrl}/models`, {
      method: "GET",
      headers,
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error"
    });

    if (!response.ok) {
      const snippet = await readErrorSnippet(response);
      return { ok: false, models: [], error: mapHttpError(response.status, snippet, urlInfo) };
    }

    const payload = await response.json();
    const rawItems = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];

    const byId = new Map();
    for (const item of rawItems) {
      const id = String(
        typeof item === "string" ? item : item?.id ?? item?.name ?? ""
      ).trim();
      if (!id || byId.has(id)) {
        continue;
      }
      const label =
        typeof item === "object" && typeof item?.name === "string"
          ? item.name.trim()
          : "";
      byId.set(id, { id, name: label && label !== id ? label : "" });
    }

    // Standardní modely řadíme abecedně, aliasy s prefixem "~" až na konec seznamu
    const modelItems = Array.from(byId.values()).sort((a, b) => {
      const aAlias = a.id.startsWith("~") ? 1 : 0;
      const bAlias = b.id.startsWith("~") ? 1 : 0;
      if (aAlias !== bAlias) {
        return aAlias - bAlias;
      }
      return a.id.localeCompare(b.id);
    });
    const models = modelItems.map((entry) => entry.id);

    return { ok: true, models, modelItems };
  } catch {
    if (controller.signal.aborted) {
      return {
        ok: false,
        models: [],
        error: `Vypršel čas při načítání modelů (${LIMITS.MODELS_FETCH_TIMEOUT_MS} ms).`
      };
    }
    return {
      ok: false,
      models: [],
      error: urlInfo.isLocalOrLan
        ? "Nepodařilo se spojit s lokálním/LAN serverem pro načtení modelů."
        : "Síťová chyba při načítání seznamu modelů."
    };
  } finally {
    clearTimeout(timer);
  }
}
