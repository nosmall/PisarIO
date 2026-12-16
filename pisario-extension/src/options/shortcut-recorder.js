/**
 * Rekordér a validátor klávesových zkratek (včetně dvojitého stisku typu Alt+C+C / Alt+Q+Q).
 * Znovupoužitelný modul pro záložku Šablony i Průvodce nastavením (Wizard).
 */
import { SHORTCUT_DOUBLE_TAP_MS } from "../core/defaults.js";
import {
  detectShortcutConflicts,
  eventToKeyToken,
  normalizeShortcut,
  parseShortcut,
  validateShortcut
} from "../core/shortcuts.js";

export const DEFAULT_SHORTCUT_HINT =
  "Vyžaduje min. 1 modifikátor (Alt, Ctrl, Meta). Český AltGr je chráněn. Dvojitý stisk (např. Alt+Q+Q, Alt+C+C) nahraješ 2× do 450 ms nebo napíšeš ručně.";

function setInlineAlert(el, message, variant = "error") {
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.className = `inline-alert inline-alert-${variant}`;
  el.textContent = message;
}

/**
 * Přepne zadanou zkratku mezi jednokrokovým a dvojitým stiskem (např. Alt+C <-> Alt+C+C).
 */
export function toggleDoubleTapShortcut(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) return "Alt+C+C";
  const canonical = normalizeShortcut(trimmed) || trimmed;
  const parts = canonical.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3 && parts[parts.length - 1] === parts[parts.length - 2]) {
    const single = parts.slice(0, -1).join("+");
    return normalizeShortcut(single) || single;
  }
  if (parts.length >= 2) {
    const doubled = [...parts, parts[parts.length - 1]].join("+");
    return normalizeShortcut(doubled) || doubled;
  }
  return /^[A-Za-z0-9]$/.test(parts[0] ?? "") ? `Alt+${parts[0].toUpperCase()}+${parts[0].toUpperCase()}` : "Alt+C+C";
}

/**
 * Zvaliduje kandidátní klávesovou zkratku a zkontroluje kolize s ostatními šablonami i Alt+Q.
 */
export function evaluateShortcutCandidate(rawValue, templates, candidateId) {
  const raw = String(rawValue ?? "").trim();
  if (!raw) return { ok: true, normalized: "", error: "" };

  const validation = validateShortcut(raw);
  if (!validation?.ok) {
    return { ok: false, normalized: "", error: validation?.error || "Neplatný formát klávesové zkratky." };
  }

  const normalized = validation.shortcut || validation.normalized || normalizeShortcut(raw) || raw;
  const conflict = detectShortcutConflicts(templates ?? [], candidateId ?? "", normalized);
  if (conflict && (conflict.ok === false || conflict.hasConflict)) {
    return {
      ok: false,
      normalized,
      error: conflict.error || conflict.reason || "Zkratka koliduje s jinou existující zkratkou."
    };
  }
  return { ok: true, normalized, error: "" };
}

/**
 * Znovupoužitelný rekordér klávesových zkratek (podporuje jednokrokové kombinace i double-tap Alt+C+C).
 */
