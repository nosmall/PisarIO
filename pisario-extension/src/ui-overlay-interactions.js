/**
 * Interakční a geometrické pomocníky pro Shadow DOM overlay vrstvu PísařIO:
 * - Pure Core výpočty rozměrů při tažení a ořezání do viewportu
 * - Zavírání overlay prvků (Esc, kliknutí mimo, resize okna)
 * - Tažení hlavičky okna a změna velikosti Čtecí bubliny za pravý dolní roh
 *
 * Bezpečnostní záruka: pracuje výhradně přes DOM API bez HTML injekce.
 */
(() => {
  if (globalThis.__PISARIO_OVERLAY_INTERACTIONS_LOADED__) return;
  globalThis.__PISARIO_OVERLAY_INTERACTIONS_LOADED__ = true;

  const VIEWPORT_MARGIN = 12;
  const MIN_POPOVER_WIDTH = 320;
  const MIN_POPOVER_HEIGHT = 160;
  const NARROW_POPOVER_THRESHOLD = 440;
  const KEYBOARD_RESIZE_STEP = 20;

  const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

  function toFiniteNumber(val, fallback) {
    return typeof val === "number" && Number.isFinite(val) ? val : fallback;
  }

  function computeResizedDimensions({
    originWidth,
    originHeight,
    originLeft,
    originTop,
    dx = 0,
    dy = 0,
    viewportWidth,
    viewportHeight
  } = {}) {
    const safeOriginWidth = toFiniteNumber(originWidth, MIN_POPOVER_WIDTH);
    const safeOriginHeight = toFiniteNumber(originHeight, MIN_POPOVER_HEIGHT);
    const safeOriginLeft = toFiniteNumber(originLeft, VIEWPORT_MARGIN);
    const safeOriginTop = toFiniteNumber(originTop, VIEWPORT_MARGIN);
    const safeDx = toFiniteNumber(dx, 0);
    const safeDy = toFiniteNumber(dy, 0);
    const safeViewportWidth = toFiniteNumber(viewportWidth, MIN_POPOVER_WIDTH + 2 * VIEWPORT_MARGIN);
    const safeViewportHeight = toFiniteNumber(viewportHeight, MIN_POPOVER_HEIGHT + 2 * VIEWPORT_MARGIN);

    const maxWidth = Math.max(1, safeViewportWidth - safeOriginLeft - VIEWPORT_MARGIN);
    const minWidth = Math.min(MIN_POPOVER_WIDTH, maxWidth);
    const maxHeight = Math.max(1, safeViewportHeight - safeOriginTop - VIEWPORT_MARGIN);
    const minHeight = Math.min(MIN_POPOVER_HEIGHT, maxHeight);
    const width = Math.round(clamp(safeOriginWidth + safeDx, minWidth, maxWidth));
    const height = Math.round(clamp(safeOriginHeight + safeDy, minHeight, maxHeight));

    return {
      width,
      height,
      isNarrow: width < NARROW_POPOVER_THRESHOLD
    };
  }

  function clampCustomSizeToViewport({
    width,
    height,
    viewportWidth,
    viewportHeight
  } = {}) {
    const safeWidth = toFiniteNumber(width, MIN_POPOVER_WIDTH);
    const safeHeight = toFiniteNumber(height, MIN_POPOVER_HEIGHT);
    const safeViewportWidth = toFiniteNumber(viewportWidth, MIN_POPOVER_WIDTH + 2 * VIEWPORT_MARGIN);
    const safeViewportHeight = toFiniteNumber(viewportHeight, MIN_POPOVER_HEIGHT + 2 * VIEWPORT_MARGIN);

    const maxWidth = Math.max(1, safeViewportWidth - 2 * VIEWPORT_MARGIN);
    const maxHeight = Math.max(1, safeViewportHeight - 2 * VIEWPORT_MARGIN);
    const minWidth = Math.min(MIN_POPOVER_WIDTH, maxWidth);
    const minHeight = Math.min(MIN_POPOVER_HEIGHT, maxHeight);
    const clampedW = Math.round(clamp(safeWidth, minWidth, maxWidth));
    const clampedH = Math.round(clamp(safeHeight, minHeight, maxHeight));

    return {
      width: clampedW,
      height: clampedH,
      isNarrow: clampedW < NARROW_POPOVER_THRESHOLD
    };
  }

  function trySetPointerCapture(el, pointerId) {
    if (pointerId === null || typeof el?.setPointerCapture !== "function") return;
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // Syntetická událost bez aktivního pointeru
    }
  }

  function tryReleasePointerCapture(el, pointerId) {
    if (pointerId === null || typeof el?.releasePointerCapture !== "function") return;
    try {
      if (el.hasPointerCapture?.(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Syntetické nebo již uvolněné zachycení ukazatele
    }
  }

  function bindOverlayDismiss(targetEl, { isPinned = () => false, onHide, onResize } = {}) {
    const root = typeof targetEl?.getRootNode === "function" ? targetEl.getRootNode() : null;
    const shadowHost = root instanceof ShadowRoot ? root.host : null;
    const onKeyDown = (evt) => {
      if (!evt.isTrusted || evt.key !== "Escape") return;
      evt.preventDefault();
      evt.stopPropagation();
      onHide();
    };
    const onOutsidePointerDown = (evt) => {
      if (!evt.isTrusted || isPinned()) return;
      const path = typeof evt.composedPath === "function" ? evt.composedPath() : [];
      if (path.includes(targetEl)) return;
      // U closed Shadow DOM končí composedPath() z document listeneru na shadow hostu
      if (shadowHost && (path.includes(shadowHost) || evt.target === shadowHost)) return;
      onHide();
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

  function bindHeaderDrag(header, card, { onDragged = () => {}, clampPosition } = {}) {
    if (!header || !card) return () => {};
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
      tryReleasePointerCapture(header, activePointerId);
    };

    const onPointerDown = (evt) => {
      if (evt.pointerType === "mouse" && evt.button !== 0) return;
      if (evt.target instanceof Element && evt.target.closest("select, option, button")) return;
      evt.preventDefault();
      // Trvale vypne úvodní fade-in, aby se po puštění myši znovu nespustila animace
      card.style.animation = "none";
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
      trySetPointerCapture(header, dragState.pointerId);
      window.addEventListener("pointermove", onDragMove, true);
      window.addEventListener("pointerup", stopDragging, true);
      window.addEventListener("pointercancel", stopDragging, true);
    };

    header.addEventListener("pointerdown", onPointerDown);

    return () => {
      stopDragging();
      header.removeEventListener("pointerdown", onPointerDown);
    };
  }

  function bindPopoverResize(handle, card, { onResized = () => {}, onReset = () => {} } = {}) {
    if (!handle || !card) return () => {};
    let resizeState = null;

    const applySize = ({ width, height, isNarrow }) => {
      card.style.width = `${width}px`;
      card.style.height = `${height}px`;
      card.dataset.resized = "true";
      if (isNarrow) card.dataset.narrow = "true";
      else delete card.dataset.narrow;
    };

    const resetSize = () => {
      card.style.removeProperty("width");
      card.style.removeProperty("height");
      delete card.dataset.resized;
      delete card.dataset.narrow;
      onReset();
    };

    const onResizeMove = (evt) => {
      if (!resizeState) return;
      if (
        resizeState.pointerId !== null &&
        typeof evt.pointerId === "number" &&
        evt.pointerId !== resizeState.pointerId
      ) {
        return;
      }
      const dx = evt.clientX - resizeState.startX;
      const dy = evt.clientY - resizeState.startY;
      const next = computeResizedDimensions({
        originWidth: resizeState.originWidth,
        originHeight: resizeState.originHeight,
        originLeft: resizeState.originLeft,
        originTop: resizeState.originTop,
        dx,
        dy,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      });
      applySize(next);
      if (dx !== 0 || dy !== 0) {
        onResized({ width: next.width, height: next.height });
      }
    };

    const stopResizing = () => {
      if (!resizeState) return;
      const activePointerId = resizeState.pointerId;
      resizeState = null;
      delete handle.dataset.resizing;
      delete card.dataset.resizing;
      window.removeEventListener("pointermove", onResizeMove, true);
      window.removeEventListener("pointerup", stopResizing, true);
      window.removeEventListener("pointercancel", stopResizing, true);
      tryReleasePointerCapture(handle, activePointerId);
    };

    const onPointerDown = (evt) => {
      if (evt.pointerType === "mouse" && evt.button !== 0) return;
      evt.preventDefault();
      evt.stopPropagation();
      stopResizing();

      // Trvale vypne úvodní fade-in před měřením polohy i po uvolnění myši
      card.style.animation = "none";
      handle.dataset.resizing = "true";
      card.dataset.resizing = "true";
      const rect = card.getBoundingClientRect();
      const originLeft = Math.round(rect.left);
      const originTop = Math.round(rect.top);
      card.style.left = `${originLeft}px`;
      card.style.top = `${originTop}px`;

      resizeState = {
        pointerId: typeof evt.pointerId === "number" ? evt.pointerId : null,
        startX: evt.clientX,
        startY: evt.clientY,
        originWidth: rect.width,
        originHeight: rect.height,
        originLeft,
        originTop
      };

      trySetPointerCapture(handle, resizeState.pointerId);
      window.addEventListener("pointermove", onResizeMove, true);
      window.addEventListener("pointerup", stopResizing, true);
      window.addEventListener("pointercancel", stopResizing, true);
    };

    const onDoubleClick = (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      card.style.animation = "none";
      stopResizing();
      resetSize();
    };

    const onKeyDown = (evt) => {
      if (evt.key === "Escape") return;

      if (evt.key === "Home" || evt.key === "Enter") {
        evt.preventDefault();
        evt.stopPropagation();
        card.style.animation = "none";
        stopResizing();
        resetSize();
        return;
      }

      let dx = 0;
      let dy = 0;
      if (evt.key === "ArrowRight") dx = KEYBOARD_RESIZE_STEP;
      else if (evt.key === "ArrowLeft") dx = -KEYBOARD_RESIZE_STEP;
      else if (evt.key === "ArrowDown") dy = KEYBOARD_RESIZE_STEP;
      else if (evt.key === "ArrowUp") dy = -KEYBOARD_RESIZE_STEP;
      else return;

      evt.preventDefault();
      evt.stopPropagation();
      card.style.animation = "none";
      const rect = card.getBoundingClientRect();
      const styleLeft = Number.parseFloat(card.style.left);
      const styleTop = Number.parseFloat(card.style.top);
      const originLeft = Number.isFinite(styleLeft) ? Math.round(styleLeft) : Math.round(rect.left);
      const originTop = Number.isFinite(styleTop) ? Math.round(styleTop) : Math.round(rect.top);
      card.style.left = `${originLeft}px`;
      card.style.top = `${originTop}px`;

      const next = computeResizedDimensions({
        originWidth: rect.width,
        originHeight: rect.height,
        originLeft,
        originTop,
        dx,
        dy,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      });
      applySize(next);
      onResized({ width: next.width, height: next.height });
    };

    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("dblclick", onDoubleClick);
    handle.addEventListener("keydown", onKeyDown);

    return () => {
      stopResizing();
      handle.removeEventListener("pointerdown", onPointerDown);
      handle.removeEventListener("dblclick", onDoubleClick);
      handle.removeEventListener("keydown", onKeyDown);
    };
  }

  globalThis.PisarOverlayInteractions = Object.freeze({
    VIEWPORT_MARGIN,
    MIN_POPOVER_WIDTH,
    MIN_POPOVER_HEIGHT,
    NARROW_POPOVER_THRESHOLD,
    KEYBOARD_RESIZE_STEP,
    clamp,
    computeResizedDimensions,
    clampCustomSizeToViewport,
    bindOverlayDismiss,
    bindHeaderDrag,
    bindPopoverResize
  });
})();
