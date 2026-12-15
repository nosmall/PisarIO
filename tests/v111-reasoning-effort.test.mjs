/**
 * Automatizované unit, integrační a živé Chrome CDP E2E testy pro PísařIO v1.11.0
 * (řízení skrytého uvažování modelu `reasoningEffort`: Pure Core, migrace, sync/export,
 * AI klient s HTTP 400/422 fallback kaskádou a Options UI v rozbaleném MV3 rozšíření).
 *
 * Spuštění: node --test ./tests/v111-reasoning-effort.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PROFILE_IDS, DEFAULT_SETTINGS, LIMITS, PROFILE_PRESETS,
  REASONING_EFFORTS, STORAGE_KEY, cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  mergeImportedSettings, normalizeProfile, normalizeSettings, sanitizeSettingsForExport
} from "../pisario-extension/src/core/config-schema.js";
import {
  decodeSyncRecordsToSettings, encodeSettingsToSyncRecords,
  mergeSyncedSettingsWithLocalKeys, stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import {
  PisarClientError, applyReasoningFields, callProfileCompletion,
  executeWithFallback, resolveProfileReasoningEffort, testProfileConnection
} from "../pisario-extension/src/ai-client.js";
import {
  findChromiumBinary, launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;
const CHROME_BINARY = findChromiumBinary();

function makeJsonCompletionResponse(content, model = "google/gemini-3.8-flash") {
  return new Response(
    JSON.stringify({
      model,
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 }
    }),
    { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
  );
}

function makeErrorResponse(status, message) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

function makeOpenRouterProfile(overrides = {}) {
  return {
    id: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
    name: "Gemini 3.8 Flash (Chytrý)",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "sk-or-v1-unit-test-key",
    model: "google/gemini-3.8-flash",
    connectTimeoutMs: 4000,
    firstByteTimeoutMs: 15000,
    denyDataCollection: true,
    reasoningEffort: REASONING_EFFORTS.NONE,
    enabled: true,
    ...overrides
  };
}

function makeCustomServerProfile(overrides = {}) {
  return {
    id: "custom-openai",
    name: "Vlastní OpenAI server",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-custom-test-key",
    model: "gpt-custom-reasoning",
    connectTimeoutMs: 4000,
    firstByteTimeoutMs: 15000,
    denyDataCollection: true,
    reasoningEffort: REASONING_EFFORTS.DEFAULT,
    enabled: true,
    ...overrides
  };
}

describe("v1.11.0 Pure Core & Migrace (defaults.js, config-schema.js, sync-codec.js)", () => {
  it("REASONING_EFFORTS, PROFILE_PRESETS a DEFAULT_SETTINGS drží přesné výchozí hodnoty včetně v1.10.0 showUsageInOverlay", () => {
    assert.equal(Object.isFrozen(REASONING_EFFORTS), true);
    assert.deepEqual(REASONING_EFFORTS, {
      NONE: "none", MINIMAL: "minimal", LOW: "low",
      MEDIUM: "medium", HIGH: "high", DEFAULT: "default"
    });

    assert.equal(PROFILE_PRESETS.openrouter.reasoningEffort, "none");
    assert.equal(PROFILE_PRESETS.ollama.reasoningEffort, "default");
    assert.equal(PROFILE_PRESETS.lmstudio.reasoningEffort, "default");

    assert.equal(DEFAULT_SETTINGS.showUsageInOverlay, false);
    assert.equal(cloneDefaultSettings().showUsageInOverlay, false);

    const byId = new Map(DEFAULT_SETTINGS.profiles.map((p) => [p.id, p]));
    assert.equal(byId.get(DEFAULT_PROFILE_IDS.OPENROUTER_SMART)?.reasoningEffort, "none");
    assert.equal(byId.get(DEFAULT_PROFILE_IDS.OPENROUTER_FAST)?.reasoningEffort, "none");
    assert.equal(byId.get(DEFAULT_PROFILE_IDS.LOCAL_OLLAMA)?.reasoningEffort, "default");
  });

  it("normalizeProfile automaticky migruje legacy profily, normalizuje case-insensitive a odmítá neplatné hodnoty", () => {
    const legacyOr = normalizeProfile({
      id: "legacy-or", name: "Starý OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-3.8-flash"
    });
    assert.equal(legacyOr.reasoningEffort, "none");

    const legacyOllama = normalizeProfile({
      id: "legacy-ollama", name: "Starý Ollama",
      baseUrl: "http://127.0.0.1:11434/v1", model: "gemma3:12b"
    });
    assert.equal(legacyOllama.reasoningEffort, "default");

    const legacyCloud = normalizeProfile({
      id: "legacy-cloud", name: "Vlastní proxy",
      baseUrl: "https://llm.example.org/v1", model: "custom/model"
    });
    assert.equal(legacyCloud.reasoningEffort, "default");

    for (const [input, expected] of [
      ["minimal", "minimal"], ["LOW", "low"], ["  Medium ", "medium"],
      ["HIGH", "high"], ["DEFAULT", "default"], ["NoNe", "none"]
    ]) {
      assert.equal(
        normalizeProfile({ baseUrl: "https://openrouter.ai/api/v1", model: "m", reasoningEffort: input }).reasoningEffort,
        expected
      );
      assert.equal(
        normalizeProfile({ baseUrl: "http://127.0.0.1:11434/v1", model: "m", reasoningEffort: input }).reasoningEffort,
        expected
      );
    }

    for (const invalidVal of ["turbo", "", null, 42]) {
      assert.equal(
        normalizeProfile({ baseUrl: "https://openrouter.ai/api/v1", model: "m", reasoningEffort: invalidVal }).reasoningEffort,
        "none"
      );
      assert.equal(
        normalizeProfile({ baseUrl: "http://127.0.0.1:11434/v1", model: "m", reasoningEffort: invalidVal }).reasoningEffort,
        "default"
      );
    }

    const migratedSettings = normalizeSettings({
      showUsageInOverlay: true,
      profiles: [
        { id: "or-1", name: "OR", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-3.8-flash" },
        { id: "loc-1", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "gemma3:12b" }
      ]
    });
    assert.equal(migratedSettings.showUsageInOverlay, true);
    assert.equal(migratedSettings.profiles[0].reasoningEffort, "none");
    assert.equal(migratedSettings.profiles[1].reasoningEffort, "default");
  });

  it("sync-codec a export/import zachovávají reasoningEffort beze ztráty a bez úniku apiKey", async () => {
    const secretKey = "sk-or-v1-super-secret-reasoning-sync-key";
    const settings = cloneDefaultSettings();
    settings.profiles[0].apiKey = secretKey;
    settings.profiles[0].reasoningEffort = REASONING_EFFORTS.MINIMAL;
    settings.profiles[1].apiKey = secretKey;
    settings.profiles[1].reasoningEffort = REASONING_EFFORTS.HIGH;
    settings.profiles[2].reasoningEffort = REASONING_EFFORTS.LOW;

    // 1. stripApiKeysForSync
    const stripped = stripApiKeysForSync(settings);
    assert.deepEqual(stripped.profiles.map((p) => p.reasoningEffort), ["minimal", "high", "low"]);
    assert.equal(stripped.profiles.some((p) => "apiKey" in p), false);
    assert.equal(JSON.stringify(stripped).includes(secretKey), false);

    // 2. encodeSettingsToSyncRecords + decodeSyncRecordsToSettings (gzip i utf8)
    for (const compress of [true, false]) {
      const encoded = await encodeSettingsToSyncRecords(settings, {
        deviceId: "test-device", revision: `rev-${compress ? "gz" : "raw"}`, compress
      });
      assert.equal(JSON.stringify(encoded.records).includes(secretKey), false);

      const decoded = await decodeSyncRecordsToSettings(encoded.records);
      assert.equal(decoded.status, "ok");
      assert.deepEqual(decoded.settings.profiles.map((p) => p.reasoningEffort), ["minimal", "high", "low"]);
      assert.equal(decoded.settings.profiles.some((p) => "apiKey" in p), false);

      const mergedLocal = mergeSyncedSettingsWithLocalKeys(decoded.settings, settings);
      assert.deepEqual(mergedLocal.profiles.map((p) => p.reasoningEffort), ["minimal", "high", "low"]);
      assert.equal(mergedLocal.profiles[0].apiKey, secretKey);
      assert.equal(mergedLocal.profiles[1].apiKey, secretKey);
    }

    // 3. sanitizeSettingsForExport + mergeImportedSettings
    const exported = sanitizeSettingsForExport(settings);
    assert.equal(JSON.stringify(exported).includes(secretKey), false);
    assert.deepEqual(exported.profiles.map((p) => p.reasoningEffort), ["minimal", "high", "low"]);
    assert.deepEqual(exported.profiles.map((p) => p.apiKey), ["", "", ""]);

    const targetExisting = cloneDefaultSettings();
    targetExisting.profiles[0].apiKey = secretKey;
    const imported = mergeImportedSettings(exported, targetExisting, { preserveExistingKeys: true });
    assert.deepEqual(imported.profiles.map((p) => p.reasoningEffort), ["minimal", "high", "low"]);
    assert.equal(imported.profiles[0].apiKey, secretKey);
    assert.equal(imported.profiles[1].apiKey, secretKey);
  });
});

describe("v1.11.0 AI Client (ai-client.js – reasoningEffort, HTTP 400/422 fallback kaskády, testProfileConnection)", () => {
  it("resolveProfileReasoningEffort a applyReasoningFields formátují správná pole dle typu provideru", () => {
    const orUrl = { isOpenRouter: true, isLocalOrLan: false };
    const localUrl = { isOpenRouter: false, isLocalOrLan: true };
    const cloudUrl = { isOpenRouter: false, isLocalOrLan: false };

    assert.equal(resolveProfileReasoningEffort({ baseUrl: "https://openrouter.ai/api/v1" }, orUrl), "none");
    assert.equal(resolveProfileReasoningEffort({ baseUrl: "http://127.0.0.1:11434/v1" }, localUrl), "default");
    assert.equal(resolveProfileReasoningEffort({ reasoningEffort: "  HIGH " }, cloudUrl), "high");
    assert.equal(resolveProfileReasoningEffort({ reasoningEffort: "invalid" }, orUrl), "none");

    const orBody = applyReasoningFields({ model: "m" }, "none", orUrl);
    assert.deepEqual(orBody.reasoning, { effort: "none" });
    assert.equal("reasoning_effort" in orBody, false);

    const cloudBody = applyReasoningFields({ model: "m" }, "minimal", cloudUrl);
    assert.equal(cloudBody.reasoning_effort, "minimal");
    assert.equal("reasoning" in cloudBody, false);

    for (const urlInfo of [orUrl, cloudUrl]) {
      const defBody = applyReasoningFields({ model: "m" }, "default", urlInfo);
      assert.equal("reasoning" in defBody, false);
      assert.equal("reasoning_effort" in defBody, false);
    }
  });

  it("OpenRouter posílá reasoning: { effort } pro none/minimal/low a u default neposílá žádné reasoning pole", async () => {
    for (const effort of ["none", "minimal", "low"]) {
      const sentBodies = [];
      const res = await callProfileCompletion(
        makeOpenRouterProfile({ reasoningEffort: effort }),
        [{ role: "user", content: "Oprav text." }],
        {
          fetchImpl: async (_url, init) => {
            sentBodies.push(JSON.parse(init.body));
            return makeJsonCompletionResponse("Opravený text.");
          }
        }
      );
      assert.equal(res.rawContent, "Opravený text.");
      assert.equal(sentBodies.length, 1);
      assert.deepEqual(sentBodies[0].reasoning, { effort });
      assert.equal("reasoning_effort" in sentBodies[0], false);
    }

    const defaultBodies = [];
    await callProfileCompletion(
      makeOpenRouterProfile({ reasoningEffort: "default" }),
      [{ role: "user", content: "Oprav text." }],
      {
        fetchImpl: async (_url, init) => {
          defaultBodies.push(JSON.parse(init.body));
          return makeJsonCompletionResponse("Výchozí chování.");
        }
      }
    );
    assert.equal(defaultBodies.length, 1);
    assert.equal("reasoning" in defaultBodies[0], false);
    assert.equal("reasoning_effort" in defaultBodies[0], false);
  });

  it("Ne-OpenRouter cloud/lokální server posílá reasoning_effort pro minimal a u default neposílá reasoning pole", async () => {
    const sentMinimal = [];
    await callProfileCompletion(
      makeCustomServerProfile({ reasoningEffort: "minimal" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentMinimal.push(JSON.parse(init.body));
          return makeJsonCompletionResponse("Hotovo");
        }
      }
    );
    assert.equal(sentMinimal.length, 1);
    assert.equal(sentMinimal[0].reasoning_effort, "minimal");
    assert.equal("reasoning" in sentMinimal[0], false);

    const sentDefault = [];
    await callProfileCompletion(
      makeCustomServerProfile({ baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", reasoningEffort: "default" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentDefault.push(JSON.parse(init.body));
          return makeJsonCompletionResponse("Lokální OK");
        }
      }
    );
    assert.equal(sentDefault.length, 1);
    assert.equal("reasoning" in sentDefault[0], false);
    assert.equal("reasoning_effort" in sentDefault[0], false);
  });

  it("HTTP 400 fallback kaskáda: OpenRouter none -> 400 -> automaticky minimal -> 200 OK", async () => {
    const sentBodies = [];
    const res = await callProfileCompletion(
      makeOpenRouterProfile({ reasoningEffort: "none" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentBodies.push(JSON.parse(init.body));
          if (sentBodies.length === 1) {
            return makeErrorResponse(400, "reasoning effort none is not supported by this model");
          }
          return makeJsonCompletionResponse("Úspěch s minimal");
        }
      }
    );
    assert.equal(res.rawContent, "Úspěch s minimal");
    assert.equal(sentBodies.length, 2);
    assert.deepEqual(sentBodies[0].reasoning, { effort: "none" });
    assert.deepEqual(sentBodies[1].reasoning, { effort: "minimal" });
  });

  it("HTTP 400/422 fallback kaskáda: OpenRouter none -> 400 reasoning -> minimal -> 422 thinking -> bez reasoning -> 200 OK", async () => {
    const sentBodies = [];
    const res = await callProfileCompletion(
      makeOpenRouterProfile({ reasoningEffort: "none" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentBodies.push(JSON.parse(init.body));
          if (sentBodies.length === 1) return makeErrorResponse(400, "Invalid parameter: reasoning effort none unsupported");
          if (sentBodies.length === 2) return makeErrorResponse(422, "This provider does not accept thinking budget configuration");
          return makeJsonCompletionResponse("Úspěch bez reasoning pole");
        }
      }
    );
    assert.equal(res.rawContent, "Úspěch bez reasoning pole");
    assert.equal(sentBodies.length, 3);
    assert.deepEqual(sentBodies[0].reasoning, { effort: "none" });
    assert.deepEqual(sentBodies[1].reasoning, { effort: "minimal" });
    assert.equal("reasoning" in sentBodies[2], false);
    assert.equal("reasoning_effort" in sentBodies[2], false);
  });

  it("HTTP 400 fallback kaskáda: OpenRouter low -> 400 reasoning -> 2. pokus rovnou bez reasoning -> 200 OK", async () => {
    const sentBodies = [];
    const res = await callProfileCompletion(
      makeOpenRouterProfile({ reasoningEffort: "low" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentBodies.push(JSON.parse(init.body));
          if (sentBodies.length === 1) return makeErrorResponse(400, "Unsupported reasoning parameter for selected model");
          return makeJsonCompletionResponse("Úspěch bez reasoning po low");
        }
      }
    );
    assert.equal(res.rawContent, "Úspěch bez reasoning po low");
    assert.equal(sentBodies.length, 2);
    assert.deepEqual(sentBodies[0].reasoning, { effort: "low" });
    assert.equal("reasoning" in sentBodies[1], false);
    assert.equal("reasoning_effort" in sentBodies[1], false);
  });

  it("HTTP 400 fallback kaskáda: ne-OpenRouter stream_options + reasoning_effort -> 400 stream_options -> 400 reasoning_effort -> bez obou -> 200 OK", async () => {
    const sentBodies = [];
    const res = await callProfileCompletion(
      makeCustomServerProfile({ reasoningEffort: "low" }),
      [{ role: "user", content: "Test" }],
      {
        fetchImpl: async (_url, init) => {
          sentBodies.push(JSON.parse(init.body));
          if (sentBodies.length === 1) return makeErrorResponse(400, "Unknown parameter: stream_options.include_usage");
          if (sentBodies.length === 2) return makeErrorResponse(400, "Unsupported field: reasoning_effort");
          return makeJsonCompletionResponse("Úspěch bez stream_options i reasoning_effort");
        }
      }
    );
    assert.equal(res.rawContent, "Úspěch bez stream_options i reasoning_effort");
    assert.equal(sentBodies.length, 3);
    assert.deepEqual(sentBodies[0].stream_options, { include_usage: true });
    assert.equal(sentBodies[0].reasoning_effort, "low");
    assert.equal("stream_options" in sentBodies[1], false);
    assert.equal(sentBodies[1].reasoning_effort, "low");
    assert.equal("stream_options" in sentBodies[2], false);
    assert.equal("reasoning_effort" in sentBodies[2], false);
    assert.equal("reasoning" in sentBodies[2], false);
  });

  it("nesouvisející HTTP 400 chyba (context_length_exceeded) se neopakuje a ihned vyhodí PisarClientError", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        callProfileCompletion(
          makeOpenRouterProfile({ reasoningEffort: "none" }),
          [{ role: "user", content: "Příliš dlouhý vstup" }],
          {
            fetchImpl: async () => {
              calls += 1;
              return makeErrorResponse(400, "context_length_exceeded: maximum context length is 8192 tokens");
            }
          }
        ),
      (err) => {
        assert.ok(err instanceof PisarClientError);
        assert.equal(err.code, "HTTP_400");
        assert.match(err.message, /context_length_exceeded/);
        return true;
      }
    );
    assert.equal(calls, 1, "Chyba nesouvisející s reasoning ani stream_options se nesmí opakovat");
  });

  it("testProfileConnection na OpenRouter profilu posílá reasoning: { effort: 'none' } a executeWithFallback přechází na záložní profil", async () => {
    const testBodies = [];
    const testRes = await testProfileConnection(
      makeOpenRouterProfile({ reasoningEffort: REASONING_EFFORTS.NONE }),
      {
        fetchImpl: async (_url, init) => {
          testBodies.push(JSON.parse(init.body));
          return makeJsonCompletionResponse("OK");
        }
      }
    );
    assert.equal(testRes.ok, true);
    assert.equal(testRes.reply, "OK");
    assert.equal(testBodies.length, 1);
    assert.deepEqual(testBodies[0].reasoning, { effort: "none" });
    assert.equal(testBodies[0].max_tokens, LIMITS.TEST_MAX_TOKENS);

    const settings = cloneDefaultSettings();
    settings.profiles[0].apiKey = "sk-or-v1-fallback-test";
    settings.profiles[0].enabled = true;
    settings.profiles[2].enabled = true;
    settings.fallbackChain = [DEFAULT_PROFILE_IDS.OPENROUTER_SMART, DEFAULT_PROFILE_IDS.LOCAL_OLLAMA];
    const template = settings.templates.find((t) => t.id === "writing-assistant");

    const fbRequests = [];
    const fbRes = await executeWithFallback(settings, template, "Ahoj svete.", {
      fetchImpl: async (url, init) => {
        fbRequests.push({ url, body: JSON.parse(init.body) });
        if (String(url).includes("openrouter.ai")) return makeErrorResponse(503, "Provider temporarily overloaded");
        return makeJsonCompletionResponse("Ahoj světe.", "gemma3:12b");
      }
    });
    assert.equal(fbRes.usedFallback, true);
    assert.equal(fbRes.profileId, DEFAULT_PROFILE_IDS.LOCAL_OLLAMA);
    assert.equal(fbRes.text, "Ahoj světe.");
    assert.equal(fbRequests.length, 2);
    assert.deepEqual(fbRequests[0].body.reasoning, { effort: "none" });
    assert.equal("reasoning" in fbRequests[1].body, false);
    assert.equal("reasoning_effort" in fbRequests[1].body, false);
  });
});

describe(
  "v1.11.0 Živý Chrome CDP E2E • Options UI (#profile-reasoning-effort, presety, uložení a geometrie karet)",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });
    after(async () => {
      if (extSession) await extSession.close();
    });

    it("ověří v1.11.0 odznak, výchozí hodnoty reasoningEffort, presety, uložení Thinking odznaku i návrat na shodnou výšku karet 120 px", async () => {
      await extSession.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });

      const result = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 8000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await predicate()) return;
            await new Promise((r) => setTimeout(r, 30));
          }
          throw new Error("Timeout při čekání na aktualizaci stavu v options.html.");
        };

        const measureCards = () =>
          [...document.querySelectorAll("#profiles-list .list-item")].map((card) => {
            const metaRow = card.querySelector(".profile-meta-row");
            const badge = metaRow?.querySelector(".badge");
            return {
              name: card.querySelector(".profile-item-name")?.textContent?.trim() || "",
              badgeText: badge?.textContent?.trim() || "",
              badgeTitle: badge?.getAttribute("title") || "",
              cardHeight: Math.round(card.getBoundingClientRect().height),
              cardScrollWidth: card.scrollWidth,
              cardClientWidth: card.clientWidth,
              metaScrollWidth: metaRow ? metaRow.scrollWidth : 0,
              metaClientWidth: metaRow ? metaRow.clientWidth : 0,
              metaRowHeight: metaRow ? Math.round(metaRow.getBoundingClientRect().height) : 0
            };
          });

        const getSmartEffort = async () => {
          const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
          return bag[${JSON.stringify(STORAGE_KEY)}]?.profiles?.find(
            (p) => p.id === ${JSON.stringify(DEFAULT_PROFILE_IDS.OPENROUTER_SMART)}
          )?.reasoningEffort;
        };

        const selectEl = document.getElementById("profile-reasoning-effort");
        const versionBadge = document.getElementById("app-version-badge")?.textContent?.trim() || "";
        const aboutVersion = document.getElementById("about-version")?.textContent?.trim() || "";
        const initialSmartEffort = selectEl?.value || "";
        const initialHeading = document.getElementById("profile-editor-heading")?.textContent?.trim() || "";

        // 1. Přepnutí na #3 Lokální Ollama -> "default"
        const getEditButtons = () => [...document.querySelectorAll("#profiles-list .btn-secondary")];
        getEditButtons()[2].click();
        const ollamaEffort = selectEl?.value || "";

        // 2. Presety: openrouter -> "none", ollama -> "default"
        document.querySelector('[data-preset="openrouter"]').click();
        const presetOpenRouterEffort = selectEl?.value || "";
        document.querySelector('[data-preset="ollama"]').click();
        const presetOllamaEffort = selectEl?.value || "";

        // 3. Zpět na #1 Gemini 3.8 Flash (Chytrý), změna na "minimal" + uložení
        getEditButtons()[0].click();
        const restoredSmartEffort = selectEl?.value || "";
        selectEl.value = "minimal";
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector('#profile-form button[type="submit"]').click();

        await waitFor(async () => {
          const firstBadge = document.querySelector("#profiles-list .list-item .profile-meta-row .badge")?.textContent?.trim();
          return (await getSmartEffort()) === "minimal" && firstBadge === "OpenRouter • ZDR • Thinking";
        });
        const storedMinimalEffort = await getSmartEffort();
        const cardsAfterMinimal = measureCards();

        // 4. Zpětné přepnutí na "none" + uložení
        selectEl.value = "none";
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector('#profile-form button[type="submit"]').click();

        await waitFor(async () => {
          const firstBadge = document.querySelector("#profiles-list .list-item .profile-meta-row .badge")?.textContent?.trim();
          return (await getSmartEffort()) === "none" && firstBadge === "OpenRouter • ZDR";
        });
        const storedNoneEffort = await getSmartEffort();
        const cardsAfterNone = measureCards();

        return {
          versionBadge, aboutVersion, initialHeading, initialSmartEffort,
          ollamaEffort, presetOpenRouterEffort, presetOllamaEffort, restoredSmartEffort,
          storedMinimalEffort, cardsAfterMinimal, storedNoneEffort, cardsAfterNone
        };
      })()`);

      assert.equal(result.versionBadge, `v${MANIFEST_VERSION}`);
      assert.equal(result.aboutVersion, `v${MANIFEST_VERSION}`);
      assert.match(result.initialHeading, /Gemini 3\.8 Flash \(Chytrý\)/);
      assert.equal(result.initialSmartEffort, "none");
      assert.equal(result.ollamaEffort, "default");
      assert.equal(result.presetOpenRouterEffort, "none");
      assert.equal(result.presetOllamaEffort, "default");
      assert.equal(result.restoredSmartEffort, "none");

      assert.equal(result.storedMinimalEffort, "minimal");
      const smartMinimalCard = result.cardsAfterMinimal[0];
      assert.equal(smartMinimalCard.badgeText, "OpenRouter • ZDR • Thinking");
      assert.equal(smartMinimalCard.badgeTitle, "Skryté uvažování: minimal");
      assert.ok(smartMinimalCard.cardScrollWidth <= smartMinimalCard.cardClientWidth, "Karta #1 horizontálně přetéká");
      assert.ok(smartMinimalCard.metaScrollWidth <= smartMinimalCard.metaClientWidth, "Meta řádek karty #1 přetéká");
      assert.ok(smartMinimalCard.metaRowHeight <= 32, `Meta řádek karty #1 se zalomil: ${smartMinimalCard.metaRowHeight}px`);
      assert.equal(result.cardsAfterMinimal[1].badgeText, "OpenRouter • ZDR");

      assert.equal(result.storedNoneEffort, "none");
      assert.deepEqual(
        result.cardsAfterNone.map((c) => c.badgeText),
        ["OpenRouter • ZDR", "OpenRouter • ZDR", "Lokální / LAN"]
      );
      assert.equal(result.cardsAfterNone[0].badgeTitle, "");

      for (const card of result.cardsAfterNone) {
        assert.equal(card.cardHeight, 120, `Karta "${card.name}" má mít výšku 120 px, ale má ${card.cardHeight} px`);
        assert.ok(card.cardScrollWidth <= card.cardClientWidth, `Karta "${card.name}" přetéká`);
        assert.ok(card.metaScrollWidth <= card.metaClientWidth, `Meta řádek "${card.name}" přetéká`);
      }

      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
