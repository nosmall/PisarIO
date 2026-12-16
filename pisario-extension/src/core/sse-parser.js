/**
 * Čistý parser odpovědí OpenAI-kompatibilních API (SSE stream i non-stream JSON)
 * a překladač HTTP chyb do srozumitelných českých hlášek.
 */
import { LIMITS } from "./defaults.js";

const STREAM_ERROR_FALLBACK_MSG = "Chyba během streamování z AI serveru.";
const STREAM_TOO_LARGE_MSG = "Odpověď AI serveru překročila maximální povolenou délku.";
const MAX_STREAM_ERROR_MSG_CHARS = 180;
const SSE_LINE_OVERHEAD_CHARS = 4096;

export function extractTextFromJsonPayload(payload) {
  const choice = payload?.choices?.[0];
  if (!choice) {
    return "";
  }
  if (typeof choice.message?.content === "string") {
    return choice.message.content;
  }
  if (Array.isArray(choice.message?.content)) {
    return choice.message.content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  if (typeof choice.text === "string") {
    return choice.text;
  }
  return "";
}

export function extractDeltaFromSseJson(payload) {
  const choice = payload?.choices?.[0];
  if (!choice) {
    return "";
  }
  if (typeof choice.delta?.content === "string") {
    return choice.delta.content;
  }
  if (Array.isArray(choice.delta?.content)) {
    return choice.delta.content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  if (typeof choice.message?.content === "string") {
    return choice.message.content;
  }
  return "";
}

/**
 * Detekuje aktivitu interního uvažování (reasoning/thinking) v SSE nebo JSON odpovědi.
 * Reasoning text se nikdy nepřidává do výstupu uživatele, ale potvrzuje, že model aktivně pracuje.
 */
export function hasReasoningActivity(payload) {
  const choice = payload?.choices?.[0];
  if (!choice) {
    return false;
  }
  const sources = [choice.delta, choice.message];
  for (const src of sources) {
    if (!src || typeof src !== "object") {
      continue;
    }
    if (typeof src.reasoning === "string" && src.reasoning.length > 0) {
      return true;
    }
    if (typeof src.reasoning_content === "string" && src.reasoning_content.length > 0) {
      return true;
    }
    if (Array.isArray(src.reasoning_details) && src.reasoning_details.length > 0) {
      return true;
    }
  }
  return false;
}

export function extractFinishReason(payload) {
  const reason = payload?.choices?.[0]?.finish_reason;
  return typeof reason === "string" ? reason : "";
}

function toNonNegativeInt(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed);
    }
  }
  return null;
}

function toNonNegativeFloat(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

/**
 * Extrahuje skutečně použitý identifikátor modelu z odpovědi API (např. u OpenRouter routerů).
 */
export function extractModelFromPayload(payload) {
  const raw = payload?.model;
  return typeof raw === "string" ? raw.trim().slice(0, 160) : "";
}

/**
 * Extrahuje normalizované metriky tokenů a nákladů (`usage.cost`) z OpenAI/OpenRouter odpovědi.
 * Vrací `null`, pokud chunk neobsahuje žádný platný objekt `usage`.
 */
export function extractUsageFromPayload(payload) {
  const raw = payload?.usage;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const promptTokens = toNonNegativeInt(raw.prompt_tokens ?? raw.input_tokens);
  const completionTokens = toNonNegativeInt(raw.completion_tokens ?? raw.output_tokens);
  const explicitTotal = toNonNegativeInt(raw.total_tokens);
  const totalTokens =
    explicitTotal !== null
      ? explicitTotal
      : promptTokens !== null || completionTokens !== null
        ? (promptTokens ?? 0) + (completionTokens ?? 0)
        : null;

  const reasoningTokens = toNonNegativeInt(
    raw.completion_tokens_details?.reasoning_tokens ??
      raw.output_tokens_details?.reasoning_tokens ??
      raw.reasoning_tokens
  );
  const cachedTokens = toNonNegativeInt(
    raw.prompt_tokens_details?.cached_tokens ??
      raw.input_tokens_details?.cached_tokens ??
      raw.cached_tokens
  );
  const costUsd = toNonNegativeFloat(raw.cost);

  if (
    promptTokens === null &&
    completionTokens === null &&
    totalTokens === null &&
    costUsd === null
  ) {
    return null;
  }

  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    totalTokens: totalTokens ?? 0,
    reasoningTokens: reasoningTokens ?? 0,
    cachedTokens: cachedTokens ?? 0,
    costUsd
  };
}

