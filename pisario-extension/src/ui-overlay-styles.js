/**
 * Zapouzdřené CSS styly pro Shadow DOM komponenty PísařIO.
 * Načítá se před ui-overlay.js v izolovaném světě content skriptů.
 */
(() => {
  if (globalThis.__PISARIO_OVERLAY_STYLES_LOADED__) {
    return;
  }
  globalThis.__PISARIO_OVERLAY_STYLES_LOADED__ = true;

  globalThis.PISARIO_OVERLAY_STYLES = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      width: 0;
      height: 0;
      z-index: 2147483647;
      pointer-events: none;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --bg: #ffffff;
      --bg-subtle: #f1f5f9;
      --text: #0f172a;
      --text-muted: #475569;
      --border: #cbd5e1;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --accent-solid: #2563eb;
      --accent-solid-hover: #1d4ed8;
      --accent-soft: #dbeafe;
      --accent-on-soft: #1d4ed8;
      --success: #15803d;
      --warning: #b45309;
      --error: #b91c1c;
      --shadow: 0 12px 32px rgba(15, 23, 42, 0.2), 0 2px 6px rgba(15, 23, 42, 0.08);
    }

    @media (prefers-color-scheme: dark) {
      :host {
        --bg: #0f172a;
        --bg-subtle: #1e293b;
        --text: #f8fafc;
        --text-muted: #94a3b8;
        --border: #334155;
        --accent: #3b82f6;
        --accent-hover: #60a5fa;
        --accent-solid: #2563eb;
        --accent-solid-hover: #1d4ed8;
        --accent-soft: #1e3a8a;
        --accent-on-soft: #93c5fd;
        --success: #4ade80;
        --warning: #fbbf24;
        --error: #f87171;
        --shadow: 0 14px 36px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.35);
      }
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .pisario-pill {
      position: fixed;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px 7px 12px;
      border-radius: 999px;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      box-shadow: var(--shadow);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.2;
      max-width: min(340px, calc(100vw - 24px));
      animation: pisarioFadeIn 140ms ease-out;
    }

    .pisario-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--accent);
      flex: 0 0 auto;
      animation: pisarioPulse 1.1s ease-in-out infinite;
    }

    .pisario-pill-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .pisario-icon-btn {
      appearance: none;
      border: none;
      background: transparent;
      color: var(--text-muted);
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      flex: 0 0 auto;
      padding: 0;
    }

    .pisario-icon-btn:hover,
    .pisario-icon-btn:focus-visible {
      background: var(--bg-subtle);
      color: var(--text);
      outline: none;
    }

    .pisario-pin-btn {
      font-size: 13px;
    }

    .pisario-pin-btn[aria-pressed="true"] {
      background: var(--accent-soft);
      color: var(--accent-on-soft);
    }

    .pisario-toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 11px 14px;
      border-radius: 10px;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-left: 4px solid var(--accent);
      box-shadow: var(--shadow);
      font-size: 13px;
      line-height: 1.4;
      max-width: min(420px, calc(100vw - 32px));
      cursor: pointer;
      animation: pisarioFadeIn 150ms ease-out;
    }

    .pisario-toast[data-variant="success"] { border-left-color: var(--success); }
    .pisario-toast[data-variant="warning"] { border-left-color: var(--warning); }
    .pisario-toast[data-variant="error"] { border-left-color: var(--error); }

    .pisario-popover {
      position: fixed;
      pointer-events: auto;
      width: min(480px, calc(100vw - 24px));
      max-height: min(460px, calc(100vh - 24px));
      display: flex;
      flex-direction: column;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: var(--shadow);
      overflow: hidden;
      animation: pisarioFadeIn 150ms ease-out;
    }

    .pisario-popover[data-dragging="true"] {
      animation: none;
      transition: none;
      user-select: none;
    }

    .pisario-popover-header {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 8px;
      min-height: 34px;
      max-height: 40px;
      background: var(--bg-subtle);
      border-bottom: 1px solid var(--border);
      cursor: grab;
      user-select: none;
      touch-action: none;
    }

    .pisario-popover-header[data-dragging="true"] {
      cursor: grabbing;
    }

    .pisario-popover-header .pisario-icon-btn:hover,
    .pisario-popover-header .pisario-icon-btn:focus-visible {
      background: var(--bg);
    }

    .pisario-popover-header .pisario-pin-btn[aria-pressed="true"] {
      background: var(--accent-soft);
      color: var(--accent-on-soft);
    }

    .pisario-drag-handle {
      color: var(--text-muted);
      font-size: 13px;
      line-height: 1;
      letter-spacing: -1px;
      padding: 0 2px;
      flex: 0 0 auto;
      opacity: 0.75;
    }

    .pisario-brand {
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.01em;
      color: var(--accent-on-soft);
      flex: 0 0 auto;
      white-space: nowrap;
    }

    .pisario-select {
      flex: 1 1 auto;
      min-width: 0;
      height: 26px;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.2;
      font-family: inherit;
      cursor: pointer;
    }

    .pisario-select:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }

    .pisario-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--bg);
      border: 1px solid var(--border);
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 600;
      line-height: 1.25;
      white-space: nowrap;
      max-width: 170px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .pisario-badge-fallback {
      background: var(--accent-soft);
      border-color: transparent;
      color: var(--accent-on-soft);
    }

    .pisario-popover-body {
      padding: 12px 14px;
      overflow-y: auto;
      font-size: 14px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
      flex: 1 1 auto;
    }

    .pisario-popover-body[data-loading="true"] {
      color: var(--text-muted);
      font-style: italic;
    }

    .pisario-popover-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 7px 10px;
      background: var(--bg-subtle);
      border-top: 1px solid var(--border);
    }

    .pisario-footer-meta {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      min-width: 0;
    }

    .pisario-footer-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
      margin-left: auto;
    }

    .pisario-btn-secondary {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      padding: 5px 10px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      font-family: inherit;
      line-height: 1.2;
      cursor: pointer;
      white-space: nowrap;
    }

    .pisario-btn-secondary:hover,
    .pisario-btn-secondary:focus-visible {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent-on-soft);
      outline: none;
    }

    .pisario-btn-secondary:disabled {
      opacity: 0.55;
      cursor: default;
    }

    .pisario-btn-primary {
      appearance: none;
      border: none;
      background: var(--accent-solid);
      color: #ffffff;
      padding: 6px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      font-family: inherit;
      line-height: 1.2;
      cursor: pointer;
      white-space: nowrap;
    }

    .pisario-btn-primary:hover,
    .pisario-btn-primary:focus-visible {
      background: var(--accent-solid-hover);
      outline: none;
    }

    .pisario-btn-primary:disabled {
      opacity: 0.55;
      cursor: default;
    }

    .pisario-inline-toolbar {
      position: fixed;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      padding: 5px 7px;
      border-radius: 999px;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      box-shadow: var(--shadow);
      font-size: 12px;
      line-height: 1.2;
      max-width: min(500px, calc(100vw - 24px));
      animation: pisarioFadeIn 130ms ease-out;
    }

    .pisario-toolbar-btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      color: var(--text);
      padding: 4px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      font-family: inherit;
      line-height: 1.2;
      cursor: pointer;
      white-space: nowrap;
    }

    .pisario-toolbar-btn:hover,
    .pisario-toolbar-btn:focus-visible {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent-on-soft);
      outline: none;
    }

    .pisario-toolbar-btn-accent {
      background: var(--accent-solid);
      border-color: var(--accent-solid);
      color: #ffffff;
    }

    .pisario-toolbar-btn-accent:hover,
    .pisario-toolbar-btn-accent:focus-visible {
      background: var(--accent-solid-hover);
      border-color: var(--accent-solid-hover);
      color: #ffffff;
      outline: none;
    }

    @keyframes pisarioPulse {
      0%, 100% { transform: scale(0.85); opacity: 0.55; }
      50% { transform: scale(1.15); opacity: 1; }
    }

    @keyframes pisarioFadeIn {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }
  `;
})();
