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

    .pisario-popover-body[data-rich="true"] {
      white-space: normal;
    }

    .pisario-popover-body[data-rich="true"] > :first-child {
      margin-top: 0;
    }

    .pisario-popover-body[data-rich="true"] > :last-child {
      margin-bottom: 0;
    }

    .pisario-popover-body[data-rich="true"] h2,
    .pisario-popover-body[data-rich="true"] h3,
    .pisario-popover-body[data-rich="true"] h4 {
      margin: 12px 0 6px;
      font-weight: 700;
      line-height: 1.3;
      color: var(--text);
    }

    .pisario-popover-body[data-rich="true"] h2 { font-size: 16px; }
    .pisario-popover-body[data-rich="true"] h3 { font-size: 14.5px; }
    .pisario-popover-body[data-rich="true"] h4 { font-size: 13.5px; }

    .pisario-popover-body[data-rich="true"] p {
      margin: 0 0 8px;
    }

    .pisario-popover-body[data-rich="true"] ul,
    .pisario-popover-body[data-rich="true"] ol {
      margin: 0 0 8px;
      padding-left: 20px;
    }

    .pisario-popover-body[data-rich="true"] li {
      margin: 3px 0;
    }

    .pisario-popover-body[data-rich="true"] strong {
      font-weight: 700;
      color: var(--text);
    }

    .pisario-popover-body[data-rich="true"] em {
      font-style: italic;
    }

    .pisario-popover-body[data-rich="true"] code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.88em;
      background: var(--bg-subtle);
      color: var(--text);
      border: 1px solid var(--border);
      padding: 1px 5px;
      border-radius: 4px;
    }

    .pisario-popover-body[data-rich="true"] pre {
      margin: 0 0 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.45;
    }

    .pisario-popover-body[data-rich="true"] pre code {
      background: transparent;
      border: none;
      padding: 0;
      font-size: inherit;
    }

    .pisario-popover-body[data-rich="true"] blockquote {
      margin: 0 0 8px;
      padding: 5px 10px;
      border-left: 3px solid var(--accent);
      background: var(--bg-subtle);
      color: var(--text-muted);
      border-radius: 0 6px 6px 0;
    }

    .pisario-popover-body[data-rich="true"] a {
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 2px;
    }

    .pisario-popover-body[data-rich="true"] a:hover {
      color: var(--accent-hover);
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
