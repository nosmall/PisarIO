/**
 * Automatizované unit, integrační, VM a živé Chrome CDP E2E testy
 * pro PísařIO v1.8.x (ne-AI překladové šablony: Chrome lokální Translator API + Google Translate Web).
 *
 * Spuštění: node --test ./tests/v18-translator.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_TEMPLATES, LIMITS, OUTPUT_FORMATS, READONLY_MODES, STORAGE_KEY,
  TEMPLATE_KINDS, TRANSLATE_ENGINES, TRANSLATE_SMART_CS_EN, TRANSLATE_SOURCE_AUTO,
  USAGE_STATS_STORAGE_KEY, cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  normalizeSettings, normalizeTemplate, resolveEffectiveOutputFormat
} from "../pisario-extension/src/core/config-schema.js";
import {
  decodeSyncRecordsToSettings, encodeSettingsToSyncRecords
} from "../pisario-extension/src/core/sync-codec.js";
import {
  buildGoogleTranslateApiUrl, buildGoogleTranslateWebUrl, estimateHeuristicLanguage,
  formatTranslateDirectionLabel, getTranslateEngineLabel, isTranslateTemplate,
  joinTranslatedChunks, normalizeLanguageCode, parseGoogleTranslatePayload,
  resolveSmartTargetLanguage, splitTextIntoTranslateChunks
} from "../pisario-extension/src/core/translator.js";
import {
  appendUsageEvent, createEmptyUsageStats, getProviderKindLabel, queryUsageStats
} from "../pisario-extension/src/core/usage-stats.js";
import { addMissingDefaultTemplates } from "../pisario-extension/src/storage.js";
import {
  executeTemplateAction, executeTranslateTemplate, translateWithGoogleWeb
} from "../pisario-extension/src/translator-client.js";
import { findChromiumBinary, launchUnpackedExtensionOptionsSession } from "./helpers/cdp-options-harness.mjs";
import { CONTRAST_HELPER_FN, launchTestPageSession, startPageTestServer } from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")).version;
const CHROME_LOCAL_SCRIPT_PATH = path.join(EXT_ROOT, "src", "chrome-local-translator.js");
const CHROME_BINARY = findChromiumBinary();

function makeGoogleResponse(translatedText, detectedLang = "en", status = 200) {
  return new Response(JSON.stringify([[[translatedText, "src", null, null, 1]], null, detectedLang]), {
    status, headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}
function makeSseResponse(text) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`)); c.close(); }
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

function createChromeLocalVmSandbox(globals = {}) {
  const code = fs.readFileSync(CHROME_LOCAL_SCRIPT_PATH, "utf8");
  const sandbox = {
    console, setTimeout, clearTimeout, Date, Promise, Error, Object, Array,
    Set, Map, Number, String, Boolean, Math, RegExp, ...globals
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "chrome-local-translator.js" });
  return sandbox;
}

describe("core/translator.js – Pure Core logika ne-AI překladů", () => {
  it("normalizuje BCP-47 kódy, rozpoznává překladové šablony a heuristiku CZ/SK", () => {
    assert.equal(normalizeLanguageCode("cs-CZ"), "cs");
    assert.equal(normalizeLanguageCode("en_US"), "en");
    assert.equal(normalizeLanguageCode("zh-Hans-CN"), "zh");
    assert.equal(normalizeLanguageCode(" AUTO "), "auto");
    for (const bad of ["", null, "123", "cs-!bad", "toolong"]) assert.equal(normalizeLanguageCode(bad), "");

    assert.equal(isTranslateTemplate({ kind: TEMPLATE_KINDS.TRANSLATE }), true);
    assert.equal(isTranslateTemplate({ kind: TEMPLATE_KINDS.AI }), false);
    assert.equal(isTranslateTemplate({}), false);
    assert.equal(isTranslateTemplate(null), false);

    assert.equal(estimateHeuristicLanguage("Příliš žluťoučký kůň úpěl"), "cs");
    assert.equal(estimateHeuristicLanguage("dekuji prosim ktery clovek jeste"), "cs");
    assert.equal(estimateHeuristicLanguage("Ďakujem veľmi pekne, môžem ešte niečo?"), "sk");
    assert.equal(estimateHeuristicLanguage("Good morning, how are you today?"), "");
    assert.equal(estimateHeuristicLanguage("Straße über Österreich für dich"), "");
    assert.equal(estimateHeuristicLanguage("Привет мир! Доброе утро."), "");
    assert.equal(estimateHeuristicLanguage("こんにちは世界"), "");

    assert.equal(resolveSmartTargetLanguage("cs", TRANSLATE_SMART_CS_EN), "en");
    assert.equal(resolveSmartTargetLanguage("sk", TRANSLATE_SMART_CS_EN), "en");
    assert.equal(resolveSmartTargetLanguage("en", TRANSLATE_SMART_CS_EN), "cs");
    assert.equal(resolveSmartTargetLanguage("", TRANSLATE_SMART_CS_EN), "cs");
    assert.equal(resolveSmartTargetLanguage("en", "de"), "de");
    assert.equal(resolveSmartTargetLanguage("en", "auto"), "cs");
  });

  it("chunkuje text se zachováním \\n\\n, \\n, dlouhých vět, emoji surrogátů a limitu bloků", () => {
    const sample = "  První odstavec.\nDruhý řádek.\n\nTřetí odstavec s 🚀🎉!\n";
    const chunks = splitTextIntoTranslateChunks(sample, 24, 10);
    assert.ok(chunks.length >= 2 && chunks.every((c) => c.text.length <= 24));
    assert.equal(joinTranslatedChunks(chunks, chunks.map((c) => c.text)), sample);

    const longSentence = `${"Slovo ".repeat(350)}konec.`;
    const longChunks = splitTextIntoTranslateChunks(longSentence);
    assert.ok(longChunks.length >= 2 && longChunks.every((c) => c.text.length <= LIMITS.TRANSLATE_MAX_CHUNK_CHARS));
    assert.equal(joinTranslatedChunks(longChunks, longChunks.map((c) => c.text)), longSentence);

    const emojiStream = "🚀".repeat(12);
    const emojiChunks = splitTextIntoTranslateChunks(emojiStream, 5, 10);
    for (const c of emojiChunks) {
      const last = c.text.charCodeAt(c.text.length - 1);
      const first = c.text.charCodeAt(0);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff), "Nesmí rozseknout high surrogate");
      assert.ok(!(first >= 0xdc00 && first <= 0xdfff), "Nesmí začít osamělým low surrogate");
    }
    assert.equal(joinTranslatedChunks(emojiChunks, emojiChunks.map((c) => c.text)), emojiStream);

    assert.throws(() => splitTextIntoTranslateChunks("A".repeat(120), 10, 5), /příliš dlouhý/i);
  });

  it("sestavuje Google Translate API/Web URL, parsuje payload a formátuje štítky", () => {
    const apiUrl = new URL(buildGoogleTranslateApiUrl({ text: "Hello & world?", sourceLang: "en-US", targetLang: "cs" }));
    assert.equal(`${apiUrl.origin}${apiUrl.pathname}`, "https://translate.googleapis.com/translate_a/single");
    assert.equal(apiUrl.searchParams.get("client"), "gtx");
    assert.equal(apiUrl.searchParams.get("sl"), "en");
    assert.equal(apiUrl.searchParams.get("tl"), "cs");
    assert.equal(apiUrl.searchParams.get("dt"), "t");
    assert.equal(apiUrl.searchParams.get("q"), "Hello & world?");

    assert.deepEqual(parseGoogleTranslatePayload([[["Ahoj ", "Hello "], ["světe!", "world!"]], null, "en-GB"]), { text: "Ahoj světe!", detectedSourceLang: "en" });
    assert.deepEqual(parseGoogleTranslatePayload([[["Nazdar"]], null, null, null, null, null, null, null, [["de"]]]), { text: "Nazdar", detectedSourceLang: "de" });
    for (const bad of [null, {}, [], [[]], [[[123]]]]) assert.throws(() => parseGoogleTranslatePayload(bad));

    const huge = `${"A".repeat(LIMITS.TRANSLATE_WEB_URL_MAX_CHARS - 1)}🚀EXTRA`;
    const webUrl = new URL(buildGoogleTranslateWebUrl({ text: huge, sourceLang: "auto", targetLang: "de" }));
    assert.equal(`${webUrl.origin}${webUrl.pathname}`, "https://translate.google.com/");
    assert.equal(webUrl.searchParams.get("sl"), "auto");
    assert.equal(webUrl.searchParams.get("tl"), "de");
    assert.equal(webUrl.searchParams.get("op"), "translate");
    const qText = webUrl.searchParams.get("text");
    assert.ok(qText.length <= LIMITS.TRANSLATE_WEB_URL_MAX_CHARS && !qText.includes("🚀"));

    assert.equal(formatTranslateDirectionLabel({ translateTargetLang: TRANSLATE_SMART_CS_EN }), "CZ ↔ EN (auto)");
    assert.equal(formatTranslateDirectionLabel({ translateSourceLang: "auto", translateTargetLang: "de" }), "Auto → Němčina");
    assert.equal(formatTranslateDirectionLabel({ translateSourceLang: "en", translateTargetLang: "cs" }), "Angličtina → Čeština");
    assert.match(getTranslateEngineLabel(TRANSLATE_ENGINES.AUTO), /Automaticky/);
    assert.match(getTranslateEngineLabel(TRANSLATE_ENGINES.CHROME_LOCAL), /Chrome/);
    assert.match(getTranslateEngineLabel(TRANSLATE_ENGINES.GOOGLE_WEB), /Google/);
    assert.equal(getTranslateEngineLabel("invalid"), getTranslateEngineLabel(TRANSLATE_ENGINES.AUTO));
  });
});

describe("Schema, Sync & Storage – zpětná kompatibilita a quick-translate-cz-en", () => {
  it("obsahuje quick-translate-cz-en ve správném pořadí, normalizuje v1.7.3 i překladové šablony", () => {
    assert.equal(DEFAULT_TEMPLATES[0].id, "writing-assistant");
    assert.equal(DEFAULT_TEMPLATES[1].id, "quick-translate-cz-en");
    assert.equal(DEFAULT_TEMPLATES[DEFAULT_TEMPLATES.length - 1].id, "shorten-clear");
    const quick = DEFAULT_TEMPLATES.find((t) => t.id === "quick-translate-cz-en");
    assert.ok(quick);
    assert.equal(quick.kind, TEMPLATE_KINDS.TRANSLATE);
    assert.equal(quick.title, "Přeložit CZ ↔ EN (bez AI)");
    assert.equal(quick.title.includes("(AI)"), false);
    assert.equal(quick.shortcut, "");
    assert.equal(quick.readonlyMode, READONLY_MODES.INHERIT);
    assert.equal(quick.outputFormat, OUTPUT_FORMATS.INHERIT);

    const legacy = normalizeTemplate({ id: "legacy-1", title: "Stará šablona", instruction: "Uprav text." }, 0, new Set(["local-ollama"]));
    assert.equal(legacy.kind, TEMPLATE_KINDS.AI);

    const migrated = normalizeSettings({
      ...cloneDefaultSettings(),
      templates: [{ id: "old-ai", title: "Starý AI", instruction: "Oprav." }]
    });
    assert.equal(migrated.templates[0].kind, TEMPLATE_KINDS.AI);

    const trSmart = normalizeTemplate({
      id: "tr-smart", title: "Můj překlad", kind: TEMPLATE_KINDS.TRANSLATE, instruction: "",
      profileId: "local-ollama", translateSourceLang: "de",
      translateTargetLang: TRANSLATE_SMART_CS_EN, translateEngine: TRANSLATE_ENGINES.GOOGLE_WEB
    }, 0, new Set(["local-ollama"]));
    assert.equal(trSmart.profileId, null);
    assert.equal(trSmart.instruction, "");
    assert.equal(trSmart.translateSourceLang, TRANSLATE_SOURCE_AUTO);
    assert.equal(trSmart.translateTargetLang, TRANSLATE_SMART_CS_EN);
    assert.equal(trSmart.translateEngine, TRANSLATE_ENGINES.GOOGLE_WEB);
    const trDe = normalizeTemplate({ id: "tr-de", title: "EN na DE", kind: TEMPLATE_KINDS.TRANSLATE, instruction: "", translateSourceLang: "en", translateTargetLang: "de" });
    assert.equal(trDe.translateSourceLang, "en");
    assert.equal(trDe.translateTargetLang, "de");
    assert.equal(resolveEffectiveOutputFormat({ ...cloneDefaultSettings(), outputFormat: OUTPUT_FORMATS.RICH }, trSmart), OUTPUT_FORMATS.PLAIN);
  });

  it("sync-codec.js zachová pole překladové šablony bez úniku API klíčů a addMissingDefaultTemplates doplní quick-translate-cz-en", async () => {
    const base = cloneDefaultSettings();
    base.profiles[1].apiKey = "sk-or-v1-super-secret-must-not-sync";
    base.templates.push({
      id: "custom-tr-de", title: "Překlad do němčiny", kind: TEMPLATE_KINDS.TRANSLATE, instruction: "",
      profileId: null, allowFallback: true, temperature: 0.2,
      translateEngine: TRANSLATE_ENGINES.CHROME_LOCAL, translateSourceLang: "cs", translateTargetLang: "de",
      enabled: true, shortcut: "Alt+Shift+D", readonlyMode: READONLY_MODES.POPOVER, outputFormat: OUTPUT_FORMATS.INHERIT
    });

    const encoded = await encodeSettingsToSyncRecords(base, { deviceId: "dev-test", revision: 1 });
    assert.equal(JSON.stringify(encoded.records).includes("sk-or-v1-super-secret"), false);
    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");
    const rt = decoded.settings.templates.find((t) => t.id === "custom-tr-de");
    assert.equal(rt.kind, TEMPLATE_KINDS.TRANSLATE);
    assert.equal(rt.translateEngine, TRANSLATE_ENGINES.CHROME_LOCAL);
    assert.equal(rt.translateSourceLang, "cs");
    assert.equal(rt.translateTargetLang, "de");
    assert.equal(rt.instruction, "");

    const oldSettings = cloneDefaultSettings();
    oldSettings.templates = oldSettings.templates.filter((t) => t.id !== "quick-translate-cz-en");
    const store = new Map([[STORAGE_KEY, structuredClone(oldSettings)]]);
    const prevChrome = globalThis.chrome;
    globalThis.chrome = {
      storage: {
        local: {
          async get(k) { return store.has(k) ? { [k]: structuredClone(store.get(k)) } : {}; },
          async set(items) { for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v)); },
          async remove(k) { store.delete(k); }
        }
      }
    };
    try {
      const { settings: updated, addedTemplates } = await addMissingDefaultTemplates();
      assert.deepEqual(addedTemplates.map((t) => t.id), ["quick-translate-cz-en"]);
      assert.equal(updated.templates.length, oldSettings.templates.length + 1);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("translator-client.js – Google Web, Chrome local orchestrace a executeTemplateAction", () => {
  it("translateWithGoogleWeb zvládne EN->CS, CS->EN s diakritikou, CS bez diakritiky (re-překlad) a multi-chunk odstavce", async () => {
    const calls1 = [];
    const res1 = await translateWithGoogleWeb("Good morning, friend!", {
      sourceLang: "auto", targetLang: TRANSLATE_SMART_CS_EN,
      fetchImpl: async (url, init) => { calls1.push({ url: new URL(url), init }); return makeGoogleResponse("Dobré ráno, příteli!", "en"); }
    });
    assert.equal(calls1.length, 1);
    assert.equal(calls1[0].url.searchParams.get("tl"), "cs");
    assert.equal(calls1[0].init.credentials, "omit");
    assert.equal(calls1[0].init.cache, "no-store");
    assert.equal(calls1[0].init.redirect, "error");
    assert.equal(res1.text, "Dobré ráno, příteli!");
    assert.equal(res1.providerKind, "translator");

    const calls2 = [];
    const res2 = await translateWithGoogleWeb("Příliš žluťoučký kůň", {
      sourceLang: "auto", targetLang: TRANSLATE_SMART_CS_EN,
      fetchImpl: async (url) => { calls2.push(new URL(url)); return makeGoogleResponse("Too yellow horse", "cs"); }
    });
    assert.equal(calls2.length, 1);
    assert.equal(calls2[0].searchParams.get("tl"), "en");
    assert.equal(res2.text, "Too yellow horse");

    const calls3 = [];
    const res3 = await translateWithGoogleWeb("kocka leze dirou pes oknem", {
      sourceLang: "auto", targetLang: TRANSLATE_SMART_CS_EN,
      fetchImpl: async (url) => {
        const u = new URL(url);
        calls3.push({ sl: u.searchParams.get("sl"), tl: u.searchParams.get("tl") });
        return u.searchParams.get("tl") === "cs"
          ? makeGoogleResponse("kocka leze dirou pes oknem", "cs")
          : makeGoogleResponse("cat crawls through hole dog through window", "cs");
      }
    });
    assert.deepEqual(calls3, [{ sl: "auto", tl: "cs" }, { sl: "cs", tl: "en" }]);
    assert.equal(res3.text, "cat crawls through hole dog through window");
    assert.equal(res3.targetLang, "en");

    const multiText = `${"Hello world. ".repeat(130)}End1.\n\n${"Second paragraph. ".repeat(100)}End2.\nLine3`;
    let chunkCalls = 0;
    const multiRes = await translateWithGoogleWeb(multiText, {
      sourceLang: "en", targetLang: "cs",
      fetchImpl: async (url) => { chunkCalls += 1; return makeGoogleResponse(`CZ(${new URL(url).searchParams.get("q")})`, "en"); }
    });
    assert.ok(chunkCalls >= 2 && multiRes.text.includes("\n\n") && multiRes.text.includes("Line3"));
  });

  it("translateWithGoogleWeb ošetří HTTP 429, timeout, USER_CANCELLED a neplatný JSON", async () => {
    await assert.rejects(
      () => translateWithGoogleWeb("Hello", { fetchImpl: async () => new Response("Too Many", { status: 429 }) }),
      (e) => e.code === "HTTP_429" && /429/.test(e.message)
    );
    await assert.rejects(
      () => translateWithGoogleWeb("Hello", {
        timeoutMs: 500,
        fetchImpl: (_u, init) => new Promise((_r, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("Aborted", "AbortError"))))
      }),
      (e) => e.code === "TRANSLATE_TIMEOUT"
    );
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => translateWithGoogleWeb("Hello", { signal: ac.signal, fetchImpl: async () => makeGoogleResponse("x") }),
      (e) => e.code === "USER_CANCELLED"
    );
    await assert.rejects(
      () => translateWithGoogleWeb("Hello", { fetchImpl: async () => new Response("{bad", { status: 200 }) }),
      (e) => e.code === "INVALID_RESPONSE"
    );
  });

  it("executeTranslateTemplate & executeTemplateAction fungují bez AI profilů a dodržují režimy auto/chrome-local/google-web i AI dispatch", async () => {
    const quickTpl = DEFAULT_TEMPLATES.find((t) => t.id === "quick-translate-cz-en");
    const noAi = { ...cloneDefaultSettings(), profiles: [], fallbackChain: [] };
    const disabledAi = cloneDefaultSettings();
    disabledAi.profiles.forEach((p) => { p.enabled = false; });

    let fetchCalls = 0;
    const localWin = await executeTemplateAction(noAi, quickTpl, "Hello", {
      fetchImpl: async () => { fetchCalls += 1; return makeGoogleResponse("x"); },
      tryChromeLocal: async () => ({ ok: true, text: "Ahoj", detectedSourceLang: "en", targetLang: "cs", latencyMs: 14 })
    });
    assert.equal(fetchCalls, 0);
    assert.equal(localWin.text, "Ahoj");
    assert.equal(localWin.usedFallback, false);
    assert.equal(localWin.providerKind, "translator");
    assert.equal(localWin.translatorEngineUsed, TRANSLATE_ENGINES.CHROME_LOCAL);
    assert.ok(localWin.googleTranslateUrl.startsWith("https://translate.google.com/"));

    const seamlessWeb = await executeTemplateAction(disabledAi, quickTpl, "Hello", {
      fetchImpl: async () => makeGoogleResponse("Ahoj web", "en"),
      tryChromeLocal: async () => ({ ok: false, unavailable: true, error: "Není dostupný" })
    });
    assert.equal(seamlessWeb.text, "Ahoj web");
    assert.equal(seamlessWeb.usedFallback, false);
    assert.deepEqual(seamlessWeb.failures, []);

    const fallbackWeb = await executeTranslateTemplate(quickTpl, "Hello", {
      fetchImpl: async () => makeGoogleResponse("Ahoj fallback", "en"),
      tryChromeLocal: async () => { throw new Error("Crash lokálního modelu"); }
    });
    assert.equal(fallbackWeb.text, "Ahoj fallback");
    assert.equal(fallbackWeb.usedFallback, true);
    assert.equal(fallbackWeb.failures.length, 1);

    let strictFetch = 0;
    await assert.rejects(
      () => executeTranslateTemplate({ ...quickTpl, translateEngine: TRANSLATE_ENGINES.CHROME_LOCAL }, "Hello", {
        fetchImpl: async () => { strictFetch += 1; return makeGoogleResponse("x"); },
        tryChromeLocal: async () => ({ ok: false, unavailable: true, error: "Nedostupný pár" })
      }),
      (e) => e.code === "CHROME_TRANSLATOR_UNAVAILABLE" && /Nastavení šablony/.test(e.message)
    );
    assert.equal(strictFetch, 0);

    let localCalled = false;
    const directWeb = await executeTranslateTemplate({ ...quickTpl, translateEngine: TRANSLATE_ENGINES.GOOGLE_WEB }, "Hello", {
      tryChromeLocal: async () => { localCalled = true; return { ok: true, text: "nope" }; },
      fetchImpl: async () => makeGoogleResponse("Ahoj napřímo", "en")
    });
    assert.equal(localCalled, false);
    assert.equal(directWeb.text, "Ahoj napřímo");

    const aiSettings = cloneDefaultSettings();
    const ollama = aiSettings.profiles.find((p) => p.id === "local-ollama");
    ollama.enabled = true;
    const aiRes = await executeTemplateAction(aiSettings, aiSettings.templates[0], "Toto je test.", {
      fetchImpl: async () => makeSseResponse("Toto je opravený test.")
    });
    assert.equal(aiRes.text, "Toto je opravený test.");
    assert.equal(aiRes.providerKind, "local");
  });
});

describe("usage-stats.js / usage-query.js / usage-format.js – providerKind translator", () => {
  it("eviduje translator se známou cenou $0.00, filtruje a vrací český štítek", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    let stats = createEmptyUsageStats(now);
    stats = appendUsageEvent(stats, {
      timestamp: now.toISOString(), profileId: "translator-google-web", profileName: "Google Translate (Web)",
      providerKind: "translator", model: "google-translate (en→cs)", templateId: "quick-translate-cz-en",
      templateTitle: "Rychlý překlad CZ ↔ EN (bez AI)", status: "ok", latencyMs: 185, usage: null
    }, now);
    stats = appendUsageEvent(stats, {
      timestamp: now.toISOString(), profileId: "cloud-openrouter", profileName: "OpenRouter",
      providerKind: "openrouter", model: "google/gemini-2.5-flash", templateId: "fix-grammar-cz",
      templateTitle: "Opravit češtinu", status: "ok", latencyMs: 420,
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70, costUsd: 0.001 }
    }, now);

    const filtered = queryUsageStats(stats, { providerKind: "translator", range: "all" }, now);
    assert.equal(filtered.summary.requests, 1);
    assert.equal(filtered.summary.costRequests, 1);
    assert.equal(filtered.summary.costUsd, 0);
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0].providerKind, "translator");
    assert.equal(getProviderKindLabel("translator"), "Překladač (bez AI)");
  });
});

describe("chrome-local-translator.js (IIFE v Node VM) – feature-detekce, překlad a cleanup", () => {
  it("detekuje dostupnost API, překládá se zachováním odstavců a vždy volá destroy()", async () => {
    const noApiVm = createChromeLocalVmSandbox();
    assert.equal(noApiVm.PisarChromeLocalTranslator.getEnvironmentStatus().supported, false);
    const resOff = await noApiVm.PisarChromeLocalTranslator.translateText({ text: "Hello" });
    assert.equal(resOff.ok, false);
    assert.equal(resOff.unavailable, true);

    const calls = [];
    const mockVm = createChromeLocalVmSandbox({
      LanguageDetector: {
        async availability() { calls.push("det.avail"); return "available"; },
        async create() {
          calls.push("det.create");
          return {
            async detect() { return [{ detectedLanguage: "en-US", confidence: 0.96 }]; },
            destroy() { calls.push("det.destroy"); }
          };
        }
      },
      Translator: {
        async availability(o) { calls.push(`tr.avail:${o.sourceLanguage}->${o.targetLanguage}`); return "available"; },
        async create() {
          calls.push("tr.create");
          return {
            async translate(chunk) { return `[CZ:${chunk}]`; },
            destroy() { calls.push("tr.destroy"); }
          };
        }
      }
    });

    const env = mockVm.PisarChromeLocalTranslator.getEnvironmentStatus();
    assert.equal(env.supported && env.hasTranslator && env.hasLanguageDetector, true);
    const resOk = await mockVm.PisarChromeLocalTranslator.translateText({
      text: "First paragraph.\n\nSecond line\nThird line", sourceLang: "auto", targetLang: TRANSLATE_SMART_CS_EN
    });
    assert.equal(resOk.ok, true);
    assert.equal(resOk.detectedSourceLang, "en");
    assert.equal(resOk.targetLang, "cs");
    assert.equal(resOk.text, "[CZ:First paragraph.]\n\n[CZ:Second line]\n[CZ:Third line]");
    assert.ok(calls.includes("det.destroy") && calls.includes("tr.destroy") && calls.includes("tr.avail:en->cs"));

    const errVm = createChromeLocalVmSandbox({
      Translator: {
        async availability() { return "downloadable"; },
        async create() { const e = new Error("Requires user activation"); e.name = "NotAllowedError"; throw e; }
      }
    });
    const resDenied = await errVm.PisarChromeLocalTranslator.translateText({ text: "Hello", sourceLang: "en", targetLang: "cs" });
    assert.equal(resDenied.ok, false);
    assert.equal(resDenied.unavailable, true);

    let destroyedOnCrash = false;
    const crashVm = createChromeLocalVmSandbox({
      Translator: {
        async availability() { return "available"; },
        async create() { return { async translate() { throw new Error("Crash"); }, destroy() { destroyedOnCrash = true; } }; }
      }
    });
    const resCrash = await crashVm.PisarChromeLocalTranslator.translateText({ text: "Hello", sourceLang: "en", targetLang: "cs" });
    assert.equal(resCrash.ok, false);
    assert.equal(resCrash.unavailable, false);
    assert.equal(destroyedOnCrash, true);
  });
});

describe("PísařIO v1.8.x • Živé Chrome CDP E2E (rozbalené MV3 options.html + testovací webová stránka)", { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." }, () => {
  let extSession, pageServer, pageSession;
  before(async () => {
    extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    pageServer = await startPageTestServer(EXT_ROOT);
    pageSession = await launchTestPageSession(CHROME_BINARY, `${pageServer.origin}/__test__/page.html`);
  });
  after(async () => {
    if (extSession) await extSession.close();
    if (pageSession) await pageSession.close();
    if (pageServer) await pageServer.close();
  });

  it("MV3 options.html: verze, toolbar grid, banner chybějící šablony, editor překladů, WCAG AA, responzivita a sandbox bez AI profilů", async () => {
      const ui = await extSession.evalJson(`(async () => {
        const badgeVer = document.getElementById("app-version-badge")?.textContent?.trim();
        const aboutVer = document.getElementById("about-version")?.textContent?.trim();
        document.querySelector('.tab-btn[data-tab="templates"]').click();
        await new Promise((r) => setTimeout(r, 40));

        const toolbar = document.querySelector(".templates-toolbar");
        const banner = document.getElementById("missing-templates-banner");
        const addMissingBtn = document.getElementById("btn-add-missing-templates");
        const initUx = {
          toolbarDisplay: toolbar ? getComputedStyle(toolbar).display : "",
          btnInToolbar: Boolean(toolbar && addMissingBtn && toolbar.contains(addMissingBtn)),
          bannerHidden: Boolean(banner?.hidden),
          bannerDisplay: banner ? getComputedStyle(banner).display : "",
          bannerHeight: banner ? Math.round(banner.getBoundingClientRect().height) : -1
        };

        const quickCard = [...document.querySelectorAll("#templates-list .list-item")]
          .find((el) => el.textContent.includes("Přeložit CZ ↔ EN (bez AI)"));
        const quickBadge = quickCard?.querySelector(".badge-translator")?.textContent?.trim() || "";
        const quickMeta = quickCard?.querySelector(".list-item-meta")?.textContent?.trim() || "";
        quickCard?.querySelector("button.btn-secondary")?.click();
        await new Promise((r) => setTimeout(r, 40));

        const aiFields = document.getElementById("template-ai-fields");
        const aiAdv = document.getElementById("template-ai-advanced");
        const trFields = document.getElementById("template-translate-fields");
        const srcSel = document.getElementById("template-translate-source");
        const tgtSel = document.getElementById("template-translate-target");

        const smart = {
          kindVal: document.getElementById("template-kind")?.value,
          aiFieldsDisplay: getComputedStyle(aiFields).display,
          aiFieldsHeight: Math.round(aiFields.getBoundingClientRect().height),
          aiAdvDisplay: getComputedStyle(aiAdv).display,
          aiAdvHeight: Math.round(aiAdv.getBoundingClientRect().height),
          trFieldsHidden: trFields.hidden,
          trFieldsDisplay: getComputedStyle(trFields).display,
          sourceDisabledOnSmart: srcSel.disabled,
          sourceValOnSmart: srcSel.value,
          statusText: document.getElementById("template-chrome-translator-status")?.textContent?.trim() || ""
        };

        tgtSel.value = "de";
        tgtSel.dispatchEvent(new Event("change", { bubbles: true }));
        const sourceDisabledOnDe = srcSel.disabled;

        document.getElementById("btn-add-template").click();
        document.getElementById("template-title").value = "Překlad do němčiny (test)";
        document.getElementById("template-kind").value = "translate";
        document.getElementById("template-kind").dispatchEvent(new Event("change", { bubbles: true }));
        document.getElementById("template-translate-engine").value = "google-web";
        document.getElementById("template-translate-target").value = "de";
        document.getElementById("template-translate-target").dispatchEvent(new Event("change", { bubbles: true }));
        document.getElementById("template-instruction").value = "";
        document.getElementById("template-form").requestSubmit();
        await new Promise((r) => setTimeout(r, 140));

        const stored = (await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(STORAGE_KEY)}];
        const savedTpl = stored?.templates?.find((t) => t.title === "Překlad do němčiny (test)") || null;
        return { badgeVer, aboutVer, initUx, quickBadge, quickMeta, smart, sourceDisabledOnDe, savedTpl };
      })()`);

      assert.equal(ui.badgeVer, `v${MANIFEST_VERSION}`);
      assert.equal(ui.aboutVer, `v${MANIFEST_VERSION}`);
      assert.deepEqual(ui.initUx, { toolbarDisplay: "grid", btnInToolbar: false, bannerHidden: true, bannerDisplay: "none", bannerHeight: 0 });
      assert.equal(ui.quickBadge, "Překladač (bez AI)");
      assert.match(ui.quickMeta, /Překladač:.*Směr:/);
      assert.deepEqual(
        { kindVal: ui.smart.kindVal, aiFieldsDisplay: ui.smart.aiFieldsDisplay, aiFieldsHeight: ui.smart.aiFieldsHeight, aiAdvDisplay: ui.smart.aiAdvDisplay, aiAdvHeight: ui.smart.aiAdvHeight, trFieldsHidden: ui.smart.trFieldsHidden, sourceDisabledOnSmart: ui.smart.sourceDisabledOnSmart, sourceValOnSmart: ui.smart.sourceValOnSmart },
        { kindVal: "translate", aiFieldsDisplay: "none", aiFieldsHeight: 0, aiAdvDisplay: "none", aiAdvHeight: 0, trFieldsHidden: false, sourceDisabledOnSmart: true, sourceValOnSmart: "auto" }
      );
      assert.notEqual(ui.smart.trFieldsDisplay, "none");
      assert.ok(ui.smart.statusText.length > 10);
      assert.equal(ui.sourceDisabledOnDe, false);
      assert.ok(ui.savedTpl);
      assert.deepEqual(
        { kind: ui.savedTpl.kind, instruction: ui.savedTpl.instruction, translateTargetLang: ui.savedTpl.translateTargetLang, translateEngine: ui.savedTpl.translateEngine },
        { kind: "translate", instruction: "", translateTargetLang: "de", translateEngine: "google-web" }
      );

      const bannerShown = await extSession.evalJson(`(async () => {
        const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const next = bag[${JSON.stringify(STORAGE_KEY)}];
        next.templates = next.templates.filter((t) => t.id !== "quick-translate-cz-en");
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: next });
        const banner = document.getElementById("missing-templates-banner");
        for (let i = 0; i < 40 && banner?.hidden; i += 1) await new Promise((r) => setTimeout(r, 25));
        const bRect = banner.getBoundingClientRect();
        const lRect = document.getElementById("templates-list").getBoundingClientRect();
        return {
          hidden: banner.hidden, display: getComputedStyle(banner).display,
          aboveList: bRect.height > 0 && bRect.bottom <= lRect.top + 1,
          title: document.getElementById("missing-templates-title")?.textContent?.trim() || "",
          desc: document.getElementById("missing-templates-desc")?.textContent?.trim() || ""
        };
      })()`);
      assert.equal(bannerShown.hidden, false);
      assert.notEqual(bannerShown.display, "none");
      assert.equal(bannerShown.aboveList, true);
      assert.equal(bannerShown.title, "K dispozici je 1 nová výchozí šablona");
      assert.ok(bannerShown.desc.includes("Přeložit CZ ↔ EN (bez AI)"));

      for (const theme of ["light", "dark"]) {
        for (const width of [1280, 720, 360]) {
          await extSession.setViewportAndTheme({ width, height: 800, colorScheme: theme });
          const layout = await extSession.evalJson(`(() => {
            ${CONTRAST_HELPER_FN}
            const badge = document.querySelector("#templates-list .badge-translator");
            const bannerTitle = document.getElementById("missing-templates-title");
            const leaks = [...document.querySelectorAll("[hidden]")].filter((el) => {
              const s = getComputedStyle(el);
              return s.display !== "none" || Math.round(el.getBoundingClientRect().height) > 0;
            }).map((el) => el.id || el.className);
            return {
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              badgeContrast: badge ? contrastRatio(badge) : 0,
              bannerContrast: bannerTitle ? contrastRatio(bannerTitle) : 0,
              leaks
            };
          })()`);
          assert.ok(layout.overflow <= 0, `Overflow (${theme}, ${width}px): ${layout.overflow}px`);
          assert.ok(layout.badgeContrast >= 4.5, `Kontrast .badge-translator (${theme}): ${layout.badgeContrast}`);
          assert.ok(layout.bannerContrast >= 4.5, `Kontrast #missing-templates-title (${theme}): ${layout.bannerContrast}`);
          assert.deepEqual(layout.leaks, [], `Únik [hidden] (${theme}, ${width}px)`);
        }
      }

      const restored = await extSession.evalJson(`(async () => {
        document.getElementById("btn-add-missing-templates").click();
        const banner = document.getElementById("missing-templates-banner");
        for (let i = 0; i < 40 && !banner.hidden; i += 1) await new Promise((r) => setTimeout(r, 25));
        const stored = (await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(STORAGE_KEY)}];
        return {
          hasQuick: Boolean(stored?.templates?.some((t) => t.id === "quick-translate-cz-en")),
          hidden: banner.hidden, display: getComputedStyle(banner).display,
          height: Math.round(banner.getBoundingClientRect().height)
        };
      })()`);
      assert.deepEqual(restored, { hasQuick: true, hidden: true, display: "none", height: 0 });

      const sandboxRes = await extSession.evalJson(`(async () => {
        const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const next = bag[${JSON.stringify(STORAGE_KEY)}];
        next.profiles.forEach((p) => { p.enabled = false; });
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: next });
        await chrome.storage.local.remove(${JSON.stringify(USAGE_STATS_STORAGE_KEY)});

        const res = await chrome.runtime.sendMessage({
          type: "PISARIO_WIZARD_SANDBOX_RUN",
          templateId: "quick-translate-cz-en",
          text: "Good morning, world!",
          chromeLocalResult: { ok: true, text: "Dobré ráno, světe!", detectedSourceLang: "en", targetLang: "cs", latencyMs: 12 }
        });

        let usageEntry = null;
        for (let i = 0; i < 30; i += 1) {
          const uBag = await chrome.storage.local.get(${JSON.stringify(USAGE_STATS_STORAGE_KEY)});
          usageEntry = (uBag[${JSON.stringify(USAGE_STATS_STORAGE_KEY)}]?.recent || []).find((e) => e.providerKind === "translator") || null;
          if (usageEntry) break;
          await new Promise((r) => setTimeout(r, 30));
        }
        return { res, usageEntry };
      })()`);

      assert.equal(sandboxRes.res?.ok, true);
      assert.equal(sandboxRes.res?.result, "Dobré ráno, světe!");
      assert.ok(sandboxRes.res?.googleTranslateUrl?.startsWith("https://translate.google.com/"));
      assert.ok(sandboxRes.usageEntry);
      assert.equal(sandboxRes.usageEntry.templateId, "quick-translate-cz-en");
      assert.equal(sandboxRes.usageEntry.costUsd, 0);
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });

    it("testovací stránka: PisarChromeLocalTranslator bridge + 1řádková patička Čtecí bubliny s odkazem Google ↗ (WCAG AA + přepnutí na AI)", async () => {
      const bridgeRes = await pageSession.evalJson(`(async () => {
        const loaded = Boolean(globalThis.PisarChromeLocalTranslator?.translateText);
        let destroyed = false;
        window.LanguageDetector = { async availability() { return "available"; }, async create() { return { async detect() { return [{ detectedLanguage: "en", confidence: 0.99 }]; }, destroy() {} }; } };
        window.Translator = { async availability() { return "available"; }, async create() { return { async translate(t) { return "Přeloženo lokálně: " + t; }, destroy() { destroyed = true; } }; } };
        const reply = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({ type: "PISARIO_CHROME_LOCAL_TRANSLATE", text: "Hello page", sourceLang: "auto", targetLang: "smart-cs-en", timeoutMs: 5000 });
        return { loaded, reply, destroyed };
      })()`);
      assert.equal(bridgeRes.loaded && bridgeRes.reply?.ok && bridgeRes.destroyed, true);
      assert.equal(bridgeRes.reply?.text, "Přeloženo lokálně: Hello page");

      const expectedUrl = "https://translate.google.com/?sl=en&tl=cs&text=Hello&op=translate";
      const pop = await pageSession.evalJson(`(async () => {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById("demo-p1"));
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({ type: "PISARIO_EXTRACT_CONTEXT", requestId: "req-v18", templateId: "quick-translate-cz-en", blacklist: [], limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 } });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT", requestId: "req-v18", result: "Ahoj",
          templateId: "quick-translate-cz-en", templateTitle: "Přeložit CZ ↔ EN (bez AI)",
          profileName: "Chrome Překladač (lokální)", usedFallback: false, googleTranslateUrl: ${JSON.stringify(expectedUrl)},
          readonlyMode: "popover",
          availableTemplates: [
            { id: "quick-translate-cz-en", title: "Přeložit CZ ↔ EN (bez AI)", isDefault: false },
            { id: "fix-grammar-cz", title: "Opravit češtinu a pravopis", isDefault: true }
          ]
        });
        const shadow = document.getElementById("pisario-root")?.shadowRoot;
        const footer = shadow?.querySelector(".pisario-popover-footer");
        const meta = shadow?.querySelector(".pisario-footer-meta");
        const actions = shadow?.querySelector(".pisario-footer-actions");
        const kids = [...(actions?.children || [])];
        const replaceIdx = kids.findIndex((el) => el.classList.contains("pisario-btn-secondary"));
        const linkIdx = kids.findIndex((el) => el.classList.contains("pisario-link-btn"));
        const copyIdx = kids.findIndex((el) => el.classList.contains("pisario-btn-primary"));
        const link = shadow?.querySelector(".pisario-link-btn");
        const fR = footer.getBoundingClientRect(), mR = meta.getBoundingClientRect(), aR = actions.getBoundingClientRect();
        const mid = (r) => (r.top + r.bottom) / 2;
        const btnMids = kids.map((el) => mid(el.getBoundingClientRect()));
        return {
          replaceIdx, linkIdx, copyIdx,
          replaceText: kids[replaceIdx]?.textContent?.trim(),
          replaceTitle: kids[replaceIdx]?.getAttribute("title") || "",
          linkText: link?.textContent?.trim(),
          linkHidden: link?.hidden, linkDisplay: link ? getComputedStyle(link).display : "",
          href: link?.getAttribute("href"), target: link?.getAttribute("target"), rel: link?.getAttribute("rel"),
          footerHeight: Math.round(fR.height),
          metaActionsMidDiff: Math.abs(mid(mR) - mid(aR)),
          metaRightOverlap: mR.right - aR.left,
          btnMidSpread: Math.max(...btnMids) - Math.min(...btnMids)
        };
      })()`);

      assert.ok(pop.replaceIdx === 0 && pop.linkIdx === 1 && pop.copyIdx === 2);
      assert.equal(pop.replaceText, "Nahradit");
      assert.match(pop.replaceTitle, /Nahradit/);
      assert.equal(pop.linkText, "Google ↗");
      assert.equal(pop.linkHidden, false);
      assert.notEqual(pop.linkDisplay, "none");
      assert.deepEqual({ href: pop.href, target: pop.target, rel: pop.rel }, { href: expectedUrl, target: "_blank", rel: "noopener noreferrer" });
      assert.ok(pop.footerHeight <= 48, `Patička Čtecí bubliny se zalomila: height=${pop.footerHeight}px`);
      assert.ok(pop.metaActionsMidDiff <= 6, `Meta a akce nejsou na 1 řádku: diff=${pop.metaActionsMidDiff}px`);
      assert.ok(pop.metaRightOverlap <= 1, `Meta přetéká do akcí: overlap=${pop.metaRightOverlap}px`);
      assert.ok(pop.btnMidSpread <= 4, `Akční tlačítka nejsou na 1 řádku: spread=${pop.btnMidSpread}px`);

      for (const scheme of ["light", "dark"]) {
        await pageSession.setColorScheme(scheme);
        const ratio = await pageSession.evalJson(`(() => { ${CONTRAST_HELPER_FN}; const l = document.getElementById("pisario-root")?.shadowRoot?.querySelector(".pisario-link-btn"); return l ? contrastRatio(l) : 0; })()`);
        assert.ok(ratio >= 4.5, `Kontrast .pisario-link-btn (${scheme}): ${ratio}`);
      }

      const afterSwitch = await pageSession.evalJson(`(async () => {
        const shadow = document.getElementById("pisario-root")?.shadowRoot;
        const select = shadow?.querySelector(".pisario-select");
        select.value = "fix-grammar-cz"; select.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        const link = shadow?.querySelector(".pisario-link-btn");
        return { hidden: link?.hidden, display: link ? getComputedStyle(link).display : "", hasHref: link?.hasAttribute("href") };
      })()`);
      assert.deepEqual(afterSwitch, { hidden: true, display: "none", hasHref: false });
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
});
