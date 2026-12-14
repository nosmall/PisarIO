/**
 * Čistá doménová logika pro Blacklist domén, validaci Base URL,
 * detekci lokálních/LAN serverů a generování dynamických DNR pravidel.
 */
import { DNR_MAX_DYNAMIC_RULES, DNR_RULE_ID_BASE } from "./defaults.js";

const RESTRICTED_SCHEMES = new Set([
  "chrome:",
  "edge:",
  "brave:",
  "vivaldi:",
  "opera:",
  "about:",
  "chrome-extension:",
  "moz-extension:",
  "devtools:",
  "view-source:",
  "data:",
  "javascript:",
  "blob:"
]);

const RESTRICTED_WEBSTORE_PREFIXES = [
  "https://chrome.google.com/webstore",
  "https://chromewebstore.google.com",
  "https://microsoftedge.microsoft.com/addons"
];

const LOCAL_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".lan",
  ".home",
  ".home.arpa",
  ".internal",
  ".ts.net"
];

const DEFAULT_LOCAL_DNR_FILTERS = [
  "|http://127.0.0.1^",
  "|http://localhost^",
  "|http://[::1]^"
];

export function normalizeDomainPattern(raw) {
  let value = String(raw ?? "").trim().toLowerCase();
  if (!value) {
    return "";
  }

  let hasWildcard = false;
  if (value.startsWith("*.")) {
    hasWildcard = true;
    value = value.slice(2);
  }

  // Pokud uživatel vloží celou URL (např. https://ib.banka.cz/login), extrahuj čistý host
  if (value.includes("://")) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch {
      return "";
    }
  } else {
    value = value.split(/[/?#]/)[0];
    // Odstraň port (mimo IPv6 v hranatých závorkách)
    if (!value.startsWith("[")) {
      value = value.split(":")[0];
    }
  }

  value = value.replace(/^\.+|\.+$/g, "");
  if (!value || /\s/.test(value)) {
    return "";
  }

  return hasWildcard ? `*.${value}` : value;
}

export function extractHostname(urlOrHostname) {
  const input = String(urlOrHostname ?? "").trim();
  if (!input) {
    return "";
  }
  if (input.includes("://")) {
    try {
      return new URL(input).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  return normalizeDomainPattern(input).replace(/^\*\./, "");
}

/**
 * Vrátí true, pokud URL nebo hostname spadá pod libovolný záznam v blacklistu.
 * Podporuje `*.domena.cz` i základní zápis `domena.cz` (včetně subdomén).
 */
export function isUrlBlacklisted(urlOrHostname, blacklist) {
  if (!Array.isArray(blacklist) || blacklist.length === 0) {
    return false;
  }

  const hostname = extractHostname(urlOrHostname);
  if (!hostname) {
    return false;
  }

  for (const entry of blacklist) {
    const pattern = normalizeDomainPattern(entry);
    if (!pattern) {
      continue;
    }
    const baseDomain = pattern.startsWith("*.") ? pattern.slice(2) : pattern;
    if (hostname === baseDomain || hostname.endsWith(`.${baseDomain}`)) {
      return true;
    }
  }

  return false;
}

export function isRestrictedBrowserUrl(url) {
  const raw = String(url ?? "").trim();
  if (!raw) {
    return true;
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return true;
  }

  if (RESTRICTED_SCHEMES.has(parsed.protocol)) {
    return true;
  }

  const normalizedHref = parsed.href.toLowerCase();
  return RESTRICTED_WEBSTORE_PREFIXES.some((prefix) =>
    normalizedHref.startsWith(prefix)
  );
}

export function parseIpv4(host) {
  const parts = String(host ?? "").split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number(part);
    if (num < 0 || num > 255) {
      return null;
    }
    octets.push(num);
  }
  return octets;
}

function stripIpv6Brackets(host) {
  const clean = String(host ?? "").trim().toLowerCase();
  return clean.startsWith("[") && clean.endsWith("]")
    ? clean.slice(1, -1)
    : clean;
}

const CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "fd00:ec2::254",
  // IPv4-mapped IPv6 v hex i tečkové notaci (::ffff:169.254.169.254 / ::ffff:a9fe:a9fe)
  "::ffff:169.254.169.254",
  "::ffff:a9fe:a9fe",
  "0:0:0:0:0:ffff:a9fe:a9fe"
]);

