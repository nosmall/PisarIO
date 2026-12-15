/**
 * Čistá doménová logika (Pure Core) pro ne-AI překladové šablony PísařIO.
 * Zero browser/DOM globals, deterministické funkce pro normalizaci jazyků,
 * chytré určování cílového jazyka, chunkování se zachováním odstavců a Google Translate URL/parser.
 */
import {
  GOOGLE_TRANSLATE_ENDPOINTS,
  LIMITS,
  TEMPLATE_KINDS,
  TRANSLATE_ENGINES,
  TRANSLATE_LANGUAGES,
  TRANSLATE_SMART_CS_EN,
  TRANSLATE_SOURCE_AUTO
} from "./defaults.js";

const PRIMARY_LANG_RE = /^[a-z]{2,3}$/;
const SUBTAG_RE = /^[a-z0-9]{1,8}$/;
const PARAGRAPH_BREAK_RE = /(\r?\n(?:[ \t]*\r?\n)+)/;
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

const LANGUAGE_LABEL_MAP = new Map(
  TRANSLATE_LANGUAGES.map((entry) => [entry.code, entry.label])
);

const ENGINE_LABELS = Object.freeze({
  [TRANSLATE_ENGINES.AUTO]: "Automaticky (Chrome lokálně → Google Web)",
  [TRANSLATE_ENGINES.CHROME_LOCAL]: "Chrome Překladač (lokální)",
  [TRANSLATE_ENGINES.GOOGLE_WEB]: "Google Translate (Web)"
});

/**
 * Normalizuje BCP-47 kód jazyka na malý primární podkód (např. "cs-CZ" -> "cs", "zh-CN" -> "zh").
 * Speciální hodnota "auto" zůstává "auto", neplatné vstupy vrací "".
 */
