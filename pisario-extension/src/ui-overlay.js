/**
 * Izolovaná vizuální vrstva PísařIO v Shadow DOM:
 * - Loading pilulka s tlačítkem zrušení (× / Esc)
 * - Toast notifikace
 * - Kompaktní 1řádková tažitelná Čtecí bublina s připnutím 📌 a přepínačem šablon
 * - Mini-lišta akcí nad přeloženým textem ve stránce (↩ Vrátit originál / Kopírovat / V bublině)
 *
 * Bezpečnostní záruka: pracuje výhradně přes DOM API a textContent.
 */
(() => {
  if (globalThis.__PISARIO_OVERLAY_LOADED__) return;
  globalThis.__PISARIO_OVERLAY_LOADED__ = true;

  const ROOT_ID = "pisario-root";
  const VIEWPORT_MARGIN = 12;
  const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

  function createEl(tag, className = "", text = null, attrs = null) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null) node.textContent = text;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    }
    return node;
  }

  function createBtn(className, text, onClick, { title = "", attrs = null } = {}) {
    const btn = createEl("button", className, text, attrs);
    btn.type = "button";
    if (title) btn.title = title;
    if (typeof onClick === "function") btn.addEventListener("click", onClick);
    return btn;
  }

  function createCopyBtn(className, runCopy, { failLabel = "Selhalo", resetMs = 2000 } = {}) {
    let timer = null;
    const btn = createBtn(className, "Kopírovat", async (evt) => {
      evt.stopPropagation();
      const copied = await runCopy();
      if (copied === null) return;
      btn.textContent = copied ? "Zkopírováno ✓" : failLabel;
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.textContent = "Kopírovat";
      }, resetMs);
    });
    return { btn, clearTimer: () => clearTimeout(timer) };
  }

  function renderPopoverBody(body, text, outputFormat) {
    const value = String(text ?? "");
    const richFormat = globalThis.PisarRichFormat || null;
    if (
      outputFormat === "rich" &&
      richFormat &&
      typeof richFormat.buildRichDomFragment === "function"
    ) {
      body.dataset.rich = "true";
      body.replaceChildren(richFormat.buildRichDomFragment(value, document));
    } else {
      body.dataset.rich = "false";
      body.textContent = value;
    }
  }

  function appendProfileBadges(container, profileName, usedFallback) {
    container.replaceChildren();
    const label = profileName || "AI profil";
    const mainBadge = createEl("span", "pisario-badge", label);
    mainBadge.title = `Použitý AI profil: ${label}`;
    container.appendChild(mainBadge);
    if (usedFallback) {
      const fb = createEl("span", "pisario-badge pisario-badge-fallback", "Záložní");
      fb.title = "Použit záložní AI profil";
      container.appendChild(fb);
    }
  }

  function bindOverlayDismiss(targetEl, { isPinned = () => false, onHide, onResize } = {}) {
    const onKeyDown = (evt) => {
      if (evt.key !== "Escape") return;
      evt.preventDefault();
      evt.stopPropagation();
      onHide();
    };
    const onOutsidePointerDown = (evt) => {
      if (isPinned()) return;
      const path = typeof evt.composedPath === "function" ? evt.composedPath() : [];
      if (!path.includes(targetEl)) onHide();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    if (onResize) window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      if (onResize) window.removeEventListener("resize", onResize);
    };
  }

  function bindHeaderDrag(header, card, { onDragged, clampPosition }) {
    let dragState = null;

    const onDragMove = (evt) => {
      if (!dragState) return;
      if (dragState.pointerId !== null && evt.pointerId !== dragState.pointerId) return;
      const dx = evt.clientX - dragState.startX;
      const dy = evt.clientY - dragState.startY;
      if (dx !== 0 || dy !== 0) onDragged();
      clampPosition(dragState.originLeft + dx, dragState.originTop + dy);
    };

    const stopDragging = () => {
      if (!dragState) return;
      const activePointerId = dragState.pointerId;
      dragState = null;
      delete header.dataset.dragging;
      delete card.dataset.dragging;
      window.removeEventListener("pointermove", onDragMove, true);
      window.removeEventListener("pointerup", stopDragging, true);
      window.removeEventListener("pointercancel", stopDragging, true);
      if (activePointerId !== null && typeof header.releasePointerCapture === "function") {
        try {
          if (header.hasPointerCapture?.(activePointerId)) {
            header.releasePointerCapture(activePointerId);
          }
        } catch {
          // Syntetické nebo již uvolněné zachycení ukazatele
        }
      }
    };

    header.addEventListener("pointerdown", (evt) => {
      if (evt.pointerType === "mouse" && evt.button !== 0) return;
      if (evt.target instanceof Element && evt.target.closest("select, option, button")) return;
      evt.preventDefault();
      const rect = card.getBoundingClientRect();
      dragState = {
        pointerId: typeof evt.pointerId === "number" ? evt.pointerId : null,
        startX: evt.clientX,
        startY: evt.clientY,
        originLeft: rect.left,
        originTop: rect.top
      };
      header.dataset.dragging = "true";
      card.dataset.dragging = "true";
      if (dragState.pointerId !== null && typeof header.setPointerCapture === "function") {
        try {
          header.setPointerCapture(dragState.pointerId);
        } catch {
          // Syntetická událost bez aktivního pointeru
        }
      }
      window.addEventListener("pointermove", onDragMove, true);
      window.addEventListener("pointerup", stopDragging, true);
      window.addEventListener("pointercancel", stopDragging, true);
    });

    return stopDragging;
  }

  class PisarOverlay {
    constructor() {
      this.host = null;
      this.shadow = null;
      this.slots = {
        loading: null,
        toast: null,
        popover: null,
        toolbar: null,
        selectionPill: null
      };
    }

    hasBlockingOverlay() {
      return Boolean(this.slots.loading || this.slots.popover || this.slots.toolbar);
    }

    hideSelectionPill() { this.clearSlot("selectionPill"); }

    ensureRoot() {
      if (this.host && this.host.isConnected && this.shadow) return this.shadow;
      const existing = document.getElementById(ROOT_ID);
      if (existing && existing.shadowRoot) {
        this.host = existing;
        this.shadow = existing.shadowRoot;
        return this.shadow;
      }

      const host = document.createElement("div");
      host.id = ROOT_ID;
      const shadow = host.attachShadow({ mode: "open" });
      const styleEl = document.createElement("style");
      styleEl.textContent = globalThis.PISARIO_OVERLAY_STYLES || "";
      shadow.appendChild(styleEl);

      (document.documentElement || document.body).appendChild(host);
      this.host = host;
      this.shadow = shadow;
      return shadow;
    }

    clearSlot(name) {
      const slot = this.slots[name];
      if (!slot) return;
      this.slots[name] = null;
      if (typeof slot.cleanup === "function") slot.cleanup();
      if (slot.el) slot.el.remove();
    }

    positionElement(el, anchorRect, { preferAbove = false } = {}) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = el.getBoundingClientRect();

      if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) {
        el.style.left = `${Math.max(VIEWPORT_MARGIN, vw - rect.width - 20)}px`;
        el.style.top = `${Math.max(VIEWPORT_MARGIN, vh - rect.height - 20)}px`;
        return;
      }

      const left = clamp(
        anchorRect.left,
        VIEWPORT_MARGIN,
        Math.max(VIEWPORT_MARGIN, vw - rect.width - VIEWPORT_MARGIN)
      );
      const spaceBelow = vh - anchorRect.bottom - VIEWPORT_MARGIN;
      const spaceAbove = anchorRect.top - VIEWPORT_MARGIN;

      let top;
      if (preferAbove && spaceAbove >= rect.height + 8) top = anchorRect.top - rect.height - 8;
      else if (spaceBelow >= rect.height + 8) top = anchorRect.bottom + 8;
      else if (spaceAbove >= rect.height + 8) top = anchorRect.top - rect.height - 8;
      else top = clamp(anchorRect.bottom + 8, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, vh - rect.height - VIEWPORT_MARGIN));

      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
    }

    clampToViewport(el, left, top, headerEl = null) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = el.getBoundingClientRect();
      const headerHeight = headerEl ? headerEl.getBoundingClientRect().height || 38 : 38;
      const maxLeft = Math.max(VIEWPORT_MARGIN, vw - rect.width - VIEWPORT_MARGIN);
      const maxTop = Math.max(
        VIEWPORT_MARGIN,
        rect.height + 2 * VIEWPORT_MARGIN <= vh ? vh - rect.height - VIEWPORT_MARGIN : vh - headerHeight - VIEWPORT_MARGIN
      );
      el.style.left = `${Math.round(clamp(left, VIEWPORT_MARGIN, maxLeft))}px`;
      el.style.top = `${Math.round(clamp(top, VIEWPORT_MARGIN, maxTop))}px`;
    }

    keepInViewport(el, headerEl = null) {
      const rect = el.getBoundingClientRect();
      const left = Number.parseFloat(el.style.left);
      const top = Number.parseFloat(el.style.top);
      this.clampToViewport(el, Number.isFinite(left) ? left : rect.left, Number.isFinite(top) ? top : rect.top, headerEl);
    }

    bindDrag(header, card, { onDragged = () => {} } = {}) {
      return bindHeaderDrag(header, card, {
        onDragged,
        clampPosition: (left, top) => this.clampToViewport(card, left, top, header)
      });
    }

    showLoading({ anchorRect = null, label = "PísařIO pracuje…", onCancel = null } = {}) {
      this.hideSelectionPill();
      this.hideLoading();
      const shadow = this.ensureRoot();
      const cancel = () => {
        this.hideLoading();
        if (typeof onCancel === "function") onCancel();
      };

      const pill = createEl("div", "pisario-pill", null, { role: "status", "aria-live": "polite" });
      const cancelBtn = createBtn(
        "pisario-icon-btn",
        "×",
        (evt) => {
          evt.stopPropagation();
          cancel();
        },
        { title: "Zrušit (Esc)", attrs: { "aria-label": "Zrušit akci PísařIO" } }
      );
      pill.append(
        createEl("span", "pisario-dot"),
        createEl("span", "pisario-pill-label", label),
        cancelBtn
      );
      shadow.appendChild(pill);
      this.positionElement(pill, anchorRect, { preferAbove: true });

      const onEsc = (evt) => {
        if (evt.key !== "Escape") return;
        evt.preventDefault();
        evt.stopPropagation();
        cancel();
      };
      document.addEventListener("keydown", onEsc, true);
      this.slots.loading = {
        el: pill,
        cleanup: () => document.removeEventListener("keydown", onEsc, true)
      };
    }

    hideLoading() { this.clearSlot("loading"); }

    showToast({ message, variant = "info", durationMs = null } = {}) {
      if (!message) return;
      this.hideToast();
      const shadow = this.ensureRoot();

      const toast = createEl("div", "pisario-toast", String(message), {
        role: variant === "error" ? "alert" : "status"
      });
      toast.dataset.variant = variant;
      toast.addEventListener("click", () => this.hideToast());
      shadow.appendChild(toast);

      const timeout =
        typeof durationMs === "number" ? durationMs : variant === "error" ? 5000 : 3400;
      const timer = setTimeout(() => this.hideToast(), timeout);
      this.slots.toast = { el: toast, cleanup: () => clearTimeout(timer) };
    }

    hideToast() { this.clearSlot("toast"); }

    showReadingPopover(options = {}) {
      const {
        anchorRect = null, templateId = "", templateTitle = "Výsledek",
        availableTemplates = [], profileName = "", usedFallback = false,
        resultText = "", outputFormat = "plain", onCopy = null, onReplaceInline = null,
        onSwitchTemplate = null, onClose = null
      } = options;

      this.hideSelectionPill();
      this.hideInlineActionsToolbar();
      this.hideReadingPopover();
      const shadow = this.ensureRoot();

      const card = createEl("section", "pisario-popover", null, {
        role: "dialog",
        "aria-label": "PísařIO • výsledek zpracování textu"
      });
      const header = createEl("div", "pisario-popover-header");
      const dragHandle = createEl("span", "pisario-drag-handle", "⋮⋮", { "aria-hidden": "true" });
      dragHandle.title = "Přetáhni pro přesunutí okna";
      const brand = createEl("span", "pisario-brand", "PísařIO");

      let templateControl;
      if (Array.isArray(availableTemplates) && availableTemplates.length > 0) {
        const select = createEl("select", "pisario-select", null, {
          "aria-label": "Přepnout šablonu PísařIO"
        });
        for (const tpl of availableTemplates) {
          const opt = document.createElement("option");
          opt.value = tpl.id;
          opt.textContent = tpl.isDefault ? `★ ${tpl.title}` : tpl.title;
          if (tpl.id === templateId) opt.selected = true;
          select.appendChild(opt);
        }
        templateControl = select;
      } else {
        templateControl = createEl("span", "pisario-pill-label", templateTitle);
      }

      let pinned = false;
      const pinBtn = createBtn(
        "pisario-icon-btn pisario-pin-btn",
        "📌",
        (evt) => {
          evt.stopPropagation();
          pinned = !pinned;
          pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
          pinBtn.dataset.pinned = pinned ? "true" : "false";
          pinBtn.title = pinned
            ? "Odepnout okno (kliknutí mimo zavře okno)"
            : "Připnout okno (nezavře se kliknutím mimo)";
        },
        {
          title: "Připnout okno (nezavře se kliknutím mimo)",
          attrs: { "aria-pressed": "false", "aria-label": "Připnout okno" }
        }
      );
      const closeBtn = createBtn("pisario-icon-btn", "×", () => this.hideReadingPopover(), {
        title: "Zavřít (Esc)",
        attrs: { "aria-label": "Zavřít čtecí bublinu" }
      });
      header.append(dragHandle, brand, templateControl, pinBtn, closeBtn);

      const body = createEl("div", "pisario-popover-body");
      renderPopoverBody(body, resultText, outputFormat);
      const footer = createEl("div", "pisario-popover-footer");
      const footerMeta = createEl("div", "pisario-footer-meta");
      appendProfileBadges(footerMeta, profileName, usedFallback);

      const footerActions = createEl("div", "pisario-footer-actions");
      const state = {
        text: resultText,
        outputFormat: outputFormat || "plain",
        templateId,
        profileName,
        usedFallback: Boolean(usedFallback)
      };

      let replaceBtn = null;
      if (typeof onReplaceInline === "function") {
        replaceBtn = createBtn("pisario-btn-secondary", "Nahradit na stránce", () => {
          if (!state.text) return;
          onReplaceInline(state.text, {
            templateId: state.templateId,
            profileName: state.profileName,
            usedFallback: state.usedFallback,
            outputFormat: state.outputFormat
          });
        });
        footerActions.appendChild(replaceBtn);
      }

      const { btn: copyBtn, clearTimer: clearCopyTimer } = createCopyBtn(
        "pisario-btn-primary",
        async () => {
          if (!state.text) return null;
          return typeof onCopy === "function"
            ? Boolean(await onCopy(state.text, state.outputFormat))
            : false;
        },
        { failLabel: "Kopírování selhalo", resetMs: 2000 }
      );
      footerActions.appendChild(copyBtn);
      footer.append(footerMeta, footerActions);

      let userDragged = false;
      const stopDragging = bindHeaderDrag(header, card, {
        onDragged: () => { userDragged = true; },
        clampPosition: (left, top) => this.clampToViewport(card, left, top, header)
      });

      if (templateControl instanceof HTMLSelectElement && typeof onSwitchTemplate === "function") {
        templateControl.addEventListener("change", async () => {
          body.dataset.loading = "true";
          body.dataset.rich = "false";
          body.textContent = "PísařIO zpracovává novou šablonu…";
          copyBtn.disabled = true;
          if (replaceBtn) replaceBtn.disabled = true;

          const updated = await onSwitchTemplate(templateControl.value);
          if (this.slots.popover?.el !== card) return;

          body.dataset.loading = "false";
          if (updated?.ok) {
            state.text = updated.result;
            state.outputFormat = updated.outputFormat || "plain";
            state.templateId = updated.templateId || templateControl.value;
            state.profileName = updated.profileName || "";
            state.usedFallback = Boolean(updated.usedFallback);
            renderPopoverBody(body, state.text, state.outputFormat);
            appendProfileBadges(footerMeta, state.profileName, state.usedFallback);
            copyBtn.disabled = false;
            if (replaceBtn) replaceBtn.disabled = false;
            if (userDragged) this.keepInViewport(card, header);
            else this.positionElement(card, anchorRect);
          } else if (!updated?.cancelled) {
            body.dataset.rich = "false";
            body.textContent = updated?.error || "Nepodařilo se zpracovat zvolenou šablonu.";
            copyBtn.disabled = !state.text;
            if (replaceBtn) replaceBtn.disabled = !state.text;
          }
        });
      }

      card.append(header, body, footer);
      shadow.appendChild(card);
      this.positionElement(card, anchorRect);

      const unbindDismiss = bindOverlayDismiss(card, {
        isPinned: () => pinned,
        onHide: () => this.hideReadingPopover(),
        onResize: () => this.keepInViewport(card, header)
      });

      this.slots.popover = {
        el: card,
        cleanup: () => {
          stopDragging();
          clearCopyTimer();
          unbindDismiss();
          if (typeof onClose === "function") onClose();
        }
      };
    }

    hideReadingPopover() { this.clearSlot("popover"); }

    showInlineActionsToolbar(options = {}) {
      const {
        anchorRect = null, profileName = "", usedFallback = false,
        onRestore = null, onCopy = null, onOpenPopover = null, onClose = null
      } = options;

      this.hideSelectionPill();
      this.hideInlineActionsToolbar();
      const shadow = this.ensureRoot();

      const toolbar = createEl("div", "pisario-inline-toolbar", null, {
        role: "toolbar",
        "aria-label": "PísařIO • akce přeloženého textu"
      });
      toolbar.appendChild(
        createBtn("pisario-toolbar-btn pisario-toolbar-btn-accent", "↩ Vrátit originál", (evt) => {
          evt.stopPropagation();
          this.hideInlineActionsToolbar();
          if (typeof onRestore === "function") onRestore();
        })
      );

      const { btn: copyBtn, clearTimer: clearCopyTimer } = createCopyBtn(
        "pisario-toolbar-btn",
        async () => (typeof onCopy === "function" ? Boolean(await onCopy()) : false),
        { failLabel: "Selhalo", resetMs: 1800 }
      );
      toolbar.appendChild(copyBtn);

      if (typeof onOpenPopover === "function") {
        toolbar.appendChild(
          createBtn("pisario-toolbar-btn", "V bublině", (evt) => {
            evt.stopPropagation();
            this.hideInlineActionsToolbar();
            onOpenPopover();
          })
        );
      }

      if (profileName || usedFallback) {
        const badgeCls = usedFallback ? "pisario-badge pisario-badge-fallback" : "pisario-badge";
        toolbar.appendChild(createEl("span", badgeCls, usedFallback ? `${profileName || "AI"} · Záložní` : profileName));
      }

      toolbar.appendChild(
        createBtn("pisario-icon-btn", "×", (evt) => {
          evt.stopPropagation();
          this.hideInlineActionsToolbar();
        }, { title: "Zavřít (Esc)", attrs: { "aria-label": "Zavřít panel akcí" } })
      );

      shadow.appendChild(toolbar);
      this.positionElement(toolbar, anchorRect, { preferAbove: true });

      const unbindDismiss = bindOverlayDismiss(toolbar, {
        onHide: () => this.hideInlineActionsToolbar(),
        onResize: () => this.keepInViewport(toolbar)
      });

      this.slots.toolbar = {
        el: toolbar,
        cleanup: () => {
          clearCopyTimer();
          unbindDismiss();
          if (typeof onClose === "function") onClose();
        }
      };
    }

    hideInlineActionsToolbar() { this.clearSlot("toolbar"); }
  }

  globalThis.PisarOverlay = PisarOverlay;
})();
