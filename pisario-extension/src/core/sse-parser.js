/**
 * Čistý parser odpovědí OpenAI-kompatibilních API (SSE stream i non-stream JSON)
 * a překladač HTTP chyb do srozumitelných českých hlášek.
 */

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
  if (typeof choice.message?.content === "string") {
    return choice.message.content;
  }
  return "";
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
      const msg =
        parsed?.error?.message ??
        (typeof parsed?.error === "string" ? parsed.error : "") ??
        parsed?.message ??
        "";
      return String(msg).trim().slice(0, 180);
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

/**
 * Čte Server-Sent Events (SSE) stream z /chat/completions.
 * Volá `onFirstToken()` po prvním neprázdném tokenu a `onChunk()` při každém dalším.
 */
export async function readSseCompletion(
  response,
  { onFirstToken, onChunk, createStreamError }
) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let accumulated = "";
  let gotFirstToken = false;

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || !line.startsWith("data:")) {
      return false;
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      return true;
    }
    try {
      const parsed = JSON.parse(data);
      if (parsed?.error) {
        const msg =
          typeof parsed.error === "string"
            ? parsed.error
            : parsed.error.message || "Chyba během streamování z AI serveru.";
        throw createStreamError ? createStreamError(msg) : new Error(msg);
      }
      const delta = extractDeltaFromSseJson(parsed);
      if (delta) {
        accumulated += delta;
        if (!gotFirstToken) {
          gotFirstToken = true;
          onFirstToken?.();
        } else {
          onChunk?.();
        }
      }
    } catch (err) {
      if (err && err.name === "PisarClientError") {
        throw err;
      }
      // Ignoruj nekompletní nebo komentářový SSE rámec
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