export function normalizeLanguageCode(raw) {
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

/**
 * Určí, zda jde o ne-AI překladovou šablonu.
 */
export function isTranslateTemplate(template) {
  return template?.kind === TEMPLATE_KINDS.TRANSLATE;
}

/**
 * Rychlá deterministická heuristika pro rozpoznání češtiny / slovenštiny.
 * Slouží pro optimistický výběr směru u "smart-cs-en" a jako fallback bez LanguageDetectoru.
 */
export function estimateHeuristicLanguage(text) {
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

  if (foreignMarkers >= 2 && csDiacritics === 0 && skDiacritics === 0 && csWordHits < 2 && skWordHits < 2) {
    return "";
  }

  const bestScore = Math.max(csScore, skScore);
  if (bestScore < 2.5) {
    return "";
  }
  return skScore > csScore ? "sk" : "cs";
}

/**
 * Určí cílový jazyk překladu. Pro "smart-cs-en" volí "en" u češtiny/slovenštiny, jinak "cs".
 */
export function resolveSmartTargetLanguage(detectedSourceLang, targetSetting) {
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

function truncateSurrogateSafe(str, maxChars) {
  const input = String(str ?? "");
  if (input.length <= maxChars) {
    return input;
  }
  let end = maxChars;
  if (end > 0) {
    const lastCode = input.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return input.slice(0, Math.max(0, end));
}

function splitByDelimiterRegex(str, regex) {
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

function hardSliceUnit(text, finalSep, maxChars) {
  const slices = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + maxChars);
    if (end < text.length && end - offset > 1) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }
    slices.push({
      text: text.slice(offset, end),
      sep: end >= text.length ? finalSep : ""
    });
    offset = end;
  }
  return slices;
}

function decomposeOversizedUnit(text, finalSep, maxChars, level = 0) {
  if (text.length <= maxChars) {
    return [{ text, sep: finalSep }];
  }

  let subUnits = null;
  if (level === 0) {
    subUnits = splitByDelimiterRegex(text, PARAGRAPH_BREAK_RE);
  } else if (level === 1) {
    subUnits = splitByDelimiterRegex(text, LINE_BREAK_RE);
  } else if (level === 2) {
    subUnits = splitBySentences(text);
  } else if (level === 3) {
    subUnits = splitByDelimiterRegex(text, HORIZONTAL_SPACE_RE);
  } else {
    return hardSliceUnit(text, finalSep, maxChars);
  }

  if (subUnits.length <= 1) {
    return decomposeOversizedUnit(text, finalSep, maxChars, level + 1);
  }

  subUnits[subUnits.length - 1].sep += finalSep;
  const output = [];
  for (const unit of subUnits) {
    if (unit.text.length <= maxChars) {
      output.push(unit);
    } else {
      output.push(...decomposeOversizedUnit(unit.text, unit.sep, maxChars, level + 1));
    }
  }
  return output;
}

/**
 * Rozdělí text na bloky pro překlad do limitu znaků se zachováním přesných oddělovačů
 * (`\n\n`, `\n`, věty, mezery, případně bezpečný řez). Každý blok má tvar
 * `{ prefix, text, separatorAfter }`, takže původní struktura odstavců je po spojení 100% zachována.
 */
export function splitTextIntoTranslateChunks(
  text,
  maxChars = LIMITS.TRANSLATE_MAX_CHUNK_CHARS,
  maxChunks = LIMITS.TRANSLATE_MAX_CHUNKS
) {
  const raw = String(text ?? "");
  if (!raw.trim()) {
    return [];
  }

  const safeMaxChars = Math.max(1, Math.floor(Number(maxChars) || LIMITS.TRANSLATE_MAX_CHUNK_CHARS));
  const safeMaxChunks = Math.max(1, Math.floor(Number(maxChunks) || LIMITS.TRANSLATE_MAX_CHUNKS));

  const leadingMatch = raw.match(/^\s*/);
  const leading = leadingMatch ? leadingMatch[0] : "";
  const afterLeading = raw.slice(leading.length);
  const trailingMatch = afterLeading.match(/\s*$/);
  const trailing = trailingMatch ? trailingMatch[0] : "";
  const core = afterLeading.slice(0, afterLeading.length - trailing.length);

  if (!core) {
    return [];
  }

  const atomicUnits = decomposeOversizedUnit(core, "", safeMaxChars, 0);
  const chunks = [];

  for (const unit of atomicUnits) {
    if (!unit.text) {
      if (chunks.length > 0) {
        chunks[chunks.length - 1].separatorAfter += unit.sep;
      }
      continue;
    }

    if (chunks.length === 0) {
      chunks.push({ prefix: "", text: unit.text, separatorAfter: unit.sep });
      continue;
    }

    const current = chunks[chunks.length - 1];
    const combinedLength =
      current.text.length + current.separatorAfter.length + unit.text.length;
    if (combinedLength <= safeMaxChars) {
      current.text = `${current.text}${current.separatorAfter}${unit.text}`;
      current.separatorAfter = unit.sep;
    } else {
      chunks.push({ prefix: "", text: unit.text, separatorAfter: unit.sep });
    }
  }

  if (chunks.length > 0) {
    chunks[0].prefix = leading;
    chunks[chunks.length - 1].separatorAfter += trailing;
  }

  if (chunks.length > safeMaxChunks) {
    throw new Error(
      `Text je příliš dlouhý pro překlad (${chunks.length} bloků, limit je ${safeMaxChunks}). Zkrať prosím výběr.`
    );
  }

  return chunks;
}

/**
 * Spojí přeložené textové části zpět za zachování původních prefixů a oddělovačů odstavců/řádků.
 */
export function joinTranslatedChunks(chunks, translatedParts) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return "";
  }
  return chunks
    .map((chunk, idx) => {
      const part =
        Array.isArray(translatedParts) && typeof translatedParts[idx] === "string"
          ? translatedParts[idx]
          : "";
      return `${chunk.prefix ?? ""}${part}${chunk.separatorAfter ?? ""}`;
    })
    .join("");
}

/**
 * Sestaví URL pro lehký Google Translate endpoint (`translate_a/single`).
 */
