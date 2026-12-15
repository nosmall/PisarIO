/**
 * Content-script IIFE verze bezpečného převodu formátovaného Markdown textu
 * (bezpečná podmnožina Markdownu -> AST -> escapované HTML / čistý text / Shadow DOM fragment).
 * Udržuje 100% funkční paritu s `src/core/rich-format.js`.
 *
 * Bezpečnostní invariant:
 * - Zero runtime dependencies, výhradně bezpečné DOM uzly a 100% HTML escapování.
 * - Povolené URL protokoly jsou výhradně `http:`, `https:` a `mailto:`.
 */
(() => {
  if (globalThis.__PISARIO_RICH_FORMAT_LOADED__) {
    return;
  }
  globalThis.__PISARIO_RICH_FORMAT_LOADED__ = true;

  const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
  const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
  const WORD_CHAR_RE = /[a-zA-Z0-9_\u00C0-\u024F]/;
  const BARE_URL_BOUNDARY_RE = /[\s([<:"'„–-]/;
  const HEADING_RE = /^\s*(#{1,6})\s+(.+?)\s*#*$/;
  const CODE_FENCE_OPEN_RE = /^\s*```([a-zA-Z0-9_+-]*)\s*$/;
  const CODE_FENCE_CLOSE_RE = /^\s*```\s*$/;
  const ORDERED_ITEM_RE = /^\s*(\d+)\.\s+(.*)$/;
  const UNORDERED_ITEM_RE = /^\s*[-*•]\s+(.*)$/;
  const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
  const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t+)(.+)$/;
  const MAX_INLINE_DEPTH = 4;

  const HTML_STYLES = Object.freeze({
    h2: "font-weight:700;margin:14px 0 6px;line-height:1.3;",
    h3: "font-weight:700;margin:12px 0 6px;line-height:1.35;",
    h4: "font-weight:700;margin:10px 0 4px;line-height:1.35;",
    p: "margin:0 0 8px;",
    ol: "margin:0 0 8px;padding-left:22px;",
    ul: "margin:0 0 8px;padding-left:22px;",
    li: "margin:0 0 4px;",
    blockquote: "margin:0 0 8px;padding:4px 12px;border-left:3px solid #cbd5e1;",
    pre: "margin:0 0 8px;padding:8px 10px;background:#f1f5f9;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:0.92em;overflow-x:auto;",
    inlineCode:
      "font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:0.92em;background:#f1f5f9;padding:1px 5px;border-radius:4px;"
  });

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;
    try {
      const parsed = new URL(trimmed);
      if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) return null;
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.hostname) {
        return null;
      }
      if (parsed.protocol === "mailto:" && !trimmed.slice(7).trim()) return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  function pushTextToken(tokens, value) {
    if (!value) return;
    const last = tokens[tokens.length - 1];
    if (last && last.type === "text") {
      last.value += value;
    } else {
      tokens.push({ type: "text", value });
    }
  }

  function matchMarkdownLink(text, startIndex) {
    if (text[startIndex] !== "[") return null;
    const closeBracket = text.indexOf("]", startIndex + 1);
    if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
    const label = text.slice(startIndex + 1, closeBracket);
    if (label.includes("\n") || label.includes("[")) return null;

    let depth = 0;
    let endParen = -1;
    for (let idx = closeBracket + 2; idx < text.length; idx += 1) {
      const ch = text[idx];
      if (ch === "\n") return null;
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        if (depth === 0) {
          endParen = idx;
          break;
        }
        depth -= 1;
      }
    }
    if (endParen === -1) return null;

    return {
      label,
      rawHref: text.slice(closeBracket + 2, endParen).trim(),
      nextIndex: endParen + 1
    };
  }

  function trimBareUrl(candidate) {
    let url = candidate.replace(/[.,;:!?]+$/, "");
    const pairs = [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"]
    ];
    let changed = true;
    while (changed && url.length > 0) {
      changed = false;
      for (const [open, close] of pairs) {
        if (!url.endsWith(close)) continue;
        let opens = 0;
        let closes = 0;
        for (const ch of url) {
          if (ch === open) opens += 1;
          else if (ch === close) closes += 1;
        }
        if (closes > opens) {
          url = url.slice(0, -1).replace(/[.,;:!?]+$/, "");
          changed = true;
        }
      }
    }
    return url;
  }

  function matchBareUrl(text, startIndex) {
    if (startIndex > 0 && !BARE_URL_BOUNDARY_RE.test(text[startIndex - 1])) return null;
    const match = text.slice(startIndex).match(/^https?:\/\/[^\s<>"'`]+/i);
    if (!match) return null;
    const trimmed = trimBareUrl(match[0]);
    const safeHref = sanitizeUrl(trimmed);
    if (!safeHref) return null;
    return { label: trimmed, href: safeHref, nextIndex: startIndex + trimmed.length };
  }

  function findClosingDelimiter(text, startIndex, delimiter) {
    let searchFrom = startIndex;
    while (searchFrom < text.length) {
      const idx = text.indexOf(delimiter, searchFrom);
      if (idx === -1) return -1;
      const inner = text.slice(startIndex, idx);
      if (inner.length > 0 && !/^\s/.test(inner) && !/\s$/.test(inner)) {
        if (delimiter === "*" && text[idx + 1] === "*") {
          searchFrom = idx + 2;
          continue;
        }
        return idx;
      }
      searchFrom = idx + delimiter.length;
    }
    return -1;
  }

  function findClosingUnderscore(text, startIndex) {
    let searchFrom = startIndex;
    while (searchFrom < text.length) {
      const idx = text.indexOf("_", searchFrom);
      if (idx === -1) return -1;
      const after = text[idx + 1] ?? "";
      const inner = text.slice(startIndex, idx);
      if (
        inner.length > 0 &&
        !/^\s/.test(inner) &&
        !/\s$/.test(inner) &&
        (!after || !WORD_CHAR_RE.test(after))
      ) {
        return idx;
      }
      searchFrom = idx + 1;
    }
    return -1;
  }

  function parseInlineTokens(rawText, depth = 0) {
    const text = String(rawText ?? "");
    const tokens = [];
    let i = 0;

    while (i < text.length) {
      const ch = text[i];

      // Escapované Markdown znaky (zachová běžná zpětná lomítka např. ve Windows cestách)
      if (ch === "\\" && i + 1 < text.length && "*_`[]".includes(text[i + 1])) {
        pushTextToken(tokens, text[i + 1]);
        i += 2;
        continue;
      }

      if (ch === "`") {
        const closeIdx = text.indexOf("`", i + 1);
        if (closeIdx > i + 1) {
          tokens.push({ type: "code", value: text.slice(i + 1, closeIdx) });
          i = closeIdx + 1;
          continue;
        }
      }

      if (ch === "[") {
        const linkMatch = matchMarkdownLink(text, i);
        if (linkMatch) {
          const safeHref = sanitizeUrl(linkMatch.rawHref);
          if (safeHref) {
            tokens.push({ type: "link", label: linkMatch.label || safeHref, href: safeHref });
          } else {
            // Nebezpečný protokol (např. javascript:) se degraduje na čistý text bez odkazu
            pushTextToken(tokens, linkMatch.label);
          }
          i = linkMatch.nextIndex;
          continue;
        }
      }

      if ((ch === "h" || ch === "H") && /^https?:\/\//i.test(text.slice(i, i + 8))) {
        const bareMatch = matchBareUrl(text, i);
        if (bareMatch) {
          tokens.push({ type: "link", label: bareMatch.label, href: bareMatch.href });
          i = bareMatch.nextIndex;
          continue;
        }
      }

      if (depth < MAX_INLINE_DEPTH) {
        if (text.startsWith("***", i)) {
          const closeIdx = findClosingDelimiter(text, i + 3, "***");
          if (closeIdx !== -1) {
            tokens.push({
              type: "bold",
              tokens: [
                { type: "italic", tokens: parseInlineTokens(text.slice(i + 3, closeIdx), depth + 1) }
              ]
            });
            i = closeIdx + 3;
            continue;
          }
        }

        if (text.startsWith("**", i)) {
          const closeIdx = findClosingDelimiter(text, i + 2, "**");
          if (closeIdx !== -1) {
            tokens.push({
              type: "bold",
              tokens: parseInlineTokens(text.slice(i + 2, closeIdx), depth + 1)
            });
            i = closeIdx + 2;
            continue;
          }
        }

        if (ch === "*" && text[i + 1] !== "*") {
          const closeIdx = findClosingDelimiter(text, i + 1, "*");
          if (closeIdx !== -1) {
            tokens.push({
              type: "italic",
              tokens: parseInlineTokens(text.slice(i + 1, closeIdx), depth + 1)
            });
            i = closeIdx + 1;
            continue;
          }
        }

        if (ch === "_" && text[i + 1] !== "_" && (i === 0 || !WORD_CHAR_RE.test(text[i - 1]))) {
          const closeIdx = findClosingUnderscore(text, i + 1);
          if (closeIdx !== -1) {
            tokens.push({
              type: "italic",
              tokens: parseInlineTokens(text.slice(i + 1, closeIdx), depth + 1)
            });
            i = closeIdx + 1;
            continue;
          }
        }
      }

      pushTextToken(tokens, ch);
      i += 1;
    }

    return tokens;
  }

  function isBlockStart(line) {
    return (
      CODE_FENCE_OPEN_RE.test(line) ||
      HEADING_RE.test(line) ||
      ORDERED_ITEM_RE.test(line) ||
      UNORDERED_ITEM_RE.test(line) ||
      BLOCKQUOTE_RE.test(line)
    );
  }

  function consumeListItems(lines, startIndex, itemRe, contentGroupIndex) {
    const items = [];
    let i = startIndex;
    while (i < lines.length) {
      const itemMatch = lines[i].match(itemRe);
      if (itemMatch) {
        items.push({ tokens: parseInlineTokens(itemMatch[contentGroupIndex].trim()) });
        i += 1;
        continue;
      }
      const contMatch = lines[i].match(INDENTED_CONTINUATION_RE);
      if (contMatch && items.length > 0 && !isBlockStart(lines[i])) {
        items[items.length - 1].tokens.push({ type: "br" }, ...parseInlineTokens(contMatch[1].trim()));
        i += 1;
        continue;
      }
      break;
    }
    return { items, nextIndex: i };
  }

  /**
   * Parsuje bezpečnou podmnožinu Markdownu do blokového AST.
   */
  function parseFormattedText(rawText) {
    const normalized = String(rawText ?? "").replace(/\r\n?/g, "\n");
    if (!normalized.trim()) return [];

    const lines = normalized.split("\n");
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      const fenceOpen = line.match(CODE_FENCE_OPEN_RE);
      if (fenceOpen) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !CODE_FENCE_CLOSE_RE.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length && CODE_FENCE_CLOSE_RE.test(lines[i])) i += 1;
        blocks.push({
          type: "code-block",
          language: (fenceOpen[1] || "").trim(),
          text: codeLines.join("\n")
        });
        continue;
      }

      const headingMatch = line.match(HEADING_RE);
      if (headingMatch) {
        blocks.push({
          type: "heading",
          level: Math.max(2, Math.min(4, headingMatch[1].length)),
          tokens: parseInlineTokens(headingMatch[2].trim())
        });
        i += 1;
        continue;
      }

      const orderedMatch = line.match(ORDERED_ITEM_RE);
      if (orderedMatch) {
        const start = Math.max(1, Number.parseInt(orderedMatch[1], 10) || 1);
        const consumed = consumeListItems(lines, i, ORDERED_ITEM_RE, 2);
        blocks.push({ type: "ordered-list", start, items: consumed.items });
        i = consumed.nextIndex;
        continue;
      }

      if (UNORDERED_ITEM_RE.test(line)) {
        const consumed = consumeListItems(lines, i, UNORDERED_ITEM_RE, 1);
        blocks.push({ type: "unordered-list", items: consumed.items });
        i = consumed.nextIndex;
        continue;
      }

      if (BLOCKQUOTE_RE.test(line)) {
        const tokens = [];
        while (i < lines.length) {
          const quoteMatch = lines[i].match(BLOCKQUOTE_RE);
          if (!quoteMatch) break;
          if (tokens.length > 0) tokens.push({ type: "br" });
          tokens.push(...parseInlineTokens(quoteMatch[1].trim()));
          i += 1;
        }
        blocks.push({ type: "blockquote", tokens });
        continue;
      }

      const paragraphTokens = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
        if (paragraphTokens.length > 0) paragraphTokens.push({ type: "br" });
        paragraphTokens.push(...parseInlineTokens(lines[i].trimEnd()));
        i += 1;
      }
      blocks.push({ type: "paragraph", tokens: paragraphTokens });
    }

    return blocks;
  }

  /**
   * Vrátí `true`, pokud text obsahuje alespoň jeden formátovací prvek
   * (nadpis, seznam, citaci, code-block, tučné, kurzívu, inline kód nebo odkaz).
   */
  function hasRichFormatting(rawText) {
    const blocks = parseFormattedText(rawText);
    return blocks.some(
      (block) =>
        block.type !== "paragraph" ||
        block.tokens.some((token) => token.type !== "text" && token.type !== "br")
    );
  }

  function renderInlineHtml(tokens) {
    return tokens
      .map((token) => {
        if (token.type === "text") return escapeHtml(token.value);
        if (token.type === "bold") return `<strong>${renderInlineHtml(token.tokens)}</strong>`;
        if (token.type === "italic") return `<em>${renderInlineHtml(token.tokens)}</em>`;
        if (token.type === "code") {
          return `<code style="${HTML_STYLES.inlineCode}">${escapeHtml(token.value)}</code>`;
        }
        if (token.type === "link") {
          const safeHref = sanitizeUrl(token.href);
          if (!safeHref) return escapeHtml(token.label);
          return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token.label)}</a>`;
        }
        return token.type === "br" ? "<br>" : "";
      })
      .join("");
  }

  /**
   * Vygeneruje 100% escapovaný, XSS-bezpečný HTML řetězec vhodný pro vložení do
   * Gmailu, Outlooku nebo `contenteditable` editorů.
   */
  function renderRichHtml(rawText) {
    return parseFormattedText(rawText)
      .map((block) => {
        if (block.type === "heading") {
          const tag = `h${block.level}`;
          return `<${tag} style="${HTML_STYLES[tag] || HTML_STYLES.h3}">${renderInlineHtml(block.tokens)}</${tag}>`;
        }
        if (block.type === "paragraph") {
          return `<p style="${HTML_STYLES.p}">${renderInlineHtml(block.tokens)}</p>`;
        }
        if (block.type === "ordered-list") {
          const startAttr = block.start > 1 ? ` start="${block.start}"` : "";
          const items = block.items
            .map((item) => `<li style="${HTML_STYLES.li}">${renderInlineHtml(item.tokens)}</li>`)
            .join("");
          return `<ol${startAttr} style="${HTML_STYLES.ol}">${items}</ol>`;
        }
        if (block.type === "unordered-list") {
          const items = block.items
            .map((item) => `<li style="${HTML_STYLES.li}">${renderInlineHtml(item.tokens)}</li>`)
            .join("");
          return `<ul style="${HTML_STYLES.ul}">${items}</ul>`;
        }
        if (block.type === "blockquote") {
          return `<blockquote style="${HTML_STYLES.blockquote}">${renderInlineHtml(block.tokens)}</blockquote>`;
        }
        if (block.type === "code-block") {
          return `<pre style="${HTML_STYLES.pre}"><code>${escapeHtml(block.text)}</code></pre>`;
        }
        return "";
      })
      .join("");
  }

  function renderInlinePlainText(tokens) {
    return tokens
      .map((token) => {
        if (token.type === "text" || token.type === "code") return token.value;
        if (token.type === "bold" || token.type === "italic") return renderInlinePlainText(token.tokens);
        if (token.type === "link") {
          const label = String(token.label ?? "").trim();
          const href = String(token.href ?? "").trim();
          if (!label) return href;
          if (!href || label === href || label.includes(href)) return label;
          return `${label} (${href})`;
        }
        return token.type === "br" ? "\n" : "";
      })
      .join("");
  }

  /**
   * Převede AST do čistého čitelného prostého textu bez Markdown značek (`**`, `###`, `` ` ``).
   */
  function renderPlainTextFromMarkdown(rawText) {
    return parseFormattedText(rawText)
      .map((block) => {
        if (block.type === "heading" || block.type === "paragraph") {
          return renderInlinePlainText(block.tokens);
        }
        if (block.type === "ordered-list") {
          return block.items
            .map((item, idx) => `${block.start + idx}. ${renderInlinePlainText(item.tokens)}`)
            .join("\n");
        }
        if (block.type === "unordered-list") {
          return block.items.map((item) => `• ${renderInlinePlainText(item.tokens)}`).join("\n");
        }
        if (block.type === "blockquote") {
          return renderInlinePlainText(block.tokens)
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n");
        }
        return block.type === "code-block" ? block.text : "";
      })
      .join("\n\n");
  }

  function appendInlineDomNodes(parent, tokens, doc) {
    for (const token of tokens) {
      if (token.type === "text") {
        parent.appendChild(doc.createTextNode(token.value));
      } else if (token.type === "bold" || token.type === "italic") {
        const el = doc.createElement(token.type === "bold" ? "strong" : "em");
        appendInlineDomNodes(el, token.tokens, doc);
        parent.appendChild(el);
      } else if (token.type === "code") {
        const code = doc.createElement("code");
        code.appendChild(doc.createTextNode(token.value));
        parent.appendChild(code);
      } else if (token.type === "link") {
        const safeHref = sanitizeUrl(token.href);
        if (!safeHref) {
          parent.appendChild(doc.createTextNode(token.label));
        } else {
          const anchor = doc.createElement("a");
          anchor.href = safeHref;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          anchor.appendChild(doc.createTextNode(token.label));
          parent.appendChild(anchor);
        }
      } else if (token.type === "br") {
        parent.appendChild(doc.createElement("br"));
      }
    }
  }

  /**
   * Sestaví DocumentFragment výhradně pomocí DOM API (`createElement`, `createTextNode`)
   * pro bezpečné vykreslení v Shadow DOM Čtecí bublině.
   */
  function buildRichDomFragment(rawText, doc = globalThis.document) {
    const fragment = doc.createDocumentFragment();
    for (const block of parseFormattedText(rawText)) {
      if (block.type === "heading" || block.type === "paragraph" || block.type === "blockquote") {
        const tag =
          block.type === "heading"
            ? `h${block.level}`
            : block.type === "paragraph"
              ? "p"
              : "blockquote";
        const el = doc.createElement(tag);
        appendInlineDomNodes(el, block.tokens, doc);
        fragment.appendChild(el);
      } else if (block.type === "ordered-list" || block.type === "unordered-list") {
        const list = doc.createElement(block.type === "ordered-list" ? "ol" : "ul");
        if (block.type === "ordered-list" && block.start > 1) list.start = block.start;
        for (const item of block.items) {
          const li = doc.createElement("li");
          appendInlineDomNodes(li, item.tokens, doc);
          list.appendChild(li);
        }
        fragment.appendChild(list);
      } else if (block.type === "code-block") {
        const pre = doc.createElement("pre");
        const code = doc.createElement("code");
        code.appendChild(doc.createTextNode(block.text));
        pre.appendChild(code);
        fragment.appendChild(pre);
      }
    }
    return fragment;
  }

  globalThis.PisarRichFormat = Object.freeze({
    parseFormattedText,
    hasRichFormatting,
    renderRichHtml,
    renderPlainTextFromMarkdown,
    buildRichDomFragment
  });
})();
