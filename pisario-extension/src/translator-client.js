/**
 * Klient pro ne-AI překladové šablony PísařIO:
 * - Google Translate Web (`translate_a/single`) s chunkováním a obousměrným CZ ↔ EN režimem
 * - Orchestrace lokálního Chrome Translator API (`auto` / `chrome-local` / `google-web`)
 * - Jednotný dispatcher `executeTemplateAction` pro AI i překladové šablony
 */
import { PisarClientError, executeWithFallback } from "./ai-client.js";
import {
  LIMITS,
  OUTPUT_FORMATS,
  TRANSLATE_ENGINES,
  TRANSLATE_SMART_CS_EN,
  TRANSLATE_SOURCE_AUTO
} from "./core/defaults.js";
import {
  buildGoogleTranslateApiUrl,
  buildGoogleTranslateWebUrl,
  estimateHeuristicLanguage,
  isTranslateTemplate,
  joinTranslatedChunks,
  normalizeLanguageCode,
  parseGoogleTranslatePayload,
  resolveSmartTargetLanguage,
  splitTextIntoTranslateChunks
} from "./core/translator.js";

const ABORT_REASON = Object.freeze({
  USER_CANCELLED: "USER_CANCELLED",
  TRANSLATE_TIMEOUT: "TRANSLATE_TIMEOUT"
});

const GOOGLE_WEB_PROFILE = Object.freeze({
  profileId: "translator-google-web",
  profileName: "Google Translate (Web)",
  modelPrefix: "google-translate"
});

const CHROME_LOCAL_PROFILE = Object.freeze({
  profileId: "translator-chrome-local",
  profileName: "Chrome Překladač (lokální)",
  modelPrefix: "chrome-translator"
});

function buildTranslatorFailure(profile, reason, model = profile.modelPrefix) {
  return {
    profileId: profile.profileId,
    profileName: profile.profileName,
    model,
    providerKind: "translator",
    reason: String(reason || "Překlad selhal.")
  };
}

function createCancelledError() {
  return new PisarClientError("Akce byla zrušena uživatelem.", {
    code: ABORT_REASON.USER_CANCELLED,
    retryable: false
  });
}

function isCancelledError(err) {
  return Boolean(err && err.code === ABORT_REASON.USER_CANCELLED);
}

