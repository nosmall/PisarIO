/**
 * Zapouzdřené CSS styly pro Výběrovou pilulku (Selection Pill) v Shadow DOM PísařIO.
 * Načítá se po ui-overlay-styles.js a rozšiřuje globalThis.PISARIO_OVERLAY_STYLES.
 */
(() => {
  if (globalThis.__PISARIO_SELECTION_PILL_STYLES_LOADED__) {
    return;
  }
  globalThis.__PISARIO_SELECTION_PILL_STYLES_LOADED__ = true;

  globalThis.PISARIO_OVERLAY_STYLES = (globalThis.PISARIO_OVERLAY_STYLES || "") + `
    .pisario-sel-trigger {
      position: fixed;
      pointer-events: auto;
      appearance: none;
      width: 30px;
      height: 30px;
      padding: 2px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg);
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.2), 0 1px 4px rgba(15, 23, 42, 0.1);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      user-select: none;
      transition: transform 110ms ease-out, border-color 110ms ease-out, box-shadow 110ms ease-out;
      animation: pisarioFadeIn 120ms ease-out;
    }

    .pisario-sel-trigger svg { width: 24px; height: 24px; display: block; pointer-events: none; }

    .pisario-sel-trigger:hover {
      transform: scale(1.06);
      border-color: var(--accent);
      box-shadow: 0 8px 22px rgba(37, 99, 235, 0.26), 0 2px 6px rgba(15, 23, 42, 0.14);
    }

    .pisario-sel-trigger:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
      border-color: var(--accent);
    }

    .pisario-sel-menu {
      position: fixed;
      pointer-events: auto;
      width: min(360px, calc(100vw - 24px));
      border-radius: 9px;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      user-select: none;
      animation: pisarioFadeIn 120ms ease-out;
    }

    .pisario-sel-menu[data-dragging="true"] {
      animation: none;
      transition: none;
      user-select: none;
    }

    .pisario-sel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
      padding: 3px 6px 3px 7px;
      min-height: 26px;
      background: var(--bg-subtle);
      border-bottom: 1px solid var(--border);
      cursor: grab;
      touch-action: none;
    }

    .pisario-sel-header[data-dragging="true"] { cursor: grabbing; }
    .pisario-sel-header .pisario-drag-handle { font-size: 12px; }
    .pisario-sel-header .pisario-icon-btn { width: 20px; height: 20px; font-size: 14px; }

    .pisario-sel-header-brand { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
    .pisario-sel-header-brand svg { width: 14px; height: 14px; display: block; flex: 0 0 auto; }

    .pisario-sel-header .pisario-icon-btn:hover,
    .pisario-sel-header .pisario-icon-btn:focus-visible { background: var(--bg); }

    .pisario-sel-list {
      position: relative;
      max-height: 210px;
      overflow-y: auto;
      padding: 3px;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    .pisario-sel-item {
      appearance: none;
      width: 100%;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--text);
      padding: 4px 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      text-align: left;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.25;
      cursor: pointer;
    }

    .pisario-sel-item > * { pointer-events: none; }

    .pisario-sel-item:hover,
    .pisario-sel-item:focus-visible,
    .pisario-sel-item.is-active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent-on-soft);
      outline: none;
    }

    .pisario-sel-item-main { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex: 1 1 auto; }
    .pisario-sel-star { color: var(--warning); font-size: 11px; line-height: 1; flex: 0 0 auto; }
    .pisario-sel-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .pisario-sel-item:hover .pisario-sel-star,
    .pisario-sel-item:focus-visible .pisario-sel-star,
    .pisario-sel-item.is-active .pisario-sel-star { color: var(--accent-on-soft); }

    .pisario-sel-kbd {
      flex: 0 0 auto;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      color: var(--text-muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10px;
      font-weight: 600;
      line-height: 1.35;
      white-space: nowrap;
    }

    .pisario-sel-item:hover .pisario-sel-kbd,
    .pisario-sel-item:focus-visible .pisario-sel-kbd,
    .pisario-sel-item.is-active .pisario-sel-kbd {
      background: var(--bg);
      border-color: var(--accent);
      color: var(--accent-on-soft);
    }

    .pisario-sel-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 3px 6px 3px 7px;
      min-height: 26px;
      border-top: 1px solid var(--border);
      background: var(--bg-subtle);
    }

    .pisario-sel-mute-btn,
    .pisario-sel-settings-btn {
      appearance: none;
      border: 1px solid transparent;
      border-radius: 5px;
      background: transparent;
      color: var(--text-muted);
      font-family: inherit;
      font-size: 11px;
      font-weight: 500;
      line-height: 1.2;
      cursor: pointer;
    }

    .pisario-sel-mute-btn { padding: 2px 5px; text-align: left; }

    .pisario-sel-settings-btn {
      width: 20px;
      height: 20px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12.5px;
      flex: 0 0 auto;
    }

    .pisario-sel-mute-btn:hover,
    .pisario-sel-mute-btn:focus-visible,
    .pisario-sel-settings-btn:hover,
    .pisario-sel-settings-btn:focus-visible {
      background: var(--bg);
      border-color: var(--border);
      color: var(--text);
      outline: none;
    }
  `;
})();
