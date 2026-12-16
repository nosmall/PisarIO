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
    const cleaned = value.replace(/^\.+|\.+$/g, "");
    return !cleaned || /\s/.test(cleaned) ? "" : cleaned;
  }

  function isHostnameBlacklisted(hostname, blacklist) {
    if (!Array.isArray(blacklist) || !hostname) return false;
    // Parita s core/domain-utils.js: koncová tečka FQDN ("bank.cz.") nesmí obejít blacklist
    const cleanHost = String(hostname).trim().toLowerCase().replace(/\.+$/, "");
    if (!cleanHost) return false;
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

  function getDeepActiveElement(root = document) {
    let current = root?.activeElement instanceof HTMLElement ? root.activeElement : null;
    while (current && current.id !== "pisario-root" && current.shadowRoot) {
      const next = current.shadowRoot.activeElement;
      if (!(next instanceof HTMLElement) || next === current) break;
      current = next;
    }
    return current;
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

  const RICH_ELEMENTS_SELECTOR =
    "strong,b,em,i,ul,ol,li,h1,h2,h3,h4,code,pre,blockquote,a";

  function getRichSignature(root) {
    const nodes = root.querySelectorAll(RICH_ELEMENTS_SELECTOR);
    if (nodes.length === 0) return "0:";
    return `${nodes.length}:${Array.from(nodes, (el) => el.tagName).join(",")}`;
  }

  function copyRichOffscreen(value, richSource) {
    const richFormat = globalThis.PisarRichFormat || null;
    if (!richFormat || typeof richFormat.buildRichDomFragment !== "function") {
      return false;
    }

    const prevActive = document.activeElement;
    const selection = window.getSelection();
    const savedRanges = [];
    if (selection) {
      for (let i = 0; i < selection.rangeCount; i += 1) {
        try {
          savedRanges.push(selection.getRangeAt(i).cloneRange());
        } catch {
          // Ignoruj neplatný rozsah
        }
      }
    }

    const temp = document.createElement("div");
    temp.setAttribute("aria-hidden", "true");
    temp.style.position = "fixed";
    temp.style.left = "-9999px";
    temp.style.top = "0";
    temp.style.opacity = "0";
    temp.style.pointerEvents = "none";
    temp.replaceChildren(richFormat.buildRichDomFragment(richSource ?? value, document));
    (document.body || document.documentElement).appendChild(temp);

    try {
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(temp);
      selection.removeAllRanges();
      selection.addRange(range);
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      temp.remove();
      if (selection) {
        try {
          selection.removeAllRanges();
          for (const r of savedRanges) {
            selection.addRange(r);
          }
        } catch {
          // Obnovení výběru nemusí být možné, pokud uzel zanikl
        }
      }
      if (prevActive instanceof HTMLElement && prevActive.isConnected) {
        prevActive.focus({ preventScroll: true });
      }
    }
  }

  async function copyTextSafe(text, { html = null, richSource = null } = {}) {
    const value = String(text ?? "");
    const htmlValue = typeof html === "string" && html.trim() ? html : null;
    if (!value && !htmlValue) return false;

    if (htmlValue) {
      try {
        if (
          navigator.clipboard &&
          typeof navigator.clipboard.write === "function" &&
          typeof ClipboardItem === "function"
        ) {
          const item = new ClipboardItem({
            "text/html": new Blob([htmlValue], { type: "text/html" }),
            "text/plain": new Blob([value], { type: "text/plain" })
          });
          await navigator.clipboard.write([item]);
          return true;
        }
      } catch {
        // Fallback při ztrátě fokusu dokumentu nebo zamítnutí ClipboardItem
      }

      if (copyRichOffscreen(value, richSource)) {
        return true;
      }
    }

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

  function getUsageLabel(usageSummary) {
    return typeof usageSummary?.label === "string" ? usageSummary.label.trim() : "";
  }

  function appendUsageSuffix(message, usageSummary) {
    const metricsLabel = getUsageLabel(usageSummary);
    return metricsLabel ? `${message} • ${metricsLabel}` : message;
  }

  function showCompletionToast(
    overlay,
    { usedFallback, profileName, unchanged = false, usageSummary = null }
  ) {
    const metricsLabel = getUsageLabel(usageSummary);
    const profilePrefix = profileName ? `${profileName} · ` : "";
    if (usedFallback) {
      const base = unchanged
        ? `Text je v pořádku (záložní profil: ${profileName})`
        : `Upraveno (záložní profil: ${profileName})`;
      overlay.showToast({
        variant: "success",
        message: metricsLabel ? `${base} · ${metricsLabel}` : base
      });
    } else if (unchanged) {
      overlay.showToast({
        variant: "info",
        message: metricsLabel
          ? `Text je již v pořádku (beze změn) • ${profilePrefix}${metricsLabel}`
          : "Text je již v pořádku (beze změn)."
      });
    } else if (metricsLabel) {
      overlay.showToast({
        variant: "info",
        durationMs: 3000,
        message: `Upraveno • ${profilePrefix}${metricsLabel}`
      });
    }
  }

  async function applyToInputControl(overlay, ctx, payload) {
    const { element, originalFullValue, mode } = ctx;
    const { result, usedFallback, profileName, outputFormat = "plain" } = payload;
    const usageSummary = payload.usageSummary || null;
    const richFormat = globalThis.PisarRichFormat || null;
    const useRichPlain =
      outputFormat === "rich" &&
      Boolean(richFormat && typeof richFormat.renderPlainTextFromMarkdown === "function");
    const textToInsert = useRichPlain
      ? richFormat.renderPlainTextFromMarkdown(result)
      : String(result ?? "");
    const copyOpts =
      useRichPlain && typeof richFormat.renderRichHtml === "function"
        ? { html: richFormat.renderRichHtml(result), richSource: result }
        : undefined;

    // Ochrana proti přepsání souběžného psaní uživatele
    if (!element.isConnected || element.value !== originalFullValue) {
      await copyTextSafe(textToInsert, copyOpts);
      overlay.showToast({
        variant: "info",
        message: appendUsageSuffix(
          "Text v poli se mezitím změnil – výsledek zkopírován do schránky (Ctrl+V).",
          usageSummary
        )
      });
      return;
    }

    const start = mode === "editable-input-selection" ? ctx.start : 0;
    const end = mode === "editable-input-selection" ? ctx.end : element.value.length;
    const expectedValue =
      originalFullValue.slice(0, start) + textToInsert + originalFullValue.slice(end);

    if (expectedValue === originalFullValue) {
      showCompletionToast(overlay, { usedFallback, profileName, unchanged: true, usageSummary });
      return;
    }

    element.focus({ preventScroll: true });
    element.setSelectionRange(start, end);

    let applied = false;
    try {
      applied = document.execCommand("insertText", false, textToInsert);
    } catch {
      applied = false;
    }

    if (!applied || element.value !== expectedValue) {
      element.setRangeText(textToInsert, start, end, "end");
      element.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertReplacementText",
          data: textToInsert
        })
      );
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    if (element.value !== expectedValue) {
      await copyTextSafe(textToInsert, copyOpts);
      overlay.showToast({
        variant: "info",
        message: appendUsageSuffix("Zkopírováno do schránky – vlož přes Ctrl+V", usageSummary)
      });
      return;
    }

    showCompletionToast(overlay, { usedFallback, profileName, usageSummary });
  }

  function dispatchSyntheticRichPaste(host, safeHtml, plainText) {
    try {
      if (typeof DataTransfer !== "function" || typeof ClipboardEvent !== "function") {
        return false;
      }
      const dt = new DataTransfer();
      dt.setData("text/html", safeHtml);
      dt.setData("text/plain", plainText);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      host.dispatchEvent(pasteEvent);
      return true;
    } catch {
      return false;
    }
  }

  async function applyToContentEditable(overlay, ctx, payload) {
    const { host, originalHostText, originalText, mode } = ctx;
    const { result, usedFallback, profileName, outputFormat = "plain" } = payload;
    const usageSummary = payload.usageSummary || null;
    const richFormat = globalThis.PisarRichFormat || null;
    const useRich =
      outputFormat === "rich" &&
      Boolean(
        richFormat &&
          typeof richFormat.renderRichHtml === "function" &&
          typeof richFormat.renderPlainTextFromMarkdown === "function" &&
          typeof richFormat.hasRichFormatting === "function"
      );

    const hasRich = useRich ? Boolean(richFormat.hasRichFormatting(result)) : false;
    const safeHtml = useRich ? richFormat.renderRichHtml(result) : null;
    const plainText = useRich
      ? richFormat.renderPlainTextFromMarkdown(result)
      : String(result ?? "");
    const copyFallback = () =>
      useRich
        ? copyTextSafe(plainText, { html: safeHtml, richSource: result })
        : copyTextSafe(result);
    const clipboardToastMessage = appendUsageSuffix(
      useRich
        ? "Zkopírováno s formátováním do schránky – vlož přes Ctrl+V"
        : "Zkopírováno do schránky – vlož přes Ctrl+V",
      usageSummary
    );

    if (!host.isConnected || host.innerText !== originalHostText) {
      await copyFallback();
      overlay.showToast({
        variant: "info",
        message: appendUsageSuffix(
          "Text v poli se mezitím změnil – výsledek zkopírován do schránky (Ctrl+V).",
          usageSummary
        )
      });
      return;
    }

    const isUnchanged = useRich
      ? !hasRich && plainText.trim() === originalText.trim()
      : String(result ?? "").trim() === originalText.trim();
    if (isUnchanged) {
      showCompletionToast(overlay, { usedFallback, profileName, unchanged: true, usageSummary });
      return;
    }

    host.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) {
      await copyFallback();
      overlay.showToast({ variant: "info", message: clipboardToastMessage });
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
      await copyFallback();
      overlay.showToast({ variant: "info", message: clipboardToastMessage });
      return;
    }

    const beforeText = host.innerText;
    if (useRich) {
      const beforeRichSig = getRichSignature(host);
      const hasChanged = () =>
        host.innerText !== beforeText || getRichSignature(host) !== beforeRichSig;

      try {
        document.execCommand("insertHTML", false, safeHtml);
      } catch {
        // Ověříme výsledek po jednom snímku níže
      }

      await nextAnimationFrame();

      if (!hasChanged()) {
        dispatchSyntheticRichPaste(host, safeHtml, plainText);
        await nextAnimationFrame();
      }

      if (!hasChanged()) {
        await copyFallback();
        overlay.showToast({ variant: "info", message: clipboardToastMessage });
        return;
      }

      showCompletionToast(overlay, { usedFallback, profileName, usageSummary });
      return;
    }

    try {
      document.execCommand("insertText", false, result);
    } catch {
      // Ověříme výsledek po jednom snímku níže
    }

    await nextAnimationFrame();

    if (host.innerText === beforeText) {
      await copyFallback();
      overlay.showToast({ variant: "info", message: clipboardToastMessage });
      return;
    }

    showCompletionToast(overlay, { usedFallback, profileName, usageSummary });
  }

  globalThis.PisarDomHelpers = Object.freeze({
    isHostnameBlacklisted,
    isSensitiveField,
    isTextControl,
    isWritableTextControl,
    getDeepActiveElement,
    findContentEditableRoot,
    getSelectionRect,
    copyTextSafe,
    applyToInputControl,
    applyToContentEditable
  });
})();