async function fetchGoogleTranslateChunk(
  chunkText,
  { sourceLang, targetLang, signal, fetchImpl, timeoutMs }
) {
  if (signal?.aborted) {
    throw createCancelledError();
  }

  const safeTimeoutMs = Math.max(
    LIMITS.MIN_TIMEOUT_MS,
    Number(timeoutMs) || LIMITS.TRANSLATE_TIMEOUT_MS
  );
  const controller = new AbortController();
  let abortReason = null;
  const triggerAbort = (reason) => {
    if (abortReason) {
      return;
    }
    abortReason = reason;
    controller.abort(reason);
  };

  const onExternalAbort = () => triggerAbort(ABORT_REASON.USER_CANCELLED);
  signal?.addEventListener("abort", onExternalAbort, { once: true });

  const timer = setTimeout(
    () => triggerAbort(ABORT_REASON.TRANSLATE_TIMEOUT),
    safeTimeoutMs
  );

  const modelLabel = `${GOOGLE_WEB_PROFILE.modelPrefix} (${sourceLang}→${targetLang})`;

  try {
    const url = buildGoogleTranslateApiUrl({
      text: chunkText,
      sourceLang,
      targetLang
    });
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error"
    });

    if (!response.ok) {
      if (response.status === 429) {
        const msg =
          "Google Translate dočasně omezil požadavky (HTTP 429). Zkus to prosím za chvíli nebo použij lokální Chrome překladač / AI šablonu.";
        throw new PisarClientError(msg, {
          code: "HTTP_429",
          failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
        });
      }
      const msg = `Google Translate vrátil chybu HTTP ${response.status}.`;
      throw new PisarClientError(msg, {
        code: `HTTP_${response.status}`,
        failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
      });
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      const msg = "Google Translate vrátil neplatnou JSON odpověď.";
      throw new PisarClientError(msg, {
        code: "INVALID_RESPONSE",
        failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
      });
    }

    try {
      return parseGoogleTranslatePayload(payload);
    } catch (parseErr) {
      const msg =
        parseErr instanceof Error && parseErr.message
          ? parseErr.message
          : "Google Translate vrátil neočekávanou odpověď.";
      throw new PisarClientError(msg, {
        code: "INVALID_RESPONSE",
        failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
      });
    }
  } catch (err) {
    if (abortReason === ABORT_REASON.USER_CANCELLED || signal?.aborted) {
      throw createCancelledError();
    }
    if (abortReason === ABORT_REASON.TRANSLATE_TIMEOUT) {
      const msg = `Google Translate neodpověděl v limitu (${Math.round(safeTimeoutMs / 1000)} s).`;
      throw new PisarClientError(msg, {
        code: ABORT_REASON.TRANSLATE_TIMEOUT,
        failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
      });
    }
    if (err instanceof PisarClientError) {
      throw err;
    }
    const msg = "Síťová chyba při spojení s Google Translate.";
    throw new PisarClientError(msg, {
      code: "NETWORK_ERROR",
      failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg, modelLabel)]
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Přeloží text přes Google Translate Web (`translate_a/single`) s podporou chytrého CZ ↔ EN
 * směru a zachováním původních odstavců i zalomení řádků.
 */
export async function translateWithGoogleWeb(
  text,
  {
    sourceLang = TRANSLATE_SOURCE_AUTO,
    targetLang = TRANSLATE_SMART_CS_EN,
    signal = null,
    fetchImpl = globalThis.fetch,
    timeoutMs = LIMITS.TRANSLATE_TIMEOUT_MS
  } = {}
) {
  if (signal?.aborted) {
    throw createCancelledError();
  }

  const rawText = String(text ?? "");
  if (!rawText.trim()) {
    throw new PisarClientError("Nebyl vybrán žádný text k překladu.", {
      code: "EMPTY_INPUT",
      retryable: false
    });
  }

  let chunks;
  try {
    chunks = splitTextIntoTranslateChunks(rawText);
  } catch (err) {
    throw new PisarClientError(
      err instanceof Error ? err.message : "Text je příliš dlouhý pro překlad.",
      { code: "TEXT_TOO_LONG", retryable: false }
    );
  }

  const startedAt = Date.now();
  const normalizedSource = normalizeLanguageCode(sourceLang) || TRANSLATE_SOURCE_AUTO;
  const rawTarget = String(targetLang ?? "").trim().toLowerCase();
  const isSmart = !rawTarget || rawTarget === TRANSLATE_SMART_CS_EN;

  let detectedSourceLang = "";
  let finalTarget = "";
  const translatedParts = [];

  if (isSmart) {
    const heuristic = estimateHeuristicLanguage(rawText);
    const optimisticTarget = resolveSmartTargetLanguage(heuristic, TRANSLATE_SMART_CS_EN);

    const firstRes = await fetchGoogleTranslateChunk(chunks[0].text, {
      sourceLang: TRANSLATE_SOURCE_AUTO,
      targetLang: optimisticTarget,
      signal,
      fetchImpl,
      timeoutMs
    });

    detectedSourceLang = firstRes.detectedSourceLang || heuristic || "";
    finalTarget = resolveSmartTargetLanguage(detectedSourceLang, TRANSLATE_SMART_CS_EN);

    if (finalTarget !== optimisticTarget) {
      const retrySource = detectedSourceLang || TRANSLATE_SOURCE_AUTO;
      const retryRes = await fetchGoogleTranslateChunk(chunks[0].text, {
        sourceLang: retrySource,
        targetLang: finalTarget,
        signal,
        fetchImpl,
        timeoutMs
      });
      detectedSourceLang = retryRes.detectedSourceLang || detectedSourceLang;
      translatedParts.push(retryRes.text);
    } else {
      translatedParts.push(firstRes.text);
    }

    const subsequentSource = detectedSourceLang || TRANSLATE_SOURCE_AUTO;
    for (let idx = 1; idx < chunks.length; idx += 1) {
      const nextRes = await fetchGoogleTranslateChunk(chunks[idx].text, {
        sourceLang: subsequentSource,
        targetLang: finalTarget,
        signal,
        fetchImpl,
        timeoutMs
      });
      translatedParts.push(nextRes.text);
    }
  } else {
    finalTarget = resolveSmartTargetLanguage(normalizedSource, targetLang);

    if (normalizedSource !== TRANSLATE_SOURCE_AUTO && normalizedSource === finalTarget) {
      const googleTranslateUrl = buildGoogleTranslateWebUrl({
        text: rawText,
        sourceLang: normalizedSource,
        targetLang: finalTarget
      });
      return {
        text: rawText,
        outputFormat: OUTPUT_FORMATS.PLAIN,
        profileId: GOOGLE_WEB_PROFILE.profileId,
        profileName: GOOGLE_WEB_PROFILE.profileName,
        model: `${GOOGLE_WEB_PROFILE.modelPrefix} (${normalizedSource}→${finalTarget})`,
        providerKind: "translator",
        usage: null,
        usedFallback: false,
        latencyMs: Date.now() - startedAt,
        failures: [],
        detectedSourceLang: normalizedSource,
        targetLang: finalTarget,
        translatorEngineUsed: TRANSLATE_ENGINES.GOOGLE_WEB,
        googleTranslateUrl
      };
    }

    const firstRes = await fetchGoogleTranslateChunk(chunks[0].text, {
      sourceLang: normalizedSource,
      targetLang: finalTarget,
      signal,
      fetchImpl,
      timeoutMs
    });
    detectedSourceLang =
      firstRes.detectedSourceLang ||
      (normalizedSource !== TRANSLATE_SOURCE_AUTO ? normalizedSource : "");
    translatedParts.push(firstRes.text);

    const subsequentSource =
      normalizedSource !== TRANSLATE_SOURCE_AUTO
        ? normalizedSource
        : detectedSourceLang || TRANSLATE_SOURCE_AUTO;
    for (let idx = 1; idx < chunks.length; idx += 1) {
      const nextRes = await fetchGoogleTranslateChunk(chunks[idx].text, {
        sourceLang: subsequentSource,
        targetLang: finalTarget,
        signal,
        fetchImpl,
        timeoutMs
      });
      translatedParts.push(nextRes.text);
    }
  }

  const translatedText = joinTranslatedChunks(chunks, translatedParts);
  if (!translatedText.trim()) {
    const msg = "Překladač vrátil prázdnou odpověď.";
    throw new PisarClientError(msg, {
      code: "INVALID_RESPONSE",
      failures: [buildTranslatorFailure(GOOGLE_WEB_PROFILE, msg)]
    });
  }

  const modelSource = detectedSourceLang || normalizedSource || TRANSLATE_SOURCE_AUTO;
  const googleTranslateUrl = buildGoogleTranslateWebUrl({
    text: rawText,
    sourceLang: detectedSourceLang || normalizedSource,
    targetLang: finalTarget
  });

  return {
    text: translatedText,
    outputFormat: OUTPUT_FORMATS.PLAIN,
    profileId: GOOGLE_WEB_PROFILE.profileId,
    profileName: GOOGLE_WEB_PROFILE.profileName,
    model: `${GOOGLE_WEB_PROFILE.modelPrefix} (${modelSource}→${finalTarget})`,
    providerKind: "translator",
    usage: null,
    usedFallback: false,
    latencyMs: Date.now() - startedAt,
    failures: [],
    detectedSourceLang,
    targetLang: finalTarget,
    translatorEngineUsed: TRANSLATE_ENGINES.GOOGLE_WEB,
    googleTranslateUrl
  };
}

/**
 * Spustí ne-AI překladovou šablonu dle zvoleného enginu (`auto`, `chrome-local`, `google-web`).
 */
export async function executeTranslateTemplate(
  template,
  userText,
  {
    signal = null,
    fetchImpl = globalThis.fetch,
    tryChromeLocal = null,
    timeoutMs = LIMITS.TRANSLATE_TIMEOUT_MS
  } = {}
) {
  if (signal?.aborted) {
    throw createCancelledError();
  }

  const engine =
    typeof template?.translateEngine === "string" && template.translateEngine.trim()
      ? template.translateEngine.trim().toLowerCase()
      : TRANSLATE_ENGINES.AUTO;
  const sourceLang = template?.translateSourceLang || TRANSLATE_SOURCE_AUTO;
  const targetLang = template?.translateTargetLang || TRANSLATE_SMART_CS_EN;

  if (engine === TRANSLATE_ENGINES.GOOGLE_WEB) {
    return translateWithGoogleWeb(userText, {
      sourceLang,
      targetLang,
      signal,
      fetchImpl,
      timeoutMs
    });
  }

  let localFailure = null;
  let localUnavailableReason = "";

  if (typeof tryChromeLocal === "function") {
    try {
      const localRes = await tryChromeLocal({
        text: userText,
        sourceLang,
        targetLang,
        signal,
        timeoutMs
      });

      if (signal?.aborted) {
        throw createCancelledError();
      }

      if (localRes?.ok && typeof localRes.text === "string") {
        const normalizedSource = normalizeLanguageCode(sourceLang);
        const detectedSourceLang =
          normalizeLanguageCode(localRes.detectedSourceLang) ||
          (normalizedSource && normalizedSource !== TRANSLATE_SOURCE_AUTO
            ? normalizedSource
            : "");
        const resolvedTarget =
          normalizeLanguageCode(localRes.targetLang) ||
          resolveSmartTargetLanguage(detectedSourceLang, targetLang);
        const modelSource = detectedSourceLang || normalizedSource || TRANSLATE_SOURCE_AUTO;
        const googleTranslateUrl = buildGoogleTranslateWebUrl({
          text: userText,
          sourceLang: detectedSourceLang || sourceLang,
          targetLang: resolvedTarget
        });

        return {
          text: localRes.text,
          outputFormat: OUTPUT_FORMATS.PLAIN,
          profileId: CHROME_LOCAL_PROFILE.profileId,
          profileName: CHROME_LOCAL_PROFILE.profileName,
          model: `${CHROME_LOCAL_PROFILE.modelPrefix} (${modelSource}→${resolvedTarget})`,
          providerKind: "translator",
          usage: null,
          usedFallback: false,
          latencyMs: Number.isFinite(localRes.latencyMs)
            ? Math.max(0, Math.round(localRes.latencyMs))
            : 0,
          failures: [],
          detectedSourceLang,
          targetLang: resolvedTarget,
          translatorEngineUsed: TRANSLATE_ENGINES.CHROME_LOCAL,
          googleTranslateUrl
        };
      }

      if (localRes?.code === ABORT_REASON.USER_CANCELLED) {
        throw createCancelledError();
      }

      if (localRes?.unavailable) {
        localUnavailableReason =
          localRes.error ||
          "Vestavěný lokální překladač Chromu není pro tento prohlížeč nebo jazykový pár dostupný.";
      } else {
        localFailure = buildTranslatorFailure(
          CHROME_LOCAL_PROFILE,
          localRes?.error || "Lokální překlad v Chromu selhal."
        );
      }
    } catch (err) {
      if (isCancelledError(err) || signal?.aborted) {
        throw createCancelledError();
      }
      localFailure = buildTranslatorFailure(
        CHROME_LOCAL_PROFILE,
        err instanceof Error ? err.message : "Lokální překlad v Chromu selhal."
      );
    }
  } else {
    localUnavailableReason =
      "Vestavěný lokální překladač Chromu není v tomto kontextu dostupný.";
  }

  if (engine === TRANSLATE_ENGINES.CHROME_LOCAL) {
    const baseMsg =
      localFailure?.reason ||
      localUnavailableReason ||
      "Vestavěný lokální překladač Chromu není dostupný.";
    throw new PisarClientError(
      `${baseMsg} V Nastavení šablony můžeš přepnout engine na „Auto“ nebo „Google Translate (Web)“.`,
      {
        code: localFailure ? "CHROME_TRANSLATOR_FAILED" : "CHROME_TRANSLATOR_UNAVAILABLE",
        retryable: false,
        failures: localFailure ? [localFailure] : []
      }
    );
  }

  // Režim AUTO: hladký přechod na Google Translate Web
  try {
    const webResult = await translateWithGoogleWeb(userText, {
      sourceLang,
      targetLang,
      signal,
      fetchImpl,
      timeoutMs
    });
    if (localFailure) {
      return {
        ...webResult,
        usedFallback: true,
        failures: [localFailure]
      };
    }
    return webResult;
  } catch (err) {
    if (isCancelledError(err) || signal?.aborted) {
      throw createCancelledError();
    }
    if (localFailure) {
      const existingFailures =
        err instanceof PisarClientError && err.failures.length > 0
          ? err.failures
          : [
              buildTranslatorFailure(
                GOOGLE_WEB_PROFILE,
                err instanceof Error ? err.message : "Překlad přes Google Translate selhal."
              )
            ];
      const combined = [localFailure, ...existingFailures];
      const summary = combined.map((item) => `${item.profileName}: ${item.reason}`).join(" | ");
      throw new PisarClientError(summary, {
        code: err instanceof PisarClientError ? err.code : "TRANSLATE_FAILED",
        retryable: false,
        failures: combined
      });
    }
    throw err;
  }
}

/**
 * Jednotný vstupní bod pro provedení libovolné šablony (ne-AI překladové i AI).
 */
export async function executeTemplateAction(settings, template, userText, options = {}) {
  if (isTranslateTemplate(template)) {
    return executeTranslateTemplate(template, userText, options);
  }
  return executeWithFallback(settings, template, userText, options);
}
