/**
 * Čistá logika (Pure Core, bez DOM/Chrome) pro parsování, normalizaci,
 * validaci, detekci kolizí a rozpoznávání vlastních klávesových zkratek
 * včetně double-tap kombinací (např. Alt+C+C) a ochrany české klávesnice (AltGr).
 */
import { SHORTCUT_DOUBLE_TAP_MS } from "./defaults.js";

const MODIFIER_ORDER = Object.freeze(["Ctrl", "Alt", "Shift", "Meta"]);
const MODIFIER_ALIASES = Object.freeze({
  ctrl: "Ctrl", control: "Ctrl", alt: "Alt", option: "Alt",
  shift: "Shift", meta: "Meta", cmd: "Meta", command: "Meta", win: "Meta", super: "Meta"
});

const MODIFIER_KEY_CODES = new Set([
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight",
  "AltLeft", "AltRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight"
]);
const MODIFIER_KEY_NAMES = new Set(["Shift", "Control", "Alt", "Meta", "OS"]);
const IGNORED_KEY_CODES = new Set([...MODIFIER_KEY_CODES, "CapsLock", "Escape"]);
const IGNORED_KEYS = new Set([
  ...MODIFIER_KEY_NAMES, "AltGraph", "CapsLock", "Escape", "Dead", "Unidentified", "Process"
]);

const NAMED_KEY_TOKENS = Object.freeze({
  space: "Space", enter: "Enter", tab: "Tab", backspace: "Backspace",
  delete: "Delete", insert: "Insert", home: "Home", end: "End",
  pageup: "PageUp", pagedown: "PageDown",
  arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  minus: "Minus", equal: "Equal", bracketleft: "BracketLeft", bracketright: "BracketRight",
  semicolon: "Semicolon", quote: "Quote", comma: "Comma", period: "Period",
  slash: "Slash", backslash: "Backslash", backquote: "Backquote"
});
const ALLOWED_SPECIAL_CODES = new Set(Object.values(NAMED_KEY_TOKENS));

const DANGEROUS_SINGLE_SHORTCUTS = new Set([
  "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+A",
  "Ctrl+W", "Ctrl+T", "Ctrl+R", "Ctrl+L", "Ctrl+Tab",
  "Alt+F4", "Alt+Tab",
  "Meta+C", "Meta+V", "Meta+X", "Meta+Z", "Meta+A",
  "Meta+W", "Meta+T", "Meta+R", "Meta+L", "Meta+Q", "Meta+Tab"
]);

const DEFAULT_NATIVE_SHORTCUT = "Alt+Q";

function normalizeKeyToken(rawToken) {
  const token = String(rawToken ?? "").trim();
  if (!token) return null;
  if (/^[a-zA-Z]$/.test(token)) return token.toUpperCase();
  if (/^[0-9]$/.test(token)) return token;
  const fnMatch = token.match(/^F(1[0-2]|[1-9])$/i);
  if (fnMatch) return `F${fnMatch[1]}`;
  return NAMED_KEY_TOKENS[token.toLowerCase()] ?? null;
}

