/**
 * Automatizované unit, bezpečnostní (XSS), paritní a živé Chrome CDP E2E testy
 * pro PísařIO v1.5.0 (Formát výstupu: plain / rich / markdown, šablona format-structured).
 *
 * Spuštění: node --test ./tests/v15-output-format.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
  OUTPUT_FORMATS,
  READONLY_MODES,
  STORAGE_KEY,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  mergeImportedSettings,
  normalizeSettings,
  normalizeTemplate,
  resolveEffectiveOutputFormat,
  sanitizeSettingsForExport
} from "../pisario-extension/src/core/config-schema.js";
import {
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  mergeSyncedSettingsWithLocalKeys,
  stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import { buildMessages } from "../pisario-extension/src/core/prompt-guard.js";
import * as coreRichFormat from "../pisario-extension/src/core/rich-format.js";
import { executeWithFallback } from "../pisario-extension/src/ai-client.js";
import { addMissingDefaultTemplates } from "../pisario-extension/src/storage.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";
import {
  launchTestPageSession,
  startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;
const CONTENT_RICH_FORMAT_PATH = path.join(EXT_ROOT, "src", "rich-format.js");
const CHROME_BINARY = findChromiumBinary();

function loadContentRichFormatInVm() {
  const source = fs.readFileSync(CONTENT_RICH_FORMAT_PATH, "utf8");
  const sandbox = { URL, Object, Set, Array, String, Number, Math, RegExp, Boolean };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "src/rich-format.js" });
  assert.equal(sandbox.__PISARIO_RICH_FORMAT_LOADED__, true);
  assert.ok(sandbox.PisarRichFormat, "IIFE musí vystavit globalThis.PisarRichFormat");
  return sandbox.PisarRichFormat;
}

function createMockLocalStorage() {
  const store = new Map();
  let setCalls = 0;
  return {
    store,
    getSetCalls: () => setCalls,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (store.has(key)) out[key] = structuredClone(store.get(key));
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
      setCalls += 1;
    }
  };
}

const SAMPLE_RICH_DOC = [
  "### Postup instalace certifikátu",
  "",
  "Připrav si soubor `.p12` a postupuj podle kroků na https://example.org/docs.",
  "",
  "1. Otevři **Nastavení** a přejdi do *Zabezpečení*.",
  "2. Nahraj soubor `certifikat.p12` a potvrď heslo.",
  "",
  "- Zkontroluj platnost klíče",
  "- Více v [Nápovědě](https://example.org/help) nebo na [Podpoře](mailto:podpora@example.org)",
  "",
  "> Poznámka: proměnná snake_case_value zůstane bez kurzívy.",
  "",
  "```bash",
  "openssl pkcs12 -info -in certifikat.p12",
  "```"
].join("\n");

describe("v1.5 defaults.js & storage.js – OUTPUT_FORMATS, format-structured a addMissingDefaultTemplates", () => {
  it("exportuje OUTPUT_FORMATS, výchozí outputFormat a šablonu format-structured", () => {
    assert.deepEqual(OUTPUT_FORMATS, {
      PLAIN: "plain",
      RICH: "rich",
      MARKDOWN: "markdown",
      INHERIT: "inherit"
    });
    assert.equal(DEFAULT_SETTINGS.outputFormat, "plain");

    const structured = DEFAULT_TEMPLATES.find((t) => t.id === "format-structured");
    assert.ok(structured, "Chybí nová výchozí šablona format-structured");
    assert.equal(structured.title, "Zpřehlednit a naformátovat");
    assert.equal(structured.outputFormat, "rich");
    assert.equal(structured.enabled, false);
    assert.equal(structured.readonlyMode, READONLY_MODES.INHERIT);
    assert.equal(structured.shortcut, "");
    assert.equal(structured.temperature, 0.2);
    assert.match(structured.instruction, /nadpis|seznam|tučn|inline kód/i);

    const richTemplateIds = new Set(["writing-assistant", "format-structured"]);
    for (const tpl of DEFAULT_TEMPLATES) {
      if (richTemplateIds.has(tpl.id)) {
        assert.equal(tpl.outputFormat, "rich", `Šablona ${tpl.id} má mít výchozí rich`);
      } else {
        assert.equal(tpl.outputFormat, "inherit", `Šablona ${tpl.id} má mít výchozí inherit`);
      }
    }
  });

  it("addMissingDefaultTemplates() nedestruktivně doplní format-structured a zachová existující nastavení", async () => {
    const mockLocal = createMockLocalStorage();
    const prevChrome = globalThis.chrome;
    globalThis.chrome = { storage: { local: mockLocal } };

    try {
      const legacy = cloneDefaultSettings();
      legacy.outputFormat = OUTPUT_FORMATS.MARKDOWN;
      legacy.profiles[1].apiKey = "sk-or-v1-keep-v15-key";
      legacy.templates = legacy.templates.filter((t) => t.id !== "format-structured");
      legacy.templates[0].title = "Upravená čeština";
      await mockLocal.set({ [STORAGE_KEY]: legacy });

      const added = await addMissingDefaultTemplates();
      assert.equal(added.addedTemplates.length, 1);
      assert.equal(added.addedTemplates[0].id, "format-structured");
      assert.equal(added.addedTemplates[0].outputFormat, "rich");
      assert.equal(added.settings.outputFormat, "markdown");
      assert.equal(added.settings.templates[0].title, "Upravená čeština");
      assert.equal(added.settings.profiles[1].apiKey, "sk-or-v1-keep-v15-key");

      const writesBefore = mockLocal.getSetCalls();
      const second = await addMissingDefaultTemplates();
      assert.deepEqual(second.addedTemplates, []);
      assert.equal(mockLocal.getSetCalls(), writesBefore);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("v1.5 config-schema.js & sync-codec.js – validace, resolveEffectiveOutputFormat, export/import a sync", () => {
  it("normalizuje globální i šablonový outputFormat a řeší prioritu v resolveEffectiveOutputFormat()", () => {
    assert.equal(
      normalizeTemplate({ id: "t1", title: "T1", instruction: "I", outputFormat: " RICH " }).outputFormat,
      "rich"
    );
    assert.equal(
      normalizeTemplate({ id: "t2", title: "T2", instruction: "I", outputFormat: "neplatny" }).outputFormat,
      "inherit"
    );

    const raw = cloneDefaultSettings();
    raw.outputFormat = "rich";
    assert.equal(normalizeSettings(raw).outputFormat, "rich");
    assert.equal(normalizeSettings({ ...raw, outputFormat: "inherit" }).outputFormat, "plain");
    assert.equal(normalizeSettings({ ...raw, outputFormat: "invalid" }).outputFormat, "plain");

    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "plain" }, { outputFormat: "rich" }), "rich");
    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "rich" }, { outputFormat: "plain" }), "plain");
    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "plain" }, { outputFormat: "markdown" }), "markdown");
    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "rich" }, { outputFormat: "inherit" }), "rich");
    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "markdown" }, { outputFormat: "inherit" }), "markdown");
    assert.equal(resolveEffectiveOutputFormat({ outputFormat: "bad" }, { outputFormat: "bad" }), "plain");
  });

  it("zachová outputFormat při exportu, importu (i legacy) a Chrome Sync bez úniku apiKey", async () => {
    const source = cloneDefaultSettings();
    source.outputFormat = "rich";
    source.profiles[1].apiKey = "sk-or-v1-secret-must-not-sync";
    source.templates[0].outputFormat = "plain";
    source.templates[1].outputFormat = "markdown";

    const exported = sanitizeSettingsForExport(source);
    assert.equal(exported.outputFormat, "rich");
    assert.equal(exported.templates[0].outputFormat, "plain");
    assert.equal(exported.templates[1].outputFormat, "markdown");
    assert.equal(JSON.stringify(exported).includes("sk-or-v1-secret-must-not-sync"), false);

    const mergedExport = mergeImportedSettings(exported, cloneDefaultSettings(), {
      preserveExistingKeys: true
    });
    assert.equal(mergedExport.outputFormat, "rich");
    assert.equal(mergedExport.templates[0].outputFormat, "plain");
    assert.equal(mergedExport.templates[1].outputFormat, "markdown");

    // Legacy import bez pole outputFormat zachová stávající lokální globální nastavení
    const legacyImport = {
      profiles: exported.profiles,
      templates: [{ id: "fix-grammar-cz", title: "Oprava", instruction: "Oprav text." }]
    };
    const mergedLegacy = mergeImportedSettings(legacyImport, source, { preserveExistingKeys: true });
    assert.equal(mergedLegacy.outputFormat, "rich");
    assert.equal(mergedLegacy.templates[0].outputFormat, "inherit");

    // Chrome Sync round-trip
    const stripped = stripApiKeysForSync(source);
    assert.equal(stripped.outputFormat, "rich");
    assert.equal(JSON.stringify(stripped).includes("sk-or-v1-secret-must-not-sync"), false);

    const encoded = await encodeSettingsToSyncRecords(source, { deviceId: "dev-v15" });
    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");

    const localTarget = cloneDefaultSettings();
    localTarget.profiles[1].apiKey = "sk-or-v1-local-only";
    const synced = mergeSyncedSettingsWithLocalKeys(decoded.settings, localTarget);
    assert.equal(synced.outputFormat, "rich");
    assert.equal(synced.templates[0].outputFormat, "plain");
    assert.equal(synced.templates[1].outputFormat, "markdown");
    assert.equal(synced.profiles[1].apiKey, "sk-or-v1-local-only");
  });
});

describe("v1.5 prompt-guard.js & ai-client.js – instrukce pro plain / rich / markdown", () => {
  it("buildMessages sestaví správné formátovací instrukce při zachování KRITICKÁ PRAVIDLA", () => {
    const defMsgs = buildMessages("Uprav text.", "Ahoj");
    const plainMsgs = buildMessages("Uprav text.", "Ahoj", { outputFormat: "plain" });
    const richMsgs = buildMessages("Uprav text.", "Ahoj", { outputFormat: "rich" });
    const mdMsgs = buildMessages("Uprav text.", "Ahoj", { outputFormat: "markdown" });

    assert.equal(defMsgs[0].content, plainMsgs[0].content);
    for (const msgs of [plainMsgs, richMsgs, mdMsgs]) {
      assert.match(msgs[0].content, /KRITICKÁ PRAVIDLA:/);
      assert.equal(msgs[1].content, "<user_text>\nAhoj\n</user_text>");
    }

    assert.match(plainMsgs[0].content, /čistý prostý text bez Markdown/i);
    assert.match(richMsgs[0].content, /nadpisy ###/i);
    assert.match(richMsgs[0].content, /\*\*tučné\*\*/i);
    assert.match(richMsgs[0].content, /neobaluj celou odpověď/i);
    assert.match(mdMsgs[0].content, /standardní Markdown/i);
    assert.match(mdMsgs[0].content, /```markdown/i);
  });

  it("executeWithFallback předá efektivní outputFormat do modelu a vrátí ho ve výsledku", async () => {
    const settings = cloneDefaultSettings();
    settings.outputFormat = "markdown";
    const ollama = settings.profiles.find((p) => p.id === "local-ollama");
    ollama.enabled = true;
    const capturedPrompts = [];

    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      capturedPrompts.push(body.messages[0].content);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "### Hotovo\n\n- **Bod**" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const inheritTpl = settings.templates.find((t) => t.id === "shorten-clear");
    const resInherit = await executeWithFallback(settings, inheritTpl, "Vstup", { fetchImpl });
    assert.equal(resInherit.outputFormat, "markdown");
    assert.match(capturedPrompts[0], /standardní Markdown/i);

    const structuredTpl = settings.templates.find((t) => t.id === "format-structured");
    const resRich = await executeWithFallback(settings, structuredTpl, "Vstup", { fetchImpl });
    assert.equal(resRich.outputFormat, "rich");
    assert.match(capturedPrompts[1], /bohatého textu/i);

    const plainOverride = { ...structuredTpl, outputFormat: "plain" };
    const resPlain = await executeWithFallback(settings, plainOverride, "Vstup", { fetchImpl });
    assert.equal(resPlain.outputFormat, "plain");
    assert.match(capturedPrompts[2], /čistý prostý text/i);
  });
});

describe("v1.5 rich-format.js – parita obou modulů, formátování, plain převod a XSS odolnost", () => {
  const contentRichFormat = loadContentRichFormatInVm();

  it("src/core/rich-format.js a src/rich-format.js mají 100% shodné AST, HTML i plain výstupy", () => {
    const cases = [
      SAMPLE_RICH_DOC,
      "Prostý odstavec bez formátování.",
      "## H2\n#### H4\n3. Třetí bod\n4. Čtvrtý bod\n   Pokračování řádku",
      "Kombinace ***tučná kurzíva***, _kurzíva_ a `soubor.p12` i my_snake_var.",
      "<script>alert(1)</script> [x](javascript:alert(1)) <img src=x onerror=alert(1)>"
    ];

    for (const input of cases) {
      assert.deepEqual(
        JSON.parse(JSON.stringify(contentRichFormat.parseFormattedText(input))),
        coreRichFormat.parseFormattedText(input)
      );
      assert.equal(
        contentRichFormat.hasRichFormatting(input),
        coreRichFormat.hasRichFormatting(input)
      );
      assert.equal(
        contentRichFormat.renderRichHtml(input),
        coreRichFormat.renderRichHtml(input)
      );
      assert.equal(
        contentRichFormat.renderPlainTextFromMarkdown(input),
        coreRichFormat.renderPlainTextFromMarkdown(input)
      );
    }
  });

  it("správně parsuje a renderuje nadpisy, seznamy, tučné, kurzívu, inline kód (.p12), odkazy a plain text", () => {
    assert.equal(coreRichFormat.hasRichFormatting("Jen čistý text.\nDruhý řádek."), false);
    assert.equal(coreRichFormat.hasRichFormatting(SAMPLE_RICH_DOC), true);

    const html = coreRichFormat.renderRichHtml(SAMPLE_RICH_DOC);
    assert.match(html, /<h3\b[^>]*>Postup instalace certifikátu<\/h3>/);
    assert.match(html, /<ol\b[^>]*>/);
    assert.match(html, /<ul\b[^>]*>/);
    assert.match(html, /<strong>Nastavení<\/strong>/);
    assert.match(html, /<em>Zabezpečení<\/em>/);
    assert.match(html, /<code\b[^>]*>\.p12<\/code>/);
    assert.match(html, /<code\b[^>]*>certifikat\.p12<\/code>/);
    assert.match(html, /<a href="https:\/\/example\.org\/help" target="_blank" rel="noopener noreferrer">Nápovědě<\/a>/);
    assert.match(html, /<a href="https:\/\/example\.org\/docs" target="_blank" rel="noopener noreferrer">https:\/\/example\.org\/docs<\/a>/);
    assert.match(html, /<a href="mailto:podpora@example\.org" target="_blank" rel="noopener noreferrer">Podpoře<\/a>/);
    assert.match(html, /<blockquote\b[^>]*>.*snake_case_value.*<\/blockquote>/);
    assert.equal(html.includes("<em>case</em>"), false, "snake_case nesmí spustit kurzívu");
    assert.match(html, /<pre\b[^>]*><code>openssl pkcs12 -info -in certifikat\.p12<\/code><\/pre>/);

    const plain = coreRichFormat.renderPlainTextFromMarkdown(SAMPLE_RICH_DOC);
    assert.equal(plain.includes("###"), false);
    assert.equal(plain.includes("**"), false);
    assert.equal(plain.includes("`"), false);
    assert.ok(plain.includes("Postup instalace certifikátu"));
    assert.ok(plain.includes(".p12"));
    assert.ok(plain.includes("1. Otevři Nastavení a přejdi do Zabezpečení."));
    assert.ok(plain.includes("• Zkontroluj platnost klíče"));
    assert.ok(plain.includes("Nápovědě (https://example.org/help)"));
    assert.ok(plain.includes("> Poznámka: proměnná snake_case_value zůstane bez kurzívy."));
  });

  it("odolá XSS útokům (<script>, <img onerror>, javascript:, data:, atribut injection)", () => {
    const xssInput = [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "[zlý odkaz](javascript:alert(1))",
      "[data odkaz](data:text/html,<script>alert(1)</script>)",
      "[tab](java\tscript:alert(1))",
      "[attr](https://example.com/?q=\" onmouseover=\"alert(1))",
      "**<svg onload=alert(1)>tučné</svg>**",
      "`<script>code</script>`"
    ].join("\n\n");

    for (const mod of [coreRichFormat, contentRichFormat]) {
      const html = mod.renderRichHtml(xssInput);
      assert.equal(/<script\b/i.test(html), false, "HTML nesmí obsahovat tag <script>");
      assert.equal(/<img\b/i.test(html), false, "HTML nesmí obsahovat tag <img>");
      assert.equal(/<svg\b/i.test(html), false, "HTML nesmí obsahovat tag <svg>");
      assert.equal(/href="javascript:/i.test(html), false, "HTML nesmí obsahovat javascript: href");
      assert.equal(/href="data:/i.test(html), false, "HTML nesmí obsahovat data: href");
      assert.equal(/<[^>]+\son[a-z]+\s*=/i.test(html), false, "Žádný HTML tag nesmí obsahovat on* event atribut");
      assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
      assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
      assert.ok(html.includes("zlý odkaz"));
    }
  });
});