export function isCloudMetadataHost(host) {
  const bare = stripIpv6Brackets(host);
  if (!bare) {
    return false;
  }

  return CLOUD_METADATA_HOSTS.has(bare);
}

export function isLoopbackHost(host) {
  const bare = stripIpv6Brackets(host);
  if (bare === "localhost" || bare.endsWith(".localhost") || bare === "::1") {
    return true;
  }
  const ipv4 = parseIpv4(bare);
  return ipv4 !== null && ipv4[0] === 127;
}

export function isLocalOrLanHost(host) {
  const bare = stripIpv6Brackets(host);
  if (!bare) {
    return false;
  }

  if (isLoopbackHost(bare)) {
    return true;
  }

  if (LOCAL_HOST_SUFFIXES.some((suffix) => bare.endsWith(suffix))) {
    return true;
  }

  // Jednoslovný lokální hostname bez tečky (např. http://ollama-server:11434)
  if (!bare.includes(".") && !bare.includes(":")) {
    return true;
  }

  const ipv4 = parseIpv4(bare);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale / CGNAT 100.64.0.0/10
    return false;
  }

  // IPv6 ULA (fc00::/7) a link-local (fe80::/10)
  if (bare.includes(":")) {
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(bare) || /^fe[89ab][0-9a-f]:/i.test(bare)) {
      return true;
    }
  }

  return false;
}

export function isOpenRouterUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl ?? "").trim()).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

/**
 * Zvaliduje a normalizuje Base URL AI profilu.
 * Odmítá nebezpečná schémata, přihlašovací údaje v URL i cloudové metadata adresy.
 */
export function validateProfileBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Vyplň prosím Base URL." };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Neplatný formát URL (použij např. http://127.0.0.1:11434/v1)."
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Povoleny jsou pouze protokoly http:// a https://."
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "URL nesmí obsahovat přihlašovací údaje (user:pass@host)."
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isCloudMetadataHost(hostname)) {
    return {
      ok: false,
      error: "Přístup na cloudovou metadata adresu je z bezpečnostních důvodů blokován."
    };
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl = `${parsed.origin}${pathname}`;
  const localOrLan = isLocalOrLanHost(hostname);
  const loopback = isLoopbackHost(hostname);

  return {
    ok: true,
    normalizedUrl,
    origin: parsed.origin,
    hostname,
    protocol: parsed.protocol,
    isLoopback: loopback,
    isLocalOrLan: localOrLan,
    isOpenRouter: isOpenRouterUrl(normalizedUrl),
    isInsecureRemoteHttp: parsed.protocol === "http:" && !localOrLan
  };
}

/**
 * Vygeneruje dynamická pravidla Chrome declarativeNetRequest, která odstraňují
 * hlavičku Origin VÝHRADNĚ pro požadavky iniciované tímto rozšířením (initiatorDomains)
 * směřující na localhost a nakonfigurované lokální/LAN AI servery.
 */
export function buildOriginStripDnrRules(profiles, extensionId) {
  const extId = String(extensionId ?? "").trim();
  if (!extId) {
    return [];
  }

  const urlFilters = new Set(DEFAULT_LOCAL_DNR_FILTERS);

  if (Array.isArray(profiles)) {
    for (const profile of profiles) {
      if (!profile?.baseUrl) {
        continue;
      }
      const check = validateProfileBaseUrl(profile.baseUrl);
      if (check.ok && check.isLocalOrLan) {
        urlFilters.add(`|${check.origin}^`);
      }
    }
  }

  const rules = [];
  let nextId = DNR_RULE_ID_BASE;
  for (const urlFilter of urlFilters) {
    if (rules.length >= DNR_MAX_DYNAMIC_RULES) {
      break;
    }
    rules.push({
      id: nextId,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          {
            header: "origin",
            operation: "remove"
          }
        ]
      },
      condition: {
        urlFilter,
        initiatorDomains: [extId],
        resourceTypes: ["xmlhttprequest", "other"]
      }
    });
    nextId += 1;
  }

  return rules;
}