function buildSignatureFromFlags(ctrl, alt, shift, meta, key) {
  const parts = [];
  if (ctrl) parts.push("Ctrl");
  if (alt) parts.push("Alt");
  if (shift) parts.push("Shift");
  if (meta) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

function invalidResult(error) {
  return { ok: false, shortcut: "", canonical: "", normalized: "", parsed: null, error };
}

/**
 * Naparsuje textový zápis zkratky (např. "Alt+Shift+E" nebo "Alt+C+C").
 */
export function parseShortcut(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const rawParts = trimmed.split("+");
  if (rawParts.length === 0 || rawParts.some((part) => !part.trim())) return null;

  const modSet = new Set();
  const keys = [];
  for (const part of rawParts) {
    const clean = part.trim();
    const mod = MODIFIER_ALIASES[clean.toLowerCase()];
    if (mod) {
      if (keys.length > 0 || modSet.has(mod)) return null;
      modSet.add(mod);
      continue;
    }
    const keyToken = normalizeKeyToken(clean);
    if (!keyToken) return null;
    keys.push(keyToken);
  }

  if (keys.length === 0 || keys.length > 2) return null;
  if (keys.length === 2 && keys[0] !== keys[1]) return null;

  const modifiers = MODIFIER_ORDER.filter((mod) => modSet.has(mod));
  const key = keys[0];
  const doubleTap = keys.length === 2;
  const baseCanonical = [...modifiers, key].join("+");
  const canonical = doubleTap ? `${baseCanonical}+${key}` : baseCanonical;

  return {
    canonical, baseCanonical, modifiers,
    ctrl: modSet.has("Ctrl"), alt: modSet.has("Alt"),
    shift: modSet.has("Shift"), meta: modSet.has("Meta"),
    key, doubleTap
  };
}

/**
 * Převede textovou zkratku na kanonický tvar (např. "alt + c + c" -> "Alt+C+C").
 */
export function normalizeShortcut(raw) {
  return parseShortcut(raw)?.canonical ?? "";
}

/**
 * Zvaliduje zkratku: prázdná je povolená, vyžaduje Alt/Ctrl/Meta a odmítá nebezpečné jednokrokové.
 */
export function validateShortcut(raw) {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { ok: true, shortcut: "", canonical: "", normalized: "", parsed: null };
  }

  const parsed = parseShortcut(text);
  if (!parsed) {
    return invalidResult("Neplatný formát zkratky. Použij např. Alt+T, Alt+Shift+E nebo Alt+C+C.");
  }
  if (!parsed.alt && !parsed.ctrl && !parsed.meta) {
    return invalidResult("Zkratka musí obsahovat alespoň jeden modifikátor (Alt, Ctrl nebo Meta).");
  }
  if (!parsed.doubleTap && DANGEROUS_SINGLE_SHORTCUTS.has(parsed.canonical)) {
    return invalidResult(
      `Jednokroková zkratka ${parsed.canonical} je rezervovaná prohlížečem nebo systémem.`
    );
  }

  return {
    ok: true,
    shortcut: parsed.canonical,
    canonical: parsed.canonical,
    normalized: parsed.canonical,
    parsed
  };
}

/**
 * Ověří duplicity, prefixové kolize (Alt+C vs Alt+C+C) a kolizi s nativní Alt+Q.
 */
export function detectShortcutConflicts(templates, candidateId, candidateShortcut) {
  const parsed = parseShortcut(candidateShortcut);
  if (!parsed) {
    return { ok: true, hasConflict: false, reason: "", error: "", conflicts: [] };
  }

  const conflicts = [];
  if (parsed.canonical === DEFAULT_NATIVE_SHORTCUT) {
    conflicts.push({
      type: "native",
      shortcut: DEFAULT_NATIVE_SHORTCUT,
      templateId: null,
      templateTitle: "Výchozí akce PísařIO",
      message: `Jednokroková zkratka ${DEFAULT_NATIVE_SHORTCUT} je vyhrazena výchozí akci PísařIO (pro druhou šablonu můžeš použít dvojitý stisk ${DEFAULT_NATIVE_SHORTCUT}+Q).`
    });
  }

  for (const tpl of Array.isArray(templates) ? templates : []) {
    if (!tpl || typeof tpl !== "object" || tpl.id === candidateId) continue;
    const other = parseShortcut(tpl.shortcut);
    if (!other) continue;
    const label = String(tpl.title ?? tpl.id ?? "jiná šablona").trim();

    if (other.canonical === parsed.canonical) {
      conflicts.push({
        type: "duplicate",
        shortcut: other.canonical,
        templateId: tpl.id ?? null,
        templateTitle: label,
        message: `Zkratka ${parsed.canonical} je už přiřazena šabloně „${label}“.`
      });
    } else if (other.baseCanonical === parsed.baseCanonical) {
      conflicts.push({
        type: "prefix",
        shortcut: other.canonical,
        templateId: tpl.id ?? null,
        templateTitle: label,
        message: `Zkratka ${parsed.canonical} koliduje s prefixem zkratky ${other.canonical} u šablony „${label}“.`
      });
    }
  }

  const firstMessage = conflicts[0]?.message ?? "";
  return { ok: conflicts.length === 0, hasConflict: conflicts.length > 0, reason: firstMessage, error: firstMessage, conflicts };
}

function isAltGraphEvent(evt) {
  if (!evt || typeof evt !== "object") return false;
  if (typeof evt.getModifierState === "function") {
    try {
      if (evt.getModifierState("AltGraph") === true) return true;
    } catch {
      // Ignoruj nekompatibilní implementaci
    }
  }
  return evt.key === "AltGraph";
}

function isModifierOnlyEvent(evt) {
  const code = typeof evt?.code === "string" ? evt.code.trim() : "";
  if (MODIFIER_KEY_CODES.has(code)) return true;
  return MODIFIER_KEY_NAMES.has(typeof evt?.key === "string" ? evt.key : "");
}

