/**
 * Klasický prohlížečový skript (IIFE, zero import/export) pro vestavěný lokální
 * Chrome Translator API + LanguageDetector API (Chrome 138+).
 * Funguje bezpečně v content_scripts webových stránek i na stránce options.html.
 * Vystavuje `globalThis.PisarChromeLocalTranslator`.
 */
(() => {
  if (globalThis.__PISARIO_CHROME_LOCAL_TRANSLATOR_LOADED__) {
    return;
  }
  globalThis.__PISARIO_CHROME_LOCAL_TRANSLATOR_LOADED__ = true;

  const TRANSLATE_SOURCE_AUTO = "auto";
  const TRANSLATE_SMART_CS_EN = "smart-cs-en";
  const DEFAULT_TIMEOUT_MS = 15000;
  const MIN_TIMEOUT_MS = 500;
  const MAX_CHUNK_CHARS = 1500;
  const MAX_CHUNKS = 30;
  const MIN_DETECTOR_CONFIDENCE = 0.35;

  const PRIMARY_LANG_RE = /^[a-z]{2,3}$/;
  const SUBTAG_RE = /^[a-z0-9]{1,8}$/;
  const LINE_BREAK_RE = /(\r?\n)/;
  const HORIZONTAL_SPACE_RE = /([ \t]+)/;
  const SENTENCE_BREAK_RE = /[.!?…]+(?:["'”»)\]])*([ \t]+)/g;

  const NON_CS_SK_SCRIPT_RE = /[\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u0600-\u06FF]/g;
  const FOREIGN_LATIN_MARKERS_RE = /[ßüöłąęśźćżńçœàèùñ¿¡]/gi;
  const CS_EXCLUSIVE_DIACRITICS_RE = /[ěřůĚŘŮ]/g;
  const SK_EXCLUSIVE_DIACRITICS_RE = /[ľĺŕĽĹŔ]/g;
  const SHARED_CS_SK_DIACRITICS_RE = /[čšžýáíéúďťňČŠŽÝÁÍÉÚĎŤŇ]/g;

  const CZECH_COMMON_WORDS = new Set([
    "ještě", "jeste", "protože", "protoze", "který", "ktery", "která", "ktera",
    "které", "ktere", "můžu", "muzu", "může", "muze", "můžeme", "muzeme",
    "děkuji", "dekuji", "prosím", "prosim", "dobrý", "dobry", "ahoj",
    "český", "cesky", "čeština", "cestina", "češtiny", "cestiny",
    "angličtiny", "anglictiny", "něco", "neco", "všechno", "vsechno",
    "příliš", "prilis", "přelož", "preloz", "přeložit", "prelozit",
    "překlad", "preklad", "řekl", "člověk", "clovek", "třeba", "treba",
    "práce", "prace", "jsme", "jsem", "jsou", "není", "neni", "bude", "budou",
    "máme", "mame", "máte", "chci", "chce", "velmi", "když", "kdyz", "nebo",
    "takže", "takze", "jaký", "jaky", "proč", "proc", "teď", "tady", "dnes",
    "zítra", "zitra", "včera", "vcera", "hodně", "hodne", "vůbec", "vubec",
    "přes", "před", "mezi", "podle", "kolem", "během", "behem", "kdyby",
    "abych", "tento", "tato", "toto", "potřebuji", "potrebuji", "potřebuju",
    "potrebuju", "taky", "jenom", "světe", "svete", "textu", "oprava", "nazdar"
  ]);

  const SLOVAK_COMMON_WORDS = new Set([
    "ďakujem", "dakujem", "pretože", "pretoze", "ktorý", "ktory", "ktorá",
    "ktora", "ktoré", "ktore", "môžem", "mozem", "môže", "moze", "ešte",
    "este", "niečo", "nieco", "všetko", "vsetko", "veľmi", "keď", "ked",
    "alebo", "prečo", "preco", "teraz", "zajtra", "veľa", "vela", "vôbec",
    "vobec", "tiež", "tiez", "iba", "som", "sme", "ste", "sú", "chcem",
    "slovenský", "slovensky", "slovenčina", "slovencina", "preložiť",
    "prelozit", "deň", "pekne"
  ]);

  function normalizeLanguageCode(raw) {
    if (typeof raw !== "string") {
      return "";
    }
    const cleaned = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!cleaned) {
      return "";
    }
    if (cleaned === TRANSLATE_SOURCE_AUTO) {
      return TRANSLATE_SOURCE_AUTO;
    }
    const parts = cleaned.split("-");
    const primary = parts[0];
    if (!PRIMARY_LANG_RE.test(primary)) {
      return "";
    }
    for (let idx = 1; idx < parts.length; idx += 1) {
      if (!SUBTAG_RE.test(parts[idx])) {
        return "";
      }
    }
    return primary;
  }

  function estimateHeuristicLanguage(text) {
    const sample = String(text ?? "").trim();
    if (!sample) {
      return "";
    }
    const nonLatinMatches = sample.match(NON_CS_SK_SCRIPT_RE);
    if (nonLatinMatches && nonLatinMatches.length >= 2) {
      return "";
    }

    const csDiacritics = (sample.match(CS_EXCLUSIVE_DIACRITICS_RE) ?? []).length;
    const skDiacritics = (sample.match(SK_EXCLUSIVE_DIACRITICS_RE) ?? []).length;
    const sharedDiacritics = (sample.match(SHARED_CS_SK_DIACRITICS_RE) ?? []).length;
    const foreignMarkers = (sample.match(FOREIGN_LATIN_MARKERS_RE) ?? []).length;

    let csScore = csDiacritics * 4;
    let skScore = skDiacritics * 4;

    const words = sample.toLowerCase().match(/[a-z\u00C0-\u024F]{2,}/g) ?? [];
    let csWordHits = 0;
    let skWordHits = 0;
    for (const word of words) {
      if (CZECH_COMMON_WORDS.has(word)) {
        csWordHits += 1;
        csScore += 2.5;
      }
      if (SLOVAK_COMMON_WORDS.has(word)) {
        skWordHits += 1;
        skScore += 2.5;
      }
    }

    if (sharedDiacritics > 0) {
      if (csScore > skScore) {
        csScore += Math.min(sharedDiacritics, 4);
      } else if (skScore > csScore) {
        skScore += Math.min(sharedDiacritics, 4);
      } else if (foreignMarkers === 0 && sharedDiacritics >= 2) {
        csScore += Math.min(sharedDiacritics, 4);
      }
    }

    if (
      foreignMarkers >= 2 &&
      csDiacritics === 0 &&
      skDiacritics === 0 &&
      csWordHits < 2 &&
      skWordHits < 2
    ) {
      return "";
    }

    const bestScore = Math.max(csScore, skScore);
    if (bestScore < 2.5) {
      return "";
    }
    return skScore > csScore ? "sk" : "cs";
  }

  function resolveSmartTargetLanguage(detectedSourceLang, targetSetting) {
    const rawTarget = String(targetSetting ?? "").trim().toLowerCase();
    if (rawTarget === TRANSLATE_SMART_CS_EN) {
      const detected = normalizeLanguageCode(detectedSourceLang);
      return detected === "cs" || detected === "sk" ? "en" : "cs";
    }
    const normalizedTarget = normalizeLanguageCode(rawTarget);
    if (normalizedTarget && normalizedTarget !== TRANSLATE_SOURCE_AUTO) {
      return normalizedTarget;
    }
    return "cs";
  }

  function createTimeoutError() {
    const err = new Error("Lokální překladač Chromu neodpověděl v časovém limitu.");
    err.code = "CHROME_TRANSLATE_TIMEOUT";
    return err;
  }

  function withRemainingTimeout(promise, deadlineMs) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      return Promise.reject(createTimeoutError());
    }
    let timerId = null;
    const timeoutPromise = new Promise((_resolve, reject) => {
      timerId = setTimeout(() => reject(createTimeoutError()), remaining);
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    });
  }

  function splitBySentences(str) {
    const units = [];
    SENTENCE_BREAK_RE.lastIndex = 0;
    let lastIdx = 0;
    let match;
    while ((match = SENTENCE_BREAK_RE.exec(str)) !== null) {
      const sep = match[1];
      const textEnd = match.index + match[0].length - sep.length;
      units.push({ text: str.slice(lastIdx, textEnd), sep });
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < str.length) {
      units.push({ text: str.slice(lastIdx), sep: "" });
    }
    return units.length > 0 ? units : [{ text: str, sep: "" }];
  }

  function splitByRegex(str, regex) {
    const parts = str.split(regex);
    const units = [];
    for (let idx = 0; idx < parts.length; idx += 2) {
      const textPart = parts[idx] ?? "";
      const sepPart = parts[idx + 1] ?? "";
      if (!textPart && units.length > 0) {
        units[units.length - 1].sep += sepPart;
      } else if (textPart || sepPart) {
        units.push({ text: textPart, sep: sepPart });
      }
    }
    return units;
  }

  function hardSlice(str, finalSep, maxChars) {
    const slices = [];
    let offset = 0;
    while (offset < str.length) {
      let end = Math.min(str.length, offset + maxChars);
      if (end < str.length && end - offset > 1) {
        const code = str.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
          end -= 1;
        }
      }
      slices.push({
        text: str.slice(offset, end),
        sep: end >= str.length ? finalSep : ""
      });
      offset = end;
    }
    return slices;
  }

  function chunkSingleLine(line, maxChars) {
    if (line.length <= maxChars) {
      return [{ text: line, sep: "" }];
    }
    const sentenceUnits = splitBySentences(line);
    const expanded = [];
    for (const unit of sentenceUnits) {
      if (unit.text.length <= maxChars) {
        expanded.push(unit);
        continue;
      }
      const spaceUnits = splitByRegex(unit.text, HORIZONTAL_SPACE_RE);
      if (spaceUnits.length > 1) {
        spaceUnits[spaceUnits.length - 1].sep += unit.sep;
        for (const sw of spaceUnits) {
          if (sw.text.length <= maxChars) {
            expanded.push(sw);
          } else {
            expanded.push(...hardSlice(sw.text, sw.sep, maxChars));
          }
        }
      } else {
        expanded.push(...hardSlice(unit.text, unit.sep, maxChars));
      }
    }

    const packed = [];
    for (const unit of expanded) {
      if (packed.length === 0) {
        packed.push({ text: unit.text, sep: unit.sep });
        continue;
      }
      const prev = packed[packed.length - 1];
      if (prev.text.length + prev.sep.length + unit.text.length <= maxChars) {
        prev.text = `${prev.text}${prev.sep}${unit.text}`;
        prev.sep = unit.sep;
      } else {
        packed.push({ text: unit.text, sep: unit.sep });
      }
    }
    return packed;
  }

  /**
   * Rozdělí text po řádcích (se 100% zachováním `\n\n` a `\n` oddělovačů)
   * a případné velmi dlouhé řádky rozdělí do bloků do MAX_CHUNK_CHARS.
   */
  function splitPreservingNewlines(text) {
    const rawParts = String(text ?? "").split(LINE_BREAK_RE);
    const segments = [];
    let translatableCount = 0;

    for (let idx = 0; idx < rawParts.length; idx += 1) {
      const part = rawParts[idx];
      if (idx % 2 === 1) {
        segments.push({ translate: false, text: part });
        continue;
      }
      if (!part) {
        continue;
      }
      if (!part.trim()) {
        segments.push({ translate: false, text: part });
        continue;
      }

      const leadingMatch = part.match(/^[ \t]*/);
      const leading = leadingMatch ? leadingMatch[0] : "";
      const rest = part.slice(leading.length);
      const trailingMatch = rest.match(/[ \t]*$/);
      const trailing = trailingMatch ? trailingMatch[0] : "";
      const core = rest.slice(0, rest.length - trailing.length);

      if (leading) {
        segments.push({ translate: false, text: leading });
      }
      const subChunks = chunkSingleLine(core, MAX_CHUNK_CHARS);
      for (const sub of subChunks) {
        if (sub.text.trim()) {
          translatableCount += 1;
          segments.push({ translate: true, text: sub.text });
        } else if (sub.text) {
          segments.push({ translate: false, text: sub.text });
        }
        if (sub.sep) {
          segments.push({ translate: false, text: sub.sep });
        }
      }
      if (trailing) {
        segments.push({ translate: false, text: trailing });
      }
    }

    if (translatableCount > MAX_CHUNKS) {
      const err = new Error(
        `Text je příliš dlouhý pro lokální překlad (${translatableCount} bloků, limit je ${MAX_CHUNKS}).`
      );
      err.code = "TEXT_TOO_LONG";
      throw err;
    }

    return segments;
  }

  function isUnavailableError(err) {
    if (!err) {
      return false;
    }
    const name = String(err.name ?? "");
    const message = String(err.message ?? "");
    if (name === "NotAllowedError" || name === "NotSupportedError") {
      return true;
    }
    return /not allowed|user activation|unavailable|not supported|language pair|download/i.test(
      message
    );
  }

  function getEnvironmentStatus() {
    const hasTranslator = Boolean(
      globalThis.Translator && typeof globalThis.Translator.create === "function"
    );
    const hasLanguageDetector = Boolean(
      globalThis.LanguageDetector &&
        typeof globalThis.LanguageDetector.create === "function"
    );
    const supported = hasTranslator;

    let label = "Nedostupný v tomto prohlížeči (použije se Google Translate Web)";
    if (hasTranslator && hasLanguageDetector) {
      label = "Dostupný (Chrome lokální překladač + detekce jazyka)";
    } else if (hasTranslator) {
      label = "Dostupný (Chrome lokální překladač)";
    }

    return {
      supported,
      hasTranslator,
      hasLanguageDetector,
      label
    };
  }

  async function detectSourceLanguage(text, deadlineMs) {
    const detectorApi = globalThis.LanguageDetector;
    if (detectorApi && typeof detectorApi.create === "function") {
      let detector = null;
      try {
        let canCreate = true;
        if (typeof detectorApi.availability === "function") {
          const avail = await withRemainingTimeout(detectorApi.availability(), deadlineMs);
          if (!avail || avail === "unavailable" || avail === "no") {
            canCreate = false;
          }
        }
        if (canCreate) {
          detector = await withRemainingTimeout(detectorApi.create(), deadlineMs);
          if (detector && typeof detector.detect === "function") {
            const rawResults = await withRemainingTimeout(detector.detect(text), deadlineMs);
            if (Array.isArray(rawResults) && rawResults.length > 0) {
              const sorted = [...rawResults].sort(
                (a, b) => (Number(b?.confidence) || 0) - (Number(a?.confidence) || 0)
              );
              for (const item of sorted) {
                const confidence = Number(item?.confidence) || 0;
                if (confidence < MIN_DETECTOR_CONFIDENCE) {
                  continue;
                }
                const code = normalizeLanguageCode(item?.detectedLanguage);
                if (code && code !== "und" && code !== TRANSLATE_SOURCE_AUTO) {
                  return code;
                }
              }
            }
          }
        }
      } catch (err) {
        if (err?.code === "CHROME_TRANSLATE_TIMEOUT") {
          throw err;
        }
        // Selhání nebo zamítnutí LanguageDetectoru -> pokračujeme na heuristiku
      } finally {
        try {
          if (detector && typeof detector.destroy === "function") {
            detector.destroy();
          }
        } catch {
          // Bezpečné uvolnění zdrojů
        }
      }
    }

    return estimateHeuristicLanguage(text);
  }

  async function translateText({
    text,
    sourceLang = TRANSLATE_SOURCE_AUTO,
    targetLang = TRANSLATE_SMART_CS_EN,
    timeoutMs = DEFAULT_TIMEOUT_MS
  } = {}) {
    const startedAt = Date.now();
    const rawText = String(text ?? "");
    if (!rawText.trim()) {
      return {
        ok: false,
        unavailable: false,
        code: "EMPTY_INPUT",
        error: "Nebyl zadán žádný text k překladu."
      };
    }

    const env = getEnvironmentStatus();
    if (!env.hasTranslator) {
      return {
        ok: false,
        unavailable: true,
        code: "CHROME_TRANSLATOR_UNAVAILABLE",
        error: "Vestavěný lokální překladač Chromu není v tomto prohlížeči dostupný."
      };
    }

    const safeTimeoutMs = Math.max(MIN_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    const deadlineMs = startedAt + safeTimeoutMs;
    const translatorApi = globalThis.Translator;

    let translator = null;
    try {
      const normalizedSource = normalizeLanguageCode(sourceLang);
      let resolvedSource =
        normalizedSource && normalizedSource !== TRANSLATE_SOURCE_AUTO
          ? normalizedSource
          : "";

      if (!resolvedSource) {
        resolvedSource = await detectSourceLanguage(rawText, deadlineMs);
      }
      if (!resolvedSource) {
        return {
          ok: false,
          unavailable: true,
          code: "CHROME_SOURCE_UNDETERMINED",
          error: "Nepodařilo se lokálně určit zdrojový jazyk textu."
        };
      }

      const resolvedTarget = resolveSmartTargetLanguage(resolvedSource, targetLang);
      if (resolvedSource === resolvedTarget) {
        return {
          ok: true,
          text: rawText,
          detectedSourceLang: resolvedSource,
          targetLang: resolvedTarget,
          latencyMs: Date.now() - startedAt
        };
      }

      if (typeof translatorApi.availability === "function") {
        const availability = await withRemainingTimeout(
          translatorApi.availability({
            sourceLanguage: resolvedSource,
            targetLanguage: resolvedTarget
          }),
          deadlineMs
        );
        if (!availability || availability === "unavailable" || availability === "no") {
          return {
            ok: false,
            unavailable: true,
            code: "CHROME_PAIR_UNAVAILABLE",
            error: `Lokální překladač Chromu nepodporuje jazykový pár ${resolvedSource} → ${resolvedTarget}.`
          };
        }
      }

      const segments = splitPreservingNewlines(rawText);
      translator = await withRemainingTimeout(
        translatorApi.create({
          sourceLanguage: resolvedSource,
          targetLanguage: resolvedTarget
        }),
        deadlineMs
      );

      if (!translator || typeof translator.translate !== "function") {
        return {
          ok: false,
          unavailable: true,
          code: "CHROME_TRANSLATOR_UNAVAILABLE",
          error: "Vestavěný lokální překladač Chromu se nepodařilo inicializovat."
        };
      }

      const outputParts = [];
      for (const seg of segments) {
        if (!seg.translate) {
          outputParts.push(seg.text);
          continue;
        }
        const translated = await withRemainingTimeout(
          translator.translate(seg.text),
          deadlineMs
        );
        outputParts.push(String(translated ?? ""));
      }

      return {
        ok: true,
        text: outputParts.join(""),
        detectedSourceLang: resolvedSource,
        targetLang: resolvedTarget,
        latencyMs: Date.now() - startedAt
      };
    } catch (err) {
      if (err?.code === "CHROME_TRANSLATE_TIMEOUT") {
        return {
          ok: false,
          unavailable: false,
          code: "CHROME_TRANSLATE_TIMEOUT",
          error: "Lokální překladač Chromu neodpověděl v časovém limitu."
        };
      }
      if (err?.code === "TEXT_TOO_LONG") {
        return {
          ok: false,
          unavailable: false,
          code: "TEXT_TOO_LONG",
          error: err.message
        };
      }
      if (isUnavailableError(err)) {
        return {
          ok: false,
          unavailable: true,
          code: "CHROME_TRANSLATOR_UNAVAILABLE",
          error:
            "Lokální překladač Chromu vyžaduje stažení jazykového balíčku nebo není pro tento jazykový pár dostupný."
        };
      }
      return {
        ok: false,
        unavailable: false,
        code: "CHROME_TRANSLATE_ERROR",
        error:
          err instanceof Error && err.message
            ? err.message
            : "Lokální překlad v Chromu selhal."
      };
    } finally {
      try {
        if (translator && typeof translator.destroy === "function") {
          translator.destroy();
        }
      } catch {
        // Bezpečné uvolnění instance překladače
      }
    }
  }

  globalThis.PisarChromeLocalTranslator = Object.freeze({
    getEnvironmentStatus,
    translateText
  });
})();