export async function readErrorSnippet(response) {
  try {
    const raw = await response.text();
    const trimmed = raw.trim().slice(0, 500);
    if (!trimmed) {
      return "";
    }
    try {
      const parsed = JSON.parse(trimmed);
      // `||`: prázdný řetězec z jedné větve nesmí zablokovat fallback na další pole
      const msg =
        (typeof parsed?.error?.message === "string" ? parsed.error.message.trim() : "") ||
        (typeof parsed?.error === "string" ? parsed.error.trim() : "") ||
        (typeof parsed?.message === "string" ? parsed.message.trim() : "") ||
        "";
      return msg.slice(0, 180);
    } catch {
      return trimmed.replace(/\s+/g, " ").slice(0, 140);
    }
  } catch {
    return "";
  }
}

export function mapHttpError(status, snippet, urlInfo) {
  if (status === 401) {
    return "Neplatný nebo chybějící API klíč (401).";
  }
  if (status === 403) {
    return urlInfo?.isLocalOrLan
      ? "Lokální server odmítl požadavek (403 Forbidden – zkontroluj CORS/Origin)."
      : "Přístup zamítnut (403 – zkontroluj API klíč a oprávnění modelu).";
  }
  if (status === 404) {
    return snippet
      ? `Model nebo endpoint nenalezen (404): ${snippet}`
      : "Model nebo endpoint /chat/completions nenalezen (404).";
  }
  if (status === 429) {
    return "Překročen limit požadavků / kreditu (429).";
  }
  if (status >= 500) {
    return `Chyba AI serveru (HTTP ${status}).`;
  }
  return snippet ? `HTTP ${status}: ${snippet}` : `Neočekávaná HTTP chyba ${status}.`;
}

function extractStreamErrorMessage(error) {
  const raw =
    typeof error === "string"
      ? error
      : typeof error?.message === "string"
        ? error.message
        : "";
  return raw.trim().slice(0, MAX_STREAM_ERROR_MSG_CHARS) || STREAM_ERROR_FALLBACK_MSG;
}

/**
 * Čte Server-Sent Events (SSE) stream z /chat/completions.
 * Volá `onFirstToken()` po prvním neprázdném tokenu (včetně reasoning aktivity),
 * `onChunk()` při každém dalším chunku a volitelně `onMeta()` pro diagnostiku.
 * Chybový rámec `data: {"error": ...}` i překročení `maxStreamChars` vždy vyhodí
 * chybu z `createStreamError(message, { code })` (fallback `Error`).
 */
export async function readSseCompletion(
  response,
  {
    onFirstToken,
    onChunk,
    onMeta,
    createStreamError,
    maxStreamChars = LIMITS.MAX_STREAM_CHARS
  } = {}
) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let accumulated = "";
  let gotFirstToken = false;

  const makeError = (msg, code) => {
    if (createStreamError) {
      return createStreamError(msg, code ? { code } : undefined);
    }
    const err = new Error(msg);
    if (code) {
      err.code = code;
    }
    return err;
  };

  const markActivity = () => {
    if (!gotFirstToken) {
      gotFirstToken = true;
      onFirstToken?.();
    } else {
      onChunk?.();
    }
  };

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || !line.startsWith("data:")) {
      return false;
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      return true;
    }
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      // Ignoruj nekompletní nebo nevalidní SSE rámec
      return false;
    }
    if (!parsed || typeof parsed !== "object") {
      return false;
    }
    if (parsed.error) {
      throw makeError(extractStreamErrorMessage(parsed.error));
    }
    const model = extractModelFromPayload(parsed);
    if (model) {
      onMeta?.({ model });
    }
    const usage = extractUsageFromPayload(parsed);
    if (usage) {
      onMeta?.({ usage });
      if (gotFirstToken) {
        onChunk?.();
      }
    }
    const finishReason = extractFinishReason(parsed);
    if (finishReason) {
      onMeta?.({ finishReason });
    }
    if (hasReasoningActivity(parsed)) {
      onMeta?.({ sawReasoning: true });
      markActivity();
    }
    const delta = extractDeltaFromSseJson(parsed);
    if (delta) {
      if (accumulated.length + delta.length > maxStreamChars) {
        throw makeError(STREAM_TOO_LARGE_MSG, "RESPONSE_TOO_LARGE");
      }
      accumulated += delta;
      markActivity();
    }
    return false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      // Jeden nekonečný řádek bez odřádkování nesmí neomezeně růst v paměti
      // (rezerva pro JSON obal a escapování znaků v rámci)
      if (buffer.length > maxStreamChars * 2 + SSE_LINE_OVERHEAD_CHARS) {
        throw makeError(STREAM_TOO_LARGE_MSG, "RESPONSE_TOO_LARGE");
      }
      for (const line of lines) {
        if (processLine(line)) {
          return accumulated;
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (processLine(line)) {
          break;
        }
      }
    }
    return accumulated;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream již mohl být uzavřen
    }
  }
}