/**
 * Převede KeyboardEvent-like objekt na kanonický token klávesy (preferuje fyzický evt.code).
 * Ignoruje repeat, AltGr (česká klávesnice), samotné modifikátory a Escape.
 */
export function eventToKeyToken(evt, { allowCtrlAlt = false } = {}) {
  if (!evt || typeof evt !== "object" || evt.repeat === true || isAltGraphEvent(evt)) return null;
  if (!allowCtrlAlt && Boolean(evt.ctrlKey) && Boolean(evt.altKey)) return null;

  const code = typeof evt.code === "string" ? evt.code.trim() : "";
  if (code) {
    if (IGNORED_KEY_CODES.has(code)) return null;
    const letterMatch = code.match(/^Key([A-Z])$/);
    if (letterMatch) return letterMatch[1];
    const digitMatch = code.match(/^Digit([0-9])$/);
    if (digitMatch) return digitMatch[1];
    const fnMatch = code.match(/^F(1[0-2]|[1-9])$/);
    if (fnMatch) return `F${fnMatch[1]}`;
    if (ALLOWED_SPECIAL_CODES.has(code)) return code;
  }

  const key = typeof evt.key === "string" ? evt.key : "";
  if (!key || IGNORED_KEYS.has(key)) return null;
  return key === " " ? "Space" : normalizeKeyToken(key);
}

/**
 * Stavový matcher pro seznam zkratek `[{ templateId, shortcut }]` s podporou double-tap a ochrany AltGr.
 */
export function createShortcutMatcher(bindings, { doubleTapWindowMs = SHORTCUT_DOUBLE_TAP_MS } = {}) {
  const windowMs = Number(doubleTapWindowMs) > 0 ? Number(doubleTapWindowMs) : SHORTCUT_DOUBLE_TAP_MS;
  const singleBySignature = new Map();
  const doubleBySignature = new Map();
  let hasExplicitCtrlAlt = false;

  for (const item of Array.isArray(bindings) ? bindings : []) {
    const templateId = String(item?.templateId ?? item?.id ?? "").trim();
    const validation = validateShortcut(item?.shortcut);
    if (!templateId || !validation.ok || !validation.parsed) continue;
    const parsed = validation.parsed;
    if (parsed.ctrl && parsed.alt) hasExplicitCtrlAlt = true;

    const entry = { templateId, shortcut: parsed.canonical, parsed };
    if (parsed.doubleTap) {
      if (!doubleBySignature.has(parsed.baseCanonical)) doubleBySignature.set(parsed.baseCanonical, entry);
    } else if (!singleBySignature.has(parsed.canonical)) {
      singleBySignature.set(parsed.canonical, entry);
    }
  }

  let pendingTap = null;

  function match(evt, now = Date.now()) {
    if (!evt || typeof evt !== "object" || evt.repeat === true) return null;
    if (isAltGraphEvent(evt)) { pendingTap = null; return null; }

    const ctrl = Boolean(evt.ctrlKey);
    const alt = Boolean(evt.altKey);
    const shift = Boolean(evt.shiftKey);
    const meta = Boolean(evt.metaKey);

    if (ctrl && alt && !hasExplicitCtrlAlt) { pendingTap = null; return null; }

    const key = eventToKeyToken(evt, { allowCtrlAlt: hasExplicitCtrlAlt });
    if (!key) {
      if (!isModifierOnlyEvent(evt)) pendingTap = null;
      return null;
    }
    if (!ctrl && !alt && !meta) { pendingTap = null; return null; }

    const signature = buildSignatureFromFlags(ctrl, alt, shift, meta, key);
    const singleHit = singleBySignature.get(signature);
    if (singleHit) {
      pendingTap = null;
      return { templateId: singleHit.templateId, shortcut: singleHit.shortcut, doubleTap: false };
    }

    const doubleHit = doubleBySignature.get(signature);
    if (!doubleHit) { pendingTap = null; return null; }

    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    if (pendingTap && pendingTap.signature === signature && ts >= pendingTap.timestamp && ts - pendingTap.timestamp <= windowMs) {
      pendingTap = null;
      return { templateId: doubleHit.templateId, shortcut: doubleHit.shortcut, doubleTap: true };
    }

    pendingTap = { signature, timestamp: ts };
    return null;
  }

  return { match, reset: () => { pendingTap = null; } };
}