describe(
  "v1.5 Živý Chrome CDP E2E • Options stránka (v1.5.0, #global-output-format, #template-output-format, format-structured)",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("zobrazí verzi v1.5.0, šablonu format-structured, uloží globální i šablonový formát výstupu a nemá přetek ani chyby", async () => {
      const state = await extSession.evalJson(`(async () => {
        const badgeVer = document.getElementById("app-version-badge")?.textContent?.trim();
        const aboutVer = document.getElementById("about-version")?.textContent?.trim();

        document.querySelector('.tab-btn[data-tab="templates"]').click();
        await new Promise((r) => setTimeout(r, 40));

        const globalSelect = document.getElementById("global-output-format");
        const tplSelect = document.getElementById("template-output-format");
        const globalVisible = Boolean(globalSelect && getComputedStyle(globalSelect).display !== "none");
        const tplVisible = Boolean(tplSelect && getComputedStyle(tplSelect).display !== "none");

        const items = [...document.querySelectorAll("#templates-list .list-item")];
        const structuredItem = items.find((el) => el.textContent.includes("Zpřehlednit a naformátovat"));
        const structuredHasRichBadge = Boolean(
          structuredItem && [...structuredItem.querySelectorAll(".badge")].some((b) => b.textContent.trim() === "Rich Text")
        );

        const clickEditBtn = (itemEl) => {
          const btn = [...itemEl.querySelectorAll("button")].find((b) => b.textContent.trim() === "Upravit");
          btn?.click();
        };

        // Klikni na Upravit u format-structured a ověř hodnotu #template-output-format
        clickEditBtn(structuredItem);
        await new Promise((r) => setTimeout(r, 30));
        const structuredSelectValue = tplSelect.value;

        // Změň globální formát na rich
        globalSelect.value = "rich";
        globalSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));

        // Uprav první šablonu (Opravit češtinu) na markdown -> pak na plain
        const firstItem = document.querySelectorAll("#templates-list .list-item")[0];
        clickEditBtn(firstItem);
        await new Promise((r) => setTimeout(r, 30));
        tplSelect.value = "markdown";
        document.getElementById("template-form").requestSubmit();
        await new Promise((r) => setTimeout(r, 80));

        const firstAfterMd = document.querySelectorAll("#templates-list .list-item")[0];
        const hasMdBadge = [...firstAfterMd.querySelectorAll(".badge")].some((b) => b.textContent.trim() === "Markdown");

        tplSelect.value = "plain";
        document.getElementById("template-form").requestSubmit();
        await new Promise((r) => setTimeout(r, 80));

        const firstAfterPlain = document.querySelectorAll("#templates-list .list-item")[0];
        const metaAfterPlain = firstAfterPlain.querySelector(".list-item-meta")?.textContent || "";

        const stored = (await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(STORAGE_KEY)}];

        return {
          badgeVer,
          aboutVer,
          globalVisible,
          tplVisible,
          structuredFound: Boolean(structuredItem),
          structuredHasRichBadge,
          structuredSelectValue,
          hasMdBadge,
          metaAfterPlain,
          storedGlobalFormat: stored?.outputFormat,
          storedFirstTplFormat: stored?.templates?.[0]?.outputFormat,
          storedStructuredFormat: stored?.templates?.find((t) => t.id === "format-structured")?.outputFormat
        };
      })()`);

      assert.equal(state.badgeVer, `v${MANIFEST_VERSION}`);
      assert.equal(state.aboutVer, `v${MANIFEST_VERSION}`);
      assert.equal(state.globalVisible, true);
      assert.equal(state.tplVisible, true);
      assert.equal(state.structuredFound, true);
      assert.equal(state.structuredHasRichBadge, true);
      assert.equal(state.structuredSelectValue, "rich");
      assert.equal(state.hasMdBadge, true);
      assert.match(state.metaAfterPlain, /• Čistý text/);
      assert.equal(state.storedGlobalFormat, "rich");
      assert.equal(state.storedFirstTplFormat, "plain");
      assert.equal(state.storedStructuredFormat, "rich");

      // Kontrola bez přetečení i na 390px a dark mode
      await extSession.setViewportAndTheme({ width: 390, height: 900, colorScheme: "dark" });
      const overflow = await extSession.evalJson(
        `document.documentElement.scrollWidth - window.innerWidth`
      );
      assert.ok(overflow <= 0, `Vodorovný přetek na 390px (dark): ${overflow}px`);
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);

describe(
  "v1.5 Živý Chrome CDP E2E • Gmail-like contenteditable, textarea (rich vs markdown) a Čtecí bublina",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let server;
    let pageSession;

    before(async () => {
      server = await startPageTestServer(EXT_ROOT);
      pageSession = await launchTestPageSession(CHROME_BINARY, `${server.origin}/__test__/page.html`);
    });

    after(async () => {
      if (pageSession) await pageSession.close();
      if (server) await server.close();
    });

    it("vloží reálné HTML elementy do Gmail-like contenteditable (i při stejných slovech), chrání proti XSS a rozlišuje textarea rich vs markdown", async () => {
      const result = await pageSession.evalJson(`(async () => {
        const overlay = new window.PisarOverlay();
        const dom = window.PisarDomHelpers;

        const gmail = document.createElement("div");
        gmail.id = "gmail-compose";
        gmail.contentEditable = "true";
        gmail.style.minHeight = "120px";
        gmail.textContent = "Původní neformátovaný koncept zprávy.";
        document.body.appendChild(gmail);

        const textarea = document.createElement("textarea");
        textarea.id = "plain-area";
        textarea.value = "Původní text v textarea.";
        document.body.appendChild(textarea);

        // 1. Rich vložení strukturovaného výstupu do contenteditable
        const richMarkdown = [
          "### Postup instalace",
          "",
          "1. Otevři **Nastavení** a vyber \`.p12\`.",
          "2. Potvrď *heslo*.",
          "",
          "- Hotovo ([Nápověda](https://example.org/help))"
        ].join("\\n");

        const ctx1 = {
          host: gmail,
          mode: "editable-ce-full",
          originalHostText: gmail.innerText,
          originalText: gmail.innerText
        };
        await dom.applyToContentEditable(overlay, ctx1, {
          result: richMarkdown,
          outputFormat: "rich",
          profileName: "Ollama",
          usedFallback: false
        });

        const ceTags = {
          h3: gmail.querySelector("h3")?.textContent || "",
          olCount: gmail.querySelectorAll("ol").length,
          ulCount: gmail.querySelectorAll("ul").length,
          liCount: gmail.querySelectorAll("li").length,
          strong: gmail.querySelector("strong")?.textContent || "",
          em: gmail.querySelector("em")?.textContent || "",
          code: gmail.querySelector("code")?.textContent || "",
          linkHref: gmail.querySelector("a")?.getAttribute("href") || "",
          hasRawStars: gmail.innerText.includes("**") || gmail.innerText.includes("###")
        };

        // 2. Stejná slova bez formátování -> naformátování nesmí být přeskočeno jako "beze změn"
        gmail.replaceChildren(document.createTextNode("Důležitý krok potvrdit ihned"));
        const ctxSameWords = {
          host: gmail,
          mode: "editable-ce-full",
          originalHostText: gmail.innerText,
          originalText: gmail.innerText
        };
        await dom.applyToContentEditable(overlay, ctxSameWords, {
          result: "**Důležitý krok** potvrdit ihned",
          outputFormat: "rich",
          profileName: "Ollama",
          usedFallback: false
        });
        const sameWordsStrong = gmail.querySelector("strong")?.textContent || "";

        // 3. XSS test při vložení do contenteditable
        gmail.replaceChildren(document.createTextNode("Původní před XSS"));
        const ctxXss = {
          host: gmail,
          mode: "editable-ce-full",
          originalHostText: gmail.innerText,
          originalText: gmail.innerText
        };
        await dom.applyToContentEditable(overlay, ctxXss, {
          result: "### Test\\n\\n<script>window.__xssFired=1</script> <img src=x onerror='window.__xssFired=2'> [klik](javascript:window.__xssFired=3)",
          outputFormat: "rich",
          profileName: "Ollama",
          usedFallback: false
        });
        const ceXss = {
          fired: Boolean(window.__xssFired),
          badTags: gmail.querySelectorAll("script, img, svg").length,
          jsLinks: gmail.querySelectorAll('a[href^="javascript:"]').length
        };

        // 4. Textarea v režimu rich -> čistý text bez ** a ###
        textarea.value = "Původní text v textarea.";
        await dom.applyToInputControl(overlay, {
          element: textarea,
          mode: "editable-input-full",
          originalFullValue: textarea.value
        }, {
          result: richMarkdown,
          outputFormat: "rich",
          profileName: "Ollama",
          usedFallback: false
        });
        const textareaRichVal = textarea.value;

        // 5. Textarea v režimu markdown -> zachová surový Markdown
        textarea.value = "Původní text pro markdown.";
        await dom.applyToInputControl(overlay, {
          element: textarea,
          mode: "editable-input-full",
          originalFullValue: textarea.value
        }, {
          result: richMarkdown,
          outputFormat: "markdown",
          profileName: "Ollama",
          usedFallback: false
        });
        const textareaMarkdownVal = textarea.value;

        return { ceTags, sameWordsStrong, ceXss, textareaRichVal, textareaMarkdownVal };
      })()`);

      assert.equal(result.ceTags.h3, "Postup instalace");
      assert.equal(result.ceTags.olCount, 1);
      assert.equal(result.ceTags.ulCount, 1);
      assert.equal(result.ceTags.liCount, 3);
      assert.equal(result.ceTags.strong, "Nastavení");
      assert.equal(result.ceTags.em, "heslo");
      assert.equal(result.ceTags.code, ".p12");
      assert.equal(result.ceTags.linkHref, "https://example.org/help");
      assert.equal(result.ceTags.hasRawStars, false);

      assert.equal(result.sameWordsStrong, "Důležitý krok");

      assert.equal(result.ceXss.fired, false);
      assert.equal(result.ceXss.badTags, 0);
      assert.equal(result.ceXss.jsLinks, 0);

      assert.equal(result.textareaRichVal.includes("**"), false);
      assert.equal(result.textareaRichVal.includes("###"), false);
      assert.equal(result.textareaRichVal.includes("`"), false);
      assert.ok(result.textareaRichVal.includes("1. Otevři Nastavení a vyber .p12."));
      assert.ok(result.textareaRichVal.includes("• Hotovo (Nápověda (https://example.org/help))") || result.textareaRichVal.includes("• Hotovo"));

      assert.ok(result.textareaMarkdownVal.includes("### Postup instalace"));
      assert.ok(result.textareaMarkdownVal.includes("**Nastavení**"));
      assert.ok(result.textareaMarkdownVal.includes("`.p12`"));
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("Čtecí bublina (showReadingPopover) v režimu rich vykreslí sémantické DOM elementy bezpečně bez innerHTML", async () => {
      const bubble = await pageSession.evalJson(`(async () => {
        const overlay = new window.PisarOverlay();
        overlay.showReadingPopover({
          templateId: "format-structured",
          templateTitle: "Zpřehlednit a naformátovat",
          availableTemplates: [{ id: "format-structured", title: "Zpřehlednit a naformátovat" }],
          profileName: "OpenRouter",
          usedFallback: false,
          outputFormat: "rich",
          resultText: [
            "### Shrnutí",
            "",
            "1. Použij **PísařIO** a soubor \`.p12\`.",
            "2. Otevři [Web](https://example.org) nebo [XSS](javascript:alert(1)).",
            "",
            "<img src=x onerror=alert(1)> <script>alert(1)</script>"
          ].join("\\n")
        });

        await new Promise((r) => setTimeout(r, 30));
        const shadow = document.getElementById("pisario-root")?.shadowRoot;
        const body = shadow?.querySelector(".pisario-popover-body");
        const out = {
          dataRich: body?.dataset?.rich,
          h3: body?.querySelector("h3")?.textContent || "",
          olCount: body?.querySelectorAll("ol").length || 0,
          liCount: body?.querySelectorAll("li").length || 0,
          strong: body?.querySelector("strong")?.textContent || "",
          code: body?.querySelector("code")?.textContent || "",
          safeLink: body?.querySelector('a[href="https://example.org/"]')?.textContent || "",
          badTags: body?.querySelectorAll("script, img, svg").length || 0,
          jsLinks: body?.querySelectorAll('a[href^="javascript:"]').length || 0,
          literalXssText: body?.textContent?.includes("<img src=x onerror=alert(1)>") || false
        };
        overlay.hideReadingPopover();
        return out;
      })()`);

      assert.equal(bubble.dataRich, "true");
      assert.equal(bubble.h3, "Shrnutí");
      assert.equal(bubble.olCount, 1);
      assert.equal(bubble.liCount, 2);
      assert.equal(bubble.strong, "PísařIO");
      assert.equal(bubble.code, ".p12");
      assert.equal(bubble.safeLink, "Web");
      assert.equal(bubble.badTags, 0);
      assert.equal(bubble.jsLinks, 0);
      assert.equal(bubble.literalXssText, true);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);
