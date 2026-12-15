/**
 * Regresní testy pro reasoning/thinking modely (např. google/gemini-4-neon)
 * a vyhledávací výběr modelů (Model Picker) v Nastavení PísařIO.
 * Spuštění: node --test ./tests/reasoning-and-model-picker.test.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { LIMITS, cloneDefaultSettings } from "../pisario-extension/src/core/defaults.js";
import {
  callProfileCompletion,
  fetchProfileModels,
  testProfileConnection
} from "../pisario-extension/src/ai-client.js";
import {
  findChromiumBinary,
  launchOptionsBrowserSession,
  startStaticExtensionServer
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");

function makeDelayedSseResponse(events) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const ev of events) {
        if (ev.delayMs > 0) {
          await new Promise((r) => setTimeout(r, ev.delayMs));
        }
        controller.enqueue(encoder.encode(ev.chunk));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

describe("Reasoning modely (SSE & testProfileConnection) + /models metadata", () => {
  it("testProfileConnection pošle LIMITS.TEST_MAX_TOKENS (>= 2048) a zvládne reasoning stream před finálním OK", async () => {
    const profile = {
      ...cloneDefaultSettings().profiles[1],
      apiKey: "sk-or-v1-test-key",
      model: "google/gemini-4-neon"
    };

    let sentBody = null;
    const res = await testProfileConnection(profile, {
      fetchImpl: async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return makeDelayedSseResponse([
          { delayMs: 5, chunk: 'data: {"choices":[{"delta":{"reasoning":"Uživatel chce pouze slovo OK."}}]}\n\n' },
          { delayMs: 5, chunk: 'data: {"choices":[{"delta":{"reasoning_content":"Odpovím stručně."}}]}\n\n' },
          { delayMs: 5, chunk: 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n' },
          { delayMs: 0, chunk: "data: [DONE]\n\n" }
        ]);
      }
    });

    assert.equal(res.ok, true);
    assert.equal(res.reply, "OK");
    assert.equal(sentBody.max_tokens, LIMITS.TEST_MAX_TOKENS);
    assert.ok(sentBody.max_tokens >= 2048, "Test spojení nesmí dusit reasoning modely těsným max_tokens");
  });

  it("reasoning tokeny v SSE udržují spojení živé nad firstByteTimeoutMs a nikdy neproniknou do výsledného textu", async () => {
    const profile = {
      ...cloneDefaultSettings().profiles[1],
      apiKey: "sk-or-v1-test-key",
      model: "google/gemini-4-neon",
      connectTimeoutMs: 500,
      firstByteTimeoutMs: 500
    };

    // První reasoning token přijde ve 100 ms, pak přemýšlí přes 500ms hranici a obsah pošle v 650 ms
    const result = await callProfileCompletion(
      profile,
      [{ role: "user", content: "Přelož: Ahoj" }],
      {
        fetchImpl: async () =>
          makeDelayedSseResponse([
            { delayMs: 100, chunk: 'data: {"choices":[{"delta":{"reasoning":"TAJNÁ MYŠLENKA 1"}}]}\n\n' },
            { delayMs: 250, chunk: 'data: {"choices":[{"delta":{"reasoning":"TAJNÁ MYŠLENKA 2"}}]}\n\n' },
            { delayMs: 300, chunk: 'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\n' },
            { delayMs: 0, chunk: "data: [DONE]\n\n" }
          ])
      }
    );

    assert.equal(result.rawContent, "Hello");
    assert.equal(result.rawContent.includes("TAJNÁ"), false);
  });

  it("při vyčerpání limitu tokenů na reasoning bez výstupního contentu vrátí jasnou diagnostickou chybu", async () => {
    const profile = {
      ...cloneDefaultSettings().profiles[1],
      apiKey: "sk-or-v1-test-key",
      model: "google/gemini-4-neon"
    };

    await assert.rejects(
      () =>
        callProfileCompletion(profile, [{ role: "user", content: "Test" }], {
          maxTokens: 16,
          fetchImpl: async () =>
            makeDelayedSseResponse([
              { delayMs: 0, chunk: 'data: {"choices":[{"delta":{"reasoning":"Přemýšlím..."}}]}\n\n' },
              { delayMs: 0, chunk: 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n' },
              { delayMs: 0, chunk: "data: [DONE]\n\n" }
            ])
        }),
      /interní uvažování \(reasoning\)/
    );
  });

  it("fetchProfileModels vrací modelItems s názvy a odsouvá aliasy s ~ na konec seznamu", async () => {
    const profile = cloneDefaultSettings().profiles[1];
    const res = await fetchProfileModels(profile, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "~google/gemini-neon-latest", name: "Gemini Neon Alias" },
              { id: "google/gemini-4-neon", name: "Google: Gemini 4 Neon" },
              { id: "anthropic/claude-sonnet-4", name: "Anthropic: Claude Sonnet 4" }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.models, [
      "anthropic/claude-sonnet-4",
      "google/gemini-4-neon",
      "~google/gemini-neon-latest"
    ]);
    assert.deepEqual(res.modelItems[1], {
      id: "google/gemini-4-neon",
      name: "Google: Gemini 4 Neon"
    });
  });
});

const CHROME_BINARY = findChromiumBinary();

describe(
  "Model Picker v options.html – živé ověření načtení, filtrování a výběru modelu v Chromiu",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge pro živý DOM test." },
  () => {
    let server;
    let session;

    before(async () => {
      server = await startStaticExtensionServer(EXT_ROOT);
      session = await launchOptionsBrowserSession(
        CHROME_BINARY,
        `${server.origin}/src/options/options.html`
      );
    });

    after(async () => {
      if (session) await session.close();
      if (server) await server.close();
    });

    it("po kliknutí na Načíst modely ihned otevře vyhledávací seznam, filtruje i při vyplněném poli a umožní výběr", async () => {
      const state = await session.evalJson(`(async () => {
        // Přesměruj mock PISARIO_LIST_MODELS na realistický OpenRouter seznam
        const origSend = chrome.runtime.sendMessage;
        let listCalls = 0;
        chrome.runtime.sendMessage = async (msg) => {
          if (msg?.type === "PISARIO_LIST_MODELS") {
            listCalls += 1;
            return {
              ok: true,
              models: [
                "anthropic/claude-sonnet-4",
                "google/gemini-2.5-flash",
                "google/gemini-3.5-flash-lite",
                "google/gemini-4-neon"
              ],
              modelItems: [
                { id: "anthropic/claude-sonnet-4", name: "Anthropic: Claude Sonnet 4" },
                { id: "google/gemini-2.5-flash", name: "Google: Gemini 2.5 Flash" },
                { id: "google/gemini-3.5-flash-lite", name: "Google: Gemini 3.5 Flash Lite" },
                { id: "google/gemini-4-neon", name: "Google: Gemini 4 Neon" }
              ]
            };
          }
          return origSend(msg);
        };

        // Vyber profil OpenRouter Fast (kde je předvyplněný google/gemini-3.5-flash-lite)
        const editBtns = document.querySelectorAll("#profiles-list .btn-secondary");
        editBtns[1].click();

        const panel = document.getElementById("profile-models-panel");
        const toggleBtn = document.getElementById("btn-toggle-models");
        const modelInput = document.getElementById("profile-model");
        const initialHidden = panel.hidden && toggleBtn.hidden;
        const initialValue = modelInput.value;

        // Klikni na Načíst modely
        document.getElementById("btn-load-models").click();
        await new Promise((r) => setTimeout(r, 80));

        const afterLoadOpen = !panel.hidden && getComputedStyle(panel).display !== "none";
        const afterLoadOptionCount = panel.querySelectorAll(".model-picker-option").length;
        const toggleVisible = !toggleBtn.hidden;

        // Vyhledej "gemini neon"
        const searchInput = panel.querySelector(".model-picker-search");
        searchInput.value = "gemini neon";
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        const filteredIds = [...panel.querySelectorAll(".model-picker-option")].map(
          (b) => b.dataset.modelId
        );

        // Vyber google/gemini-4-neon
        panel.querySelector('.model-picker-option[data-model-id="google/gemini-4-neon"]').click();
        const selectedValue = modelInput.value;
        const closedAfterSelect = panel.hidden;

        // Znovu otevři tlačítkem ▾ bez dalšího fetch volání
        toggleBtn.click();
        const reopenedByToggle = !panel.hidden && panel.querySelectorAll(".model-picker-option").length === 4;

        return {
          initialHidden,
          initialValue,
          afterLoadOpen,
          afterLoadOptionCount,
          toggleVisible,
          filteredIds,
          selectedValue,
          closedAfterSelect,
          reopenedByToggle,
          listCalls
        };
      })()`);

      assert.equal(state.initialHidden, true);
      assert.equal(state.initialValue, "google/gemini-3.5-flash-lite");
      assert.equal(state.afterLoadOpen, true);
      assert.equal(
        state.afterLoadOptionCount,
        4,
        "Seznam musí zobrazit všechny modely, nikoli je skrýt podle předvyplněné hodnoty v poli"
      );
      assert.equal(state.toggleVisible, true);
      assert.deepEqual(state.filteredIds, ["google/gemini-4-neon"]);
      assert.equal(state.selectedValue, "google/gemini-4-neon");
      assert.equal(state.closedAfterSelect, true);
      assert.equal(state.reopenedByToggle, true);
      assert.equal(state.listCalls, 1);
      assert.deepEqual(session.getRuntimeErrors(), []);
    });
  }
);
