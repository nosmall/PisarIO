/**
 * Posluchač vlastních klávesových zkratek PísařIO v content skriptu:
 * - čte VÝHRADNĚ sanitizovaný klíč "pisario_shortcuts_index" z chrome.storage.local
 * - podporuje jednoduché zkratky (Alt+T, Alt+Shift+E) i double-tap (Alt+C+C do 450 ms)
 * - chrání český AltGr (AltGraph i emulovaný Ctrl+Alt) a ignoruje event.repeat
 */
(() => {
  if (globalThis.__PISARIO_SHORTCUT_LISTENER_LOADED__) {
    return;
  }
  globalThis.__PISARIO_SHORTCUT_LISTENER_LOADED__ = true;

  const SHORTCUT_INDEX_KEY = "pisario_shortcuts_index";
  const DOUBLE_TAP_WINDOW_MS = 450;

  const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];
  const MODIFIER_ALIASES = {
    ctrl: "Ctrl",
    control: "Ctrl",
    alt: "Alt",
    option: "Alt",
    shift: "Shift",
    meta: "Meta",
    cmd: "Meta",
    command: "Meta",
    win: "Meta",
    super: "Meta"
  };

  const IGNORED_KEY_CODES = new Set([
    "ShiftLeft",
    "ShiftRight",
    "ControlLeft",
    "ControlRight",
    "AltLeft",
    "AltRight",
    "MetaLeft",
    "MetaRight",
    "OSLeft",
    "OSRight",
    "CapsLock",
    "Escape"
  ]);

  const IGNORED_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "AltGraph",
    "OS",
    "CapsLock",
    "Escape",
    "Dead",
    "Unidentified",
    "Process"
  ]);

  const NAMED_KEY_TOKENS = {
    space: "Space",
    enter: "Enter",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    insert: "Insert",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
    arrowup: "ArrowUp",
    arrowdown: "ArrowDown",
    arrowleft: "ArrowLeft",
    arrowright: "ArrowRight",
    minus: "Minus",
    equal: "Equal",
    bracketleft: "BracketLeft",
    bracketright: "BracketRight",
    semicolon: "Semicolon",
    quote: "Quote",
    comma: "Comma",
    period: "Period",
    slash: "Slash",
    backslash: "Backslash",
    backquote: "Backquote"
  };

  const ALLOWED_SPECIAL_CODES = new Set(Object.values(NAMED_KEY_TOKENS));

  function normalizeKeyToken(rawToken) {
    const token = String(rawToken ?? "").trim();
    if (!token) return null;
    if (/^[a-zA-Z]$/.test(token)) return token.toUpperCase();
    if (/^[0-9]$/.test(token)) return token;
    const fnMatch = token.match(/^F(1[0-2]|[1-9])$/i);
    if (fnMatch) return `F${fnMatch[1]}`;
    return NAMED_KEY_TOKENS[token.toLowerCase()] ?? null;
  }

  function parseShortcut(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const rawParts = trimmed.split("+");
    if (rawParts.length === 0 || rawParts.some((part) => !part.trim())) {
      return null;
    }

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

    const ctrl = modSet.has("Ctrl");
    const alt = modSet.has("Alt");
    const shift = modSet.has("Shift");
    const meta = modSet.has("Meta");
    if (!ctrl && !alt && !meta) return null;

    const modifiers = MODIFIER_ORDER.filter((m) => modSet.has(m));
    const key = keys[0];
    const doubleTap = keys.length === 2;
    const baseCanonical = [...modifiers, key].join("+");
    const canonical = doubleTap ? `${baseCanonical}+${key}` : baseCanonical;

    return {
      canonical,
      baseCanonical,
      ctrl,
      alt,
      shift,
      meta,
      key,
      doubleTap
    };
  }

  function isAltGraphEvent(evt) {
    if (!evt || typeof evt !== "object") return false;
    if (typeof evt.getModifierState === "function") {
      try {
        if (evt.getModifierState("AltGraph") === true) {
          return true;
        }
      } catch {
        // Ignoruj nekompatibilní implementaci getModifierState
      }
    }
    return evt.key === "AltGraph";
  }

  function eventToKeyToken(evt) {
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
    if (key === " ") return "Space";
    return normalizeKeyToken(key);
  }

  function buildSignature(ctrl, alt, shift, meta, key) {
    const parts = [];
    if (ctrl) parts.push("Ctrl");
    if (alt) parts.push("Alt");
    if (shift) parts.push("Shift");
    if (meta) parts.push("Meta");
    parts.push(key);
    return parts.join("+");
  }

  function isCurrentHostBlacklisted(blacklist) {
    if (!Array.isArray(blacklist) || blacklist.length === 0) return false;
    const hostname = window.location.hostname || "";
    if (!hostname) return false;
    if (globalThis.PisarDomHelpers?.isHostnameBlacklisted) {
      return globalThis.PisarDomHelpers.isHostnameBlacklisted(hostname, blacklist);
    }
    const cleanHost = hostname.toLowerCase();
    return blacklist.some((raw) => {
      let rule = String(raw ?? "").trim().toLowerCase();
      if (!rule) return false;
      if (rule.startsWith("*.")) rule = rule.slice(2);
      if (rule.includes("://")) {
        try {
          rule = new URL(rule).hostname.toLowerCase();
        } catch {
          return false;
        }
      } else {
        rule = rule.split(/[/?#]/)[0];
        if (!rule.startsWith("[")) rule = rule.split(":")[0];
      }
      rule = rule.replace(/^\.+|\.+$/g, "");
      return Boolean(rule && (cleanHost === rule || cleanHost.endsWith(`.${rule}`)));
    });
  }

  let singleBySignature = new Map();
  let doubleBySignature = new Map();
  let domainBlacklist = [];
  let hasExplicitCtrlAlt = false;
  let pendingTap = null;

  function applyShortcutIndex(indexData) {
    const nextSingle = new Map();
    const nextDouble = new Map();
    let nextExplicitCtrlAlt = false;

    const shortcuts = Array.isArray(indexData?.shortcuts) ? indexData.shortcuts : [];
    for (const item of shortcuts) {
      const templateId =
        typeof item?.templateId === "string" ? item.templateId.trim() : "";
      if (!templateId) continue;

      const parsed = parseShortcut(item?.shortcut);
      if (!parsed) continue;

      if (parsed.ctrl && parsed.alt) {
        nextExplicitCtrlAlt = true;
      }

      const entry = { templateId, shortcut: parsed.canonical, parsed };
      if (parsed.doubleTap) {
        if (!nextDouble.has(parsed.baseCanonical)) {
          nextDouble.set(parsed.baseCanonical, entry);
        }
      } else if (!nextSingle.has(parsed.canonical)) {
        nextSingle.set(parsed.canonical, entry);
      }
    }

    singleBySignature = nextSingle;
    doubleBySignature = nextDouble;
    hasExplicitCtrlAlt = nextExplicitCtrlAlt;
    domainBlacklist = Array.isArray(indexData?.domainBlacklist)
      ? indexData.domainBlacklist
      : [];
    pendingTap = null;
  }

  function loadShortcutIndex() {
    if (!chrome?.storage?.local) return;
    try {
      const maybePromise = chrome.storage.local.get(SHORTCUT_INDEX_KEY, (result) => {
        void chrome.runtime?.lastError;
        if (result && Object.prototype.hasOwnProperty.call(result, SHORTCUT_INDEX_KEY)) {
          applyShortcutIndex(result[SHORTCUT_INDEX_KEY]);
        }
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise
          .then((result) => {
            if (result && Object.prototype.hasOwnProperty.call(result, SHORTCUT_INDEX_KEY)) {
              applyShortcutIndex(result[SHORTCUT_INDEX_KEY]);
            }
          })
          .catch(() => {});
      }
    } catch {
      // Kontext rozšíření mohl být mezitím uvolněn
    }
  }

  function triggerTemplateShortcut(templateId) {
    if (!templateId || !chrome?.runtime?.sendMessage) return;
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: "PISARIO_TRIGGER_SHORTCUT",
        templateId
      });
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
    } catch {
      // Kontext rozšíření mohl být mezitím invalidován
    }
  }

  function handleKeyDown(evt) {
    // Syntetické události stránky (dispatchEvent) nesmí spouštět AI šablony
    if (!evt.isTrusted) return;
    if (singleBySignature.size === 0 && doubleBySignature.size === 0) {
      return;
    }
    if (evt.repeat === true || evt.isComposing) {
      return;
    }
    if (evt.key === "Escape") {
      pendingTap = null;
      return;
    }
    if (isAltGraphEvent(evt)) {
      return;
    }

    const ctrl = Boolean(evt.ctrlKey);
    const alt = Boolean(evt.altKey);
    const shift = Boolean(evt.shiftKey);
    const meta = Boolean(evt.metaKey);

    // Ochrana českého AltGr (Windows posílá Ctrl+Alt i bez příznaku AltGraph)
    if (ctrl && alt && !hasExplicitCtrlAlt) {
      return;
    }

    const key = eventToKeyToken(evt);
    if (!key) {
      // Samotný stisk modifikátoru před druhým tapem nesmí zrušit čekající double-tap
      return;
    }

    if (!ctrl && !alt && !meta) {
      pendingTap = null;
      return;
    }

    if (isCurrentHostBlacklisted(domainBlacklist)) {
      pendingTap = null;
      return;
    }

    const signature = buildSignature(ctrl, alt, shift, meta, key);

    const singleHit = singleBySignature.get(signature);
    if (singleHit) {
      pendingTap = null;
      evt.preventDefault();
      evt.stopPropagation();
      triggerTemplateShortcut(singleHit.templateId);
      return;
    }

    const doubleHit = doubleBySignature.get(signature);
    if (!doubleHit) {
      pendingTap = null;
      return;
    }

    const now = Date.now();
    if (
      pendingTap &&
      pendingTap.signature === signature &&
      now >= pendingTap.timestamp &&
      now - pendingTap.timestamp <= DOUBLE_TAP_WINDOW_MS
    ) {
      pendingTap = null;
      evt.preventDefault();
      evt.stopPropagation();
      triggerTemplateShortcut(doubleHit.templateId);
      return;
    }

    pendingTap = { signature, timestamp: now };
  }

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (!Object.prototype.hasOwnProperty.call(changes, SHORTCUT_INDEX_KEY)) return;
      applyShortcutIndex(changes[SHORTCUT_INDEX_KEY]?.newValue);
    });
  }

  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("blur", () => {
    pendingTap = null;
  });

  loadShortcutIndex();
})();