export function buildGoogleTranslateApiUrl({
  text,
  sourceLang = TRANSLATE_SOURCE_AUTO,
  targetLang = "cs"
} = {}) {
  const sl = normalizeLanguageCode(sourceLang) || TRANSLATE_SOURCE_AUTO;
  const tl = resolveSmartTargetLanguage(sl, targetLang);
  const url = new URL(GOOGLE_TRANSLATE_ENDPOINTS.API_SINGLE);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", sl);
  url.searchParams.set("tl", tl);
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", String(text ?? ""));
  return url.toString();
}

/**
 * Zvaliduje a rozparsuje vnořenou odpověď z `translate_a/single`.
 */
export function parseGoogleTranslatePayload(payload) {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    throw new Error("Neplatná struktura odpovědi Google Translate.");
  }

  const segments = [];
  for (const item of payload[0]) {
    if (Array.isArray(item) && typeof item[0] === "string") {
      segments.push(item[0]);
    }
  }

  if (segments.length === 0) {
    throw new Error("Odpověď Google Translate neobsahuje žádný přeložený text.");
  }

  const rawDetected =
    typeof payload[2] === "string"
      ? payload[2]
      : typeof payload?.[8]?.[0]?.[0] === "string"
        ? payload[8][0][0]
        : "";
  const detectedSourceLang = normalizeLanguageCode(rawDetected);

  return {
    text: segments.join(""),
    detectedSourceLang: detectedSourceLang === TRANSLATE_SOURCE_AUTO ? "" : detectedSourceLang
  };
}

/**
 * Sestaví přímý odkaz do webového rozhraní Google Translate s bezpečným ořezem délky URL.
 */
export function buildGoogleTranslateWebUrl({
  text,
  sourceLang = TRANSLATE_SOURCE_AUTO,
  targetLang = "cs"
} = {}) {
  const sl = normalizeLanguageCode(sourceLang) || TRANSLATE_SOURCE_AUTO;
  const tl = resolveSmartTargetLanguage(sl, targetLang);
  const truncatedText = truncateSurrogateSafe(
    String(text ?? ""),
    LIMITS.TRANSLATE_WEB_URL_MAX_CHARS
  );
  const url = new URL(GOOGLE_TRANSLATE_ENDPOINTS.WEB_URL);
  url.searchParams.set("sl", sl);
  url.searchParams.set("tl", tl);
  url.searchParams.set("text", truncatedText);
  url.searchParams.set("op", "translate");
  return url.toString();
}

export function getTranslateEngineLabel(engine) {
  const key = typeof engine === "string" ? engine.trim().toLowerCase() : "";
  return ENGINE_LABELS[key] ?? ENGINE_LABELS[TRANSLATE_ENGINES.AUTO];
}

export function getLanguageLabel(code) {
  const raw = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!raw || raw === TRANSLATE_SOURCE_AUTO) {
    return "Automaticky";
  }
  if (raw === TRANSLATE_SMART_CS_EN) {
    return "Chytrý CZ ↔ EN";
  }
  const normalized = normalizeLanguageCode(raw);
  if (!normalized) {
    return "Neznámý";
  }
  return LANGUAGE_LABEL_MAP.get(normalized) ?? normalized.toUpperCase();
}

export function formatTranslateDirectionLabel(template) {
  const target =
    typeof template?.translateTargetLang === "string"
      ? template.translateTargetLang.trim().toLowerCase()
      : TRANSLATE_SMART_CS_EN;
  if (!target || target === TRANSLATE_SMART_CS_EN) {
    return "CZ ↔ EN (auto)";
  }
  const source =
    typeof template?.translateSourceLang === "string"
      ? template.translateSourceLang.trim().toLowerCase()
      : TRANSLATE_SOURCE_AUTO;
  const sourceLabel =
    !source || source === TRANSLATE_SOURCE_AUTO ? "Auto" : getLanguageLabel(source);
  const targetLabel = getLanguageLabel(target);
  return `${sourceLabel} → ${targetLabel}`;
}
