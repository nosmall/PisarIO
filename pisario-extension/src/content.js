/**
 * Content Script rozšíření PísařIO:
 * - zachycení kontextu při contextmenu i Alt+Q
 * - rozlišení 5 kontextových režimů s odstupňovanými limity délky
 * - komunikace se Service Workerem a propojení na PisarOverlay + PisarDomHelpers
 */
(() => {
  if (globalThis.__PISARIO_CONTENT_LOADED__) {
    return;
  }
  globalThis.__PISARIO_CONTENT_LOADED__ = true;

  const CANVAS_ONLY_HOSTS = new Set(["docs.google.com"]);
  const RIGHT_CLICK_TTL_MS = 30000;

  const dom = globalThis.PisarDomHelpers;
  const inlineReplace = globalThis.PisarInlineReplace || null;
  const overlay = new globalThis.PisarOverlay();
  const pendingContexts = new Map();
  let lastRightClickSnapshot = null;
  let activePopoverRerunId = null;

  function rememberSelectionSnapshot(snapshot) {
    lastRightClickSnapshot = {
      timestamp: Date.now(),
      target: snapshot?.target ?? null,
      activeElement: snapshot?.activeElement ?? null,
      selectionText: String(snapshot?.selectionText ?? ""),
      range: snapshot?.range ?? null,
      inputStart: typeof snapshot?.inputStart === "number" ? snapshot.inputStart : null,
      inputEnd: typeof snapshot?.inputEnd === "number" ? snapshot.inputEnd : null,
      anchorRect: snapshot?.anchorRect ?? null
    };
  }

  function captureRightClickSnapshot(event) {
    // Snapshot smí vzniknout jen z reálného pravého kliku uživatele
    if (!event.isTrusted) return;
    const target = event.target instanceof Element ? event.target : null;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selection = window.getSelection();
    let clonedRange = null;

    if (selection && selection.rangeCount > 0) {
      try {
        clonedRange = selection.getRangeAt(0).cloneRange();
      } catch {
        clonedRange = null;
      }
    }

    const control = dom.isTextControl(target)
      ? target
      : dom.isTextControl(active)
        ? active
        : null;

    lastRightClickSnapshot = {
      timestamp: Date.now(),
      target,
      activeElement: active,
      selectionText: selection ? selection.toString() : "",
      range: clonedRange,
      inputStart: control ? control.selectionStart : null,
      inputEnd: control ? control.selectionEnd : null,
      anchorRect: dom.getSelectionRect(selection, control || target || active)
    };
  }

  document.addEventListener("contextmenu", captureRightClickSnapshot, true);

  function consumeFreshRightClickSnapshot() {
    const snap = lastRightClickSnapshot;
    lastRightClickSnapshot = null;
    if (snap && Date.now() - snap.timestamp <= RIGHT_CLICK_TTL_MS) {
      return snap;
    }
    return null;
  }

  function warnSelectionLimit(maxSelectionChars) {
    overlay.showToast({
      variant: "warning",
      message: `Výběr překračuje limit ${maxSelectionChars.toLocaleString("cs-CZ")} znaků.`
    });
    return { ok: false, reason: "LIMIT_EXCEEDED" };
  }

  function warnFullFieldLimit(maxFullFieldChars) {
    overlay.showToast({
      variant: "warning",
      message: `Pole je příliš dlouhé (>${maxFullFieldChars.toLocaleString("cs-CZ")} znaků) – označ prosím konkrétní část textu.`
    });
    return { ok: false, reason: "FULL_FIELD_LIMIT_EXCEEDED" };
  }

  function extractContext(requestId, limits) {
    const maxFullFieldChars = limits?.maxFullFieldChars ?? 10000;
    const maxSelectionChars = limits?.maxSelectionChars ?? 40000;

    const snapshot = consumeFreshRightClickSnapshot();
    const active = dom.getDeepActiveElement ? dom.getDeepActiveElement() : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const selection = window.getSelection();
    const liveSelectionText = selection ? selection.toString() : "";

    // 0. Ochrana citlivých polí (hesla / platební údaje)
    if (dom.isSensitiveField(active) || dom.isSensitiveField(snapshot?.target)) {
      overlay.showToast({
        variant: "warning",
        message: "Citlivé pole (heslo nebo platební údaje) PísařIO nezpracovává."
      });
      return { ok: false, reason: "SENSITIVE_FIELD" };
    }

    // Režim 4: Google Docs / uzavřené Canvas editory
    if (CANVAS_ONLY_HOSTS.has(window.location.hostname.toLowerCase())) {
      const candidateText = liveSelectionText.trim()
        ? liveSelectionText
        : (snapshot?.selectionText ?? "");
      if (!candidateText.trim()) {
        overlay.showToast({
          variant: "info",
          message:
            "Google Docs používá uzavřený Canvas – označ text mimo Canvas nebo použij standardní textové pole."
        });
        return { ok: false, reason: "CANVAS_EMPTY_SELECTION" };
      }
      if (candidateText.length > maxSelectionChars) {
        return warnSelectionLimit(maxSelectionChars);
      }

      const anchorRect = dom.getSelectionRect(selection, active) || snapshot?.anchorRect || null;
      pendingContexts.set(requestId, {
        mode: "canvas-clipboard",
        anchorRect,
        originalText: candidateText
      });
      return { ok: true, mode: "canvas-clipboard", text: candidateText };
    }

    // Režim 1 & 2a: INPUT / TEXTAREA
    const control = dom.isTextControl(active)
      ? active
      : snapshot?.target && dom.isTextControl(snapshot.target)
        ? snapshot.target
        : null;

    if (control) {
      const liveStart = typeof control.selectionStart === "number" ? control.selectionStart : 0;
      const liveEnd = typeof control.selectionEnd === "number" ? control.selectionEnd : liveStart;
      const useSnapshotRange =
        liveEnd <= liveStart &&
        snapshot?.target === control &&
        typeof snapshot?.inputStart === "number" &&
        typeof snapshot?.inputEnd === "number" &&
        snapshot.inputEnd > snapshot.inputStart &&
        snapshot.inputEnd <= control.value.length &&
        (!snapshot.selectionText ||
          control.value.slice(snapshot.inputStart, snapshot.inputEnd) === snapshot.selectionText);
      const start = useSnapshotRange ? snapshot.inputStart : liveStart;
      const end = useSnapshotRange ? snapshot.inputEnd : liveEnd;
      const hasRange = end > start;
      const anchorRect = snapshot?.anchorRect || control.getBoundingClientRect();

      if (!dom.isWritableTextControl(control)) {
        const roText = hasRange ? control.value.slice(start, end) : "";
        if (!roText.trim()) {
          overlay.showToast({
            variant: "info",
            message: "Pole je jen pro čtení – nejprve v něm označ text."
          });
          return { ok: false, reason: "READONLY_NO_SELECTION" };
        }
        if (roText.length > maxSelectionChars) {
          return warnSelectionLimit(maxSelectionChars);
        }
        pendingContexts.set(requestId, {
          mode: "readonly-selection",
          anchorRect,
          sourceText: roText,
          range: null
        });
        return { ok: true, mode: "readonly-selection", text: roText };
      }

      if (hasRange) {
        const selected = control.value.slice(start, end);
        if (!selected.trim()) {
          overlay.showToast({ variant: "info", message: "Označení obsahuje pouze mezery." });
          return { ok: false, reason: "WHITESPACE_ONLY" };
        }
        if (selected.length > maxSelectionChars) {
          return warnSelectionLimit(maxSelectionChars);
        }
        pendingContexts.set(requestId, {
          mode: "editable-input-selection",
          element: control,
          start,
          end,
          originalFullValue: control.value,
          originalText: selected,
          anchorRect
        });
        return { ok: true, mode: "editable-selection", text: selected };
      }

      const fullValue = control.value;
      if (!fullValue.trim()) {
        overlay.showToast({ variant: "info", message: "Textové pole je prázdné." });
        return { ok: false, reason: "EMPTY_FIELD" };
      }
      if (fullValue.length > maxFullFieldChars) {
        return warnFullFieldLimit(maxFullFieldChars);
      }

      pendingContexts.set(requestId, {
        mode: "editable-input-full",
        element: control,
        originalFullValue: fullValue,
        originalText: fullValue,
        anchorRect
      });
      return { ok: true, mode: "editable-full", text: fullValue };
    }

    // Režim 3 & 2b: contenteditable (Gmail, Slack, Facebook, LinkedIn, X, Reddit)
    const liveRange =
      selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const activeRange =
      liveRange && !liveRange.collapsed
        ? liveRange
        : snapshot?.range && !snapshot.range.collapsed
          ? snapshot.range
          : liveRange;
    const ceHost =
      dom.findContentEditableRoot(activeRange?.commonAncestorContainer) ||
      dom.findContentEditableRoot(active) ||
      dom.findContentEditableRoot(snapshot?.target);

    if (ceHost) {
      const anchorRect =
        (liveRange && !liveRange.collapsed ? dom.getSelectionRect(selection, ceHost) : null) ||
        snapshot?.anchorRect ||
        dom.getSelectionRect(selection, ceHost) ||
        null;
      const selectedInCe = liveSelectionText.trim()
        ? liveSelectionText
        : activeRange && !activeRange.collapsed
          ? activeRange.toString()
          : snapshot?.selectionText?.trim()
            ? snapshot.selectionText
            : "";

      if (selectedInCe.trim() && activeRange && !activeRange.collapsed) {
        if (selectedInCe.length > maxSelectionChars) {
          return warnSelectionLimit(maxSelectionChars);
        }
        pendingContexts.set(requestId, {
          mode: "editable-ce-selection",
          host: ceHost,
          range: activeRange.cloneRange(),
          originalHostText: ceHost.innerText,
          originalText: selectedInCe,
          anchorRect
        });
        return { ok: true, mode: "editable-selection", text: selectedInCe };
      }

      const fullCeText = ceHost.innerText;
      if (!fullCeText.trim()) {
        overlay.showToast({ variant: "info", message: "Textové pole je prázdné." });
        return { ok: false, reason: "EMPTY_FIELD" };
      }
      if (fullCeText.length > maxFullFieldChars) {
        return warnFullFieldLimit(maxFullFieldChars);
      }

      pendingContexts.set(requestId, {
        mode: "editable-ce-full",
        host: ceHost,
        originalHostText: fullCeText,
        originalText: fullCeText,
        anchorRect
      });
      return { ok: true, mode: "editable-full", text: fullCeText };
    }

    // Režim 5: Statický (needitovatelný) text na webu
    const staticText = liveSelectionText.trim()
      ? liveSelectionText
      : snapshot?.selectionText?.trim()
        ? snapshot.selectionText
        : "";

    if (staticText.trim()) {
      if (staticText.length > maxSelectionChars) {
        return warnSelectionLimit(maxSelectionChars);
      }
      const anchorRect = dom.getSelectionRect(selection, active) || snapshot?.anchorRect || null;
      let staticRange = null;
      if (liveSelectionText.trim() && selection && selection.rangeCount > 0) {
        try {
          staticRange = selection.getRangeAt(0).cloneRange();
        } catch {
          staticRange = null;
        }
      } else if (snapshot?.range) {
        try {
          staticRange = snapshot.range.cloneRange();
        } catch {
          staticRange = null;
        }
      }
      pendingContexts.set(requestId, {
        mode: "readonly-selection",
        anchorRect,
        sourceText: staticText,
        range: staticRange
      });
      return { ok: true, mode: "readonly-selection", text: staticText };
    }

    overlay.showToast({
      variant: "info",
      message: "Označ text nebo klikni kurzorem do textového pole."
    });
    return { ok: false, reason: "NO_CONTEXT" };
  }

  async function copyFormattedResult(text, outputFormat = "plain") {
    const value = String(text ?? "");
    const richFormat = globalThis.PisarRichFormat || null;
    if (
      outputFormat === "rich" &&
      richFormat &&
      typeof richFormat.renderRichHtml === "function" &&
      typeof richFormat.renderPlainTextFromMarkdown === "function"
    ) {
      const plainText = richFormat.renderPlainTextFromMarkdown(value);
      const safeHtml = richFormat.renderRichHtml(value);
      return dom.copyTextSafe(plainText, { html: safeHtml, richSource: value });
    }
    return dom.copyTextSafe(value);
  }

  function formatUsageToastSuffix(usageSummary) {
    const label = typeof usageSummary?.label === "string" ? usageSummary.label.trim() : "";
    return label ? ` • ${label}` : "";
  }

  function showInlineAppliedToast(payload) {
    const suffix = payload.usedFallback
      ? ` (záložní profil: ${payload.profileName})`
      : "";
    const usageSuffix = formatUsageToastSuffix(payload.usageSummary);
    overlay.showToast({
      variant: "success",
      message: `Přeloženo ve stránce – kliknutím vrátíš originál${suffix}${usageSuffix}`
    });
  }

  function applyInlineReplacement(ctx, payload, textToInsert) {
    if (!inlineReplace || !ctx.range) {
      return false;
    }
    const check = inlineReplace.canReplaceRangeInline(ctx.range);
    if (!check.ok) {
      return false;
    }

    const outputFormat = payload.outputFormat || "plain";
    const res = inlineReplace.replaceRangeInline(ctx.range, textToInsert, {
      overlay,
      profileName: payload.profileName,
      usedFallback: payload.usedFallback,
      usageSummary: payload.usageSummary || null,
      outputFormat,
      onCopy: (text, format) => copyFormattedResult(text, format || outputFormat),
      onOpenPopover: (entry) => {
        openReadingPopover(
          {
            ...ctx,
            anchorRect: entry.anchorRect || ctx.anchorRect,
            range: null,
            inlineUpdater: entry.updateText
          },
          {
            ...payload,
            result: entry.resultText,
            profileName: entry.profileName,
            usedFallback: entry.usedFallback,
            usageSummary: entry.usageSummary || null,
            outputFormat: entry.outputFormat || outputFormat
          }
        );
      }
    });

    if (!res.ok) {
      return false;
    }

    showInlineAppliedToast(payload);
    return true;
  }

  function openReadingPopover(ctx, payload) {
    const initialFormat = payload.outputFormat || "plain";
    const canReplace = Boolean(
      typeof ctx.inlineUpdater === "function" ||
        (inlineReplace && ctx.range && inlineReplace.canReplaceRangeInline(ctx.range).ok)
    );

    const onReplaceInline = canReplace
      ? (currentText, meta) => {
          overlay.hideReadingPopover();
          const nextFormat = meta?.outputFormat || initialFormat;
          const nextPayload = {
            ...payload,
            result: currentText,
            outputFormat: nextFormat,
            templateId: meta?.templateId || payload.templateId,
            profileName: meta?.profileName || payload.profileName,
            usedFallback:
              typeof meta?.usedFallback === "boolean"
                ? meta.usedFallback
                : payload.usedFallback,
            usageSummary:
              meta && "usageSummary" in meta
                ? meta.usageSummary || null
                : payload.usageSummary || null,
            googleTranslateUrl:
              typeof meta?.googleTranslateUrl === "string"
                ? meta.googleTranslateUrl
                : payload.googleTranslateUrl || ""
          };

          if (typeof ctx.inlineUpdater === "function") {
            const updated = ctx.inlineUpdater(currentText, {
              profileName: nextPayload.profileName,
              usedFallback: nextPayload.usedFallback,
              usageSummary: nextPayload.usageSummary,
              outputFormat: nextFormat
            });
            if (updated) {
              showInlineAppliedToast(nextPayload);
              return;
            }
          }

          if (!applyInlineReplacement(ctx, nextPayload, currentText)) {
            overlay.showToast({
              variant: "warning",
              message: "Text na stránce se mezitím změnil – nelze jej přímo nahradit."
            });
          }
        }
      : null;

    overlay.showReadingPopover({
      anchorRect: ctx.anchorRect,
      templateId: payload.templateId,
      templateTitle: payload.templateTitle,
      availableTemplates: payload.availableTemplates,
      profileName: payload.profileName,
      usedFallback: payload.usedFallback,
      usageSummary: payload.usageSummary || null,
      googleTranslateUrl: payload.googleTranslateUrl || "",
      resultText: payload.result,
      outputFormat: initialFormat,
      onCopy: (text, format) => copyFormattedResult(text, format || initialFormat),
      onReplaceInline,
      onSwitchTemplate: async (nextTemplateId) => {
        if (activePopoverRerunId) {
          void chrome.runtime.sendMessage({
            type: "PISARIO_CANCEL_REQUEST",
            requestId: activePopoverRerunId
          });
        }
        const rerunId = `popover-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        activePopoverRerunId = rerunId;

        try {
          return await chrome.runtime.sendMessage({
            type: "PISARIO_RERUN_POPOVER",
            requestId: rerunId,
            templateId: nextTemplateId,
            text: ctx.sourceText
          });
        } catch {
          return { ok: false, error: "Nepodařilo se spojit se službou PísařIO." };
        } finally {
          if (activePopoverRerunId === rerunId) activePopoverRerunId = null;
        }
      },
      onClose: () => {
        if (activePopoverRerunId) {
          void chrome.runtime.sendMessage({
            type: "PISARIO_CANCEL_REQUEST",
            requestId: activePopoverRerunId
          });
          activePopoverRerunId = null;
        }
      }
    });
  }

  async function applyResult(payload) {
    const ctx = pendingContexts.get(payload.requestId);
    pendingContexts.delete(payload.requestId);
    overlay.hideLoading();
    if (!ctx) return;

    if (ctx.mode === "editable-input-selection" || ctx.mode === "editable-input-full") {
      await dom.applyToInputControl(overlay, ctx, payload);
      return;
    }

    if (ctx.mode === "editable-ce-selection" || ctx.mode === "editable-ce-full") {
      await dom.applyToContentEditable(overlay, ctx, payload);
      return;
    }

    if (ctx.mode === "canvas-clipboard") {
      const outputFormat = payload.outputFormat || "plain";
      await copyFormattedResult(payload.result, outputFormat);
      const suffix = payload.usedFallback
        ? ` (záložní profil: ${payload.profileName})`
        : "";
      const usageSuffix = formatUsageToastSuffix(payload.usageSummary);
      overlay.showToast({
        variant: "info",
        message:
          outputFormat === "rich"
            ? `Zkopírováno s formátováním do schránky – vlož přes Ctrl+V${suffix}${usageSuffix}`
            : `Zkopírováno do schránky – vlož přes Ctrl+V${suffix}${usageSuffix}`
      });
      return;
    }

    if (payload.readonlyMode === "inline") {
      if (applyInlineReplacement(ctx, payload, payload.result)) {
        return;
      }
      overlay.showToast({
        variant: "info",
        message: "V tomto prvku nelze text přímo přepsat – otevřena čtecí bublina."
      });
    }

    openReadingPopover(ctx, payload);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Přijímáme výhradně zprávy z vlastního rozšíření
    if (sender?.id !== chrome.runtime.id || !message?.type) return false;

    if (message.type === "PISARIO_SHOW_TOAST") {
      overlay.showToast({
        message: message.message,
        variant: message.variant || "info"
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "PISARIO_EXTRACT_CONTEXT") {
      if (dom.isHostnameBlacklisted(window.location.hostname, message.blacklist)) {
        overlay.showToast({
          variant: "warning",
          message: "PísařIO je na této doméně zakázán (Blacklist)."
        });
        sendResponse({ ok: false, reason: "BLACKLISTED" });
        return false;
      }
      sendResponse(extractContext(message.requestId, message.limits));
      return false;
    }

    if (message.type === "PISARIO_SET_LOADING") {
      const ctx = pendingContexts.get(message.requestId);
      overlay.showLoading({
        anchorRect: ctx?.anchorRect ?? null,
        label: message.label || "PísařIO pracuje…",
        onCancel: () => {
          pendingContexts.delete(message.requestId);
          void chrome.runtime.sendMessage({
            type: "PISARIO_CANCEL_REQUEST",
            requestId: message.requestId
          });
        }
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "PISARIO_APPLY_RESULT") {
      void applyResult(message);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "PISARIO_CHROME_LOCAL_TRANSLATE") {
      const runner = globalThis.PisarChromeLocalTranslator;
      if (!runner || typeof runner.translateText !== "function") {
        sendResponse({
          ok: false,
          unavailable: true,
          code: "CHROME_TRANSLATOR_UNAVAILABLE",
          error: "Lokální překladač Chromu není v tomto rámu dostupný."
        });
        return false;
      }
      void Promise.resolve()
        .then(() =>
          runner.translateText({
            text: message.text,
            sourceLang: message.sourceLang,
            targetLang: message.targetLang,
            timeoutMs: message.timeoutMs
          })
        )
        .then((res) => {
          sendResponse(
            res && typeof res === "object"
              ? res
              : {
                  ok: false,
                  unavailable: true,
                  code: "CHROME_TRANSLATOR_UNAVAILABLE",
                  error: "Lokální překladač Chromu vrátil neplatnou odpověď."
                }
          );
        })
        .catch((err) => {
          sendResponse({
            ok: false,
            unavailable: true,
            code: "CHROME_TRANSLATOR_UNAVAILABLE",
            error:
              err instanceof Error && err.message
                ? err.message
                : "Lokální překladač Chromu není v tomto rámu dostupný."
          });
        });
      return true;
    }

    if (message.type === "PISARIO_SHOW_ERROR") {
      pendingContexts.delete(message.requestId);
      overlay.hideLoading();
      overlay.showToast({
        variant: message.cancelled ? "info" : "error",
        message: message.message
      });
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  globalThis.PisarContentBridge = Object.freeze({
    overlay,
    rememberSelectionSnapshot
  });
})();
