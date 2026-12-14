/**
 * Pomocné DOM funkce pro Content Script PísařIO:
 * - kontrola Blacklistu a citlivých polí (hesla / platební údaje)
 * - zjištění editovatelného hosta (input, textarea, contenteditable)
 * - bezpečný přepis se zachováním nativního Ctrl+Z a odolný zápis do schránky
 */
(() => {
  if (globalThis.__PISARIO_DOM_HELPERS_LOADED__) {
    return;
  }
  globalThis.__PISARIO_DOM_HELPERS_LOADED__ = true;

  const EDITABLE_INPUT_TYPES = new Set(["text", "search", "url", "email", ""]);
  const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
    "current-password",
    "new-password",
    "one-time-code",
    "cc-number",
    "cc-csc",
    "cc-exp",
    "cc-exp-month",
    "cc-exp-year"
  ]);

  function normalizeDomainRule(raw) {
    let value = String(raw ?? "").trim().toLowerCase();
    if (!value) return "";
    if (value.startsWith("*.")) value = value.slice(2);
    if (value.includes("://")) {
      try {
        value = new URL(value).hostname.toLowerCase();
      } catch {
        return "";
      }
    } else {
      value = value.split(/[/?#]/)[0];
      if (!value.startsWith("[")) value = value.split(":")[0];
    }
    return value.replace(/^\.+|\.+$/g, "");
  }

  function isHostnameBlacklisted(hostname, blacklist) {
    if (!Array.isArray(blacklist) || !hostname) return false;
    const cleanHost = hostname.toLowerCase();
    return blacklist.some((entry) => {
      const base = normalizeDomainRule(entry);
      return Boolean(base && (cleanHost === base || cleanHost.endsWith(`.${base}`)));
    });
  }

  function isSensitiveField(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLInputElement && String(el.type || "").toLowerCase() === "password") {
      return true;
    }
    const ac = String(el.getAttribute("autocomplete") || "").toLowerCase();
    if (!ac) return false;
    return ac.split(/\s+/).some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token));
  }

  function isTextControl(el) {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      const type = String(el.getAttribute("type") || "text").toLowerCase();
      return EDITABLE_INPUT_TYPES.has(type);
    }
    return false;
  }

  function isWritableTextControl(el) {
    return isTextControl(el) && !el.readOnly && !el.disabled;
  }

  function findContentEditableRoot(node) {
    let current = node instanceof HTMLElement ? node : node?.parentElement ?? null;
    let editableRoot = null;
    while (current) {
      if (current.isContentEditable) {
        editableRoot = current;
      } else if (editableRoot) {
        break;
      }
      current = current.parentElement;
    }
    if (editableRoot && editableRoot.getAttribute("aria-readonly") === "true") {
      return null;
    }
    return editableRoot;
  }

  function getSelectionRect(selection, fallbackEl) {
    try {
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) return rect;
        const firstClientRect = range.getClientRects()[0];
        if (firstClientRect) return firstClientRect;
      }
    } catch {
      // Ignoruj chybu měření neplatného Range
    }
    if (fallbackEl instanceof HTMLElement) {
      const rect = fallbackEl.getBoundingClientRect();
      if (rect && (rect.width > 0 || rect.height > 0)) return rect;
    }
    return null;
  }

  async function copyTextSafe(text) {
    const value = String(text ?? "");
    if (!value) return false;

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fallback při ztrátě fokusu dokumentu během delšího AI volání
    }

    const prevActive = document.activeElement;
    const temp = document.createElement("textarea");
    temp.value = value;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.left = "-9999px";
    temp.style.top = "0";
    temp.style.opacity = "0";
    (document.body || document.documentElement).appendChild(temp);

    try {
      temp.focus({ preventScroll: true });
      temp.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      temp.remove();
      if (prevActive instanceof HTMLElement && prevActive.isConnected) {
        prevActive.focus({ preventScroll: true });
      }
    }
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function showCompletionToast(overlay, { usedFallback, profileName, unchanged = false }) {
    if (usedFallback) {
      overlay.showToast({
        variant: "success",
        message: unchanged
          ? `Text je v pořádku (záložní profil: ${profileName})`
          : `Upraveno (záložní profil: ${profileName})`
      });
    } else if (unchanged) {
      overlay.showToast({
        variant: "info",
        message: "Text je již v pořádku (beze změn)."
      });
    }
  }

  async function applyToInputControl(overlay, ctx, payload) {
    const { element, originalFullValue, mode } = ctx;
    const { result, usedFallback, profileName } = payload;

    // Ochrana proti přepsání souběžného psaní uživatele
    if (!element.isConnected || element.value !== originalFullValue) {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Text v poli se mezitím změnil – výsledek zkopírován do schránky (Ctrl+V)."
      });
      return;
    }

    const start = mode === "editable-input-selection" ? ctx.start : 0;
    const end = mode === "editable-input-selection" ? ctx.end : element.value.length;
    const expectedValue =
      originalFullValue.slice(0, start) + result + originalFullValue.slice(end);

    if (expectedValue === originalFullValue) {
      showCompletionToast(overlay, { usedFallback, profileName, unchanged: true });
      return;
    }

    element.focus({ preventScroll: true });
    element.setSelectionRange(start, end);

    let applied = false;
    try {
      applied = document.execCommand("insertText", false, result);
    } catch {
      applied = false;
    }

    if (!applied || element.value !== expectedValue) {
      element.setRangeText(result, start, end, "end");
      element.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertReplacementText",
          data: result
        })
      );
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    if (element.value !== expectedValue) {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Zkopírováno do schránky – vlož přes Ctrl+V"
      });
      return;
    }

    showCompletionToast(overlay, { usedFallback, profileName });
  }

  async function applyToContentEditable(overlay, ctx, payload) {
    const { host, originalHostText, originalText, mode } = ctx;
    const { result, usedFallback, profileName } = payload;

    if (!host.isConnected || host.innerText !== originalHostText) {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Text v poli se mezitím změnil – výsledek zkopírován do schránky (Ctrl+V)."
      });
      return;
    }

    if (result.trim() === originalText.trim()) {
      showCompletionToast(overlay, { usedFallback, profileName, unchanged: true });
      return;
    }

    host.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Zkopírováno do schránky – vlož přes Ctrl+V"
      });
      return;
    }

    try {
      selection.removeAllRanges();
      if (mode === "editable-ce-selection" && ctx.range) {
        selection.addRange(ctx.range);
      } else {
        const fullRange = document.createRange();
        fullRange.selectNodeContents(host);
        selection.addRange(fullRange);
      }
    } catch {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Zkopírováno do schránky – vlož přes Ctrl+V"
      });
      return;
    }

    const beforeText = host.innerText;
    try {
      document.execCommand("insertText", false, result);
    } catch {
      // Ověříme výsledek po jednom snímku níže
    }

    await nextAnimationFrame();

    if (host.innerText === beforeText) {
      await copyTextSafe(result);
      overlay.showToast({
        variant: "info",
        message: "Zkopírováno do schránky – vlož přes Ctrl+V"
      });
      return;
    }

    showCompletionToast(overlay, { usedFallback, profileName });
  }

  globalThis.PisarDomHelpers = Object.freeze({
    isHostnameBlacklisted,
    isSensitiveField,
    isTextControl,
    isWritableTextControl,
    findContentEditableRoot,
    getSelectionRect,
    copyTextSafe,
    applyToInputControl,
    applyToContentEditable
  });
})();