export function createShortcutRecorder({
  inputEl,
  recordBtn,
  clearBtn = null,
  hintEl = null,
  alertEl = null,
  defaultHint = DEFAULT_SHORTCUT_HINT,
  getTemplates,
  getCandidateId,
  onChange = null
}) {
  let recording = false;
  let pendingTap = null;

  function clearPendingTap() {
    if (pendingTap?.timerId) clearTimeout(pendingTap.timerId);
    pendingTap = null;
  }

  function validate() {
    const check = evaluateShortcutCandidate(inputEl.value, getTemplates?.() ?? [], getCandidateId?.() ?? "");
    setInlineAlert(alertEl, check.ok ? "" : check.error, "error");
    return check;
  }

  function processRecordedCombo(mods, token) {
    const now = Date.now();
    const modsKey = mods.join("+");
    if (
      pendingTap &&
      now - pendingTap.timestamp <= SHORTCUT_DOUBLE_TAP_MS &&
      token === pendingTap.token &&
      (mods.length === 0 || modsKey === pendingTap.modsKey)
    ) {
      const doubled = [...pendingTap.mods, token, token].join("+");
      const normalized = normalizeShortcut(doubled) || doubled;
      clearPendingTap();
      inputEl.value = normalized;
      stop({ restoreHint: true });
      validate();
      onChange?.(normalized);
      return;
    }

    if (mods.length === 0) {
      setInlineAlert(alertEl, "Zkratka musí obsahovat alespoň jeden modifikátor (Alt, Ctrl nebo Meta).", "error");
      return;
    }

    clearPendingTap();
    const single = [...mods, token].join("+");
    const normalized = normalizeShortcut(single) || single;
    inputEl.value = normalized;
    onChange?.(normalized);
    // Během 450ms okna pro možný dvojitý stisk (např. Alt+Q -> Alt+Q+Q) nezobrazuj předčasně chybu
    setInlineAlert(alertEl, "", "info");

    if (hintEl) {
      hintEl.textContent = `Zaznamenáno ${normalized}. Do ${SHORTCUT_DOUBLE_TAP_MS} ms stiskni ${token} podruhé pro ${normalized}+${token}…`;
    }
    const timerId = setTimeout(() => {
      pendingTap = null;
      stop({ restoreHint: true });
      validate();
    }, SHORTCUT_DOUBLE_TAP_MS + 40);
    pendingTap = { mods, modsKey, token, timestamp: now, timerId };
  }

  function onNativeCommandMessage(message, sender) {
    // Zprávu smí poslat jen vlastní Service Worker (ne content script v tabu ani cizí rozšíření)
    if (sender?.id !== chrome.runtime.id || sender?.tab) return;
    if (!recording || message?.type !== "PISARIO_NATIVE_COMMAND_PRESSED") return;
    const parsed = parseShortcut(message.shortcut || "Alt+Q");
    if (!parsed) return;
    processRecordedCombo(parsed.modifiers, parsed.key);
  }

  function stop({ restoreHint = true } = {}) {
    clearPendingTap();
    if (recording) {
      window.removeEventListener("keydown", onRecordKeyDown, true);
      if (typeof chrome?.runtime?.onMessage?.removeListener === "function") {
        chrome.runtime.onMessage.removeListener(onNativeCommandMessage);
      }
    }
    recording = false;
    inputEl.readOnly = false;
    inputEl.classList.remove("is-recording");
    if (recordBtn) {
      recordBtn.classList.remove("is-recording");
      recordBtn.textContent = "Nahrát zkratku";
    }
    if (restoreHint && hintEl) hintEl.textContent = defaultHint;
  }

  function onRecordKeyDown(evt) {
    if (!recording) return;
    evt.preventDefault();
    evt.stopPropagation();

    if (evt.key === "Escape") {
      stop({ restoreHint: true });
      validate();
      return;
    }
    if (evt.repeat) return;

    if (evt.getModifierState?.("AltGraph") === true || (evt.ctrlKey && evt.altKey)) {
      setInlineAlert(
        alertEl,
        "AltGr (pravý Alt / Ctrl+Alt) je vyhrazen pro české znaky – použij levý Alt, Ctrl+Shift nebo Meta.",
        "warning"
      );
      return;
    }

    const token = eventToKeyToken(evt);
    if (!token) return;

    const mods = [];
    if (evt.ctrlKey) mods.push("Ctrl");
    if (evt.altKey) mods.push("Alt");
    if (evt.shiftKey) mods.push("Shift");
    if (evt.metaKey) mods.push("Meta");

    processRecordedCombo(mods, token);
  }

  function start() {
    clearPendingTap();
    recording = true;
    inputEl.readOnly = true;
    inputEl.classList.add("is-recording");
    if (recordBtn) {
      recordBtn.classList.add("is-recording");
      recordBtn.textContent = "Stiskni zkratku…";
    }
    if (hintEl) {
      hintEl.textContent = `Stiskni kombinaci s Alt/Ctrl/Meta (např. Alt+Q nebo Alt+C). Pro dvojitý stisk stiskni klávesu podruhé do ${SHORTCUT_DOUBLE_TAP_MS} ms. Esc zruší.`;
    }
    setInlineAlert(alertEl, "", "info");
    window.addEventListener("keydown", onRecordKeyDown, true);
    if (typeof chrome?.runtime?.onMessage?.addListener === "function") {
      chrome.runtime.onMessage.addListener(onNativeCommandMessage);
    }
    inputEl.focus();
  }

  recordBtn?.addEventListener("click", () => (recording ? (stop({ restoreHint: true }), validate()) : start()));
  clearBtn?.addEventListener("click", () => {
    stop({ restoreHint: true });
    inputEl.value = "";
    setInlineAlert(alertEl, "", "info");
    onChange?.("");
  });
  inputEl.addEventListener("input", () => {
    if (!recording) {
      validate();
      onChange?.(inputEl.value);
    }
  });
  inputEl.addEventListener("blur", () => {
    if (recording) return;
    const trimmed = inputEl.value.trim();
    if (trimmed) {
      const normalized = normalizeShortcut(trimmed);
      if (normalized) inputEl.value = normalized;
    }
    validate();
  });

  return { start, stop, validate, isRecording: () => recording };
}
