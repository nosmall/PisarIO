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

function stripTrailingDots(host) {
  return String(host ?? "").replace(/\.+$/, "");
}

export function extractHostname(urlOrHostname) {
  const input = String(urlOrHostname ?? "").trim();
  if (!input) {
    return "";
  }
  if (input.includes("://")) {
    try {
      // Koncová tečka FQDN ("bank.cz.") je stejný host a nesmí obejít blacklist
      return stripTrailingDots(new URL(input).hostname.toLowerCase());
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
  const clean = stripTrailingDots(String(host ?? "").trim().toLowerCase());
  return clean.startsWith("[") && clean.endsWith("]")
    ? clean.slice(1, -1)
    : clean;
}

const CLOUD_METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "fd00:ec2::254"
]);

const IPV6_HEXTET_RE = /^[0-9a-f]{1,4}$/;
const AWS_IPV6_METADATA_HEXTETS = Object.freeze([0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254]);

/**
 * Rozloží IPv6 adresu (bez závorek) na 8 čísel 0-65535, včetně zkráceného zápisu
 * "::" a vložené IPv4 v tečkové notaci ("::ffff:169.254.169.254"). Neplatný vstup vrací null.
 */
function parseIpv6Hextets(host) {
  const value = String(host ?? "").split("%")[0];
  if (!value.includes(":")) {
    return null;
  }
  const halves = value.split("::");
  if (halves.length > 2) {
    return null;
  }
  const toHextets = (part) => {
    if (!part) {
      return [];
    }
    const out = [];
    const groups = part.split(":");
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i];
      if (i === groups.length - 1 && group.includes(".")) {
        const ipv4 = parseIpv4(group);
        if (!ipv4) {
          return null;
        }
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else if (IPV6_HEXTET_RE.test(group)) {
        out.push(parseInt(group, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = toHextets(halves[0]);
  const tail = halves.length === 2 ? toHextets(halves[1]) : [];
  if (!head || !tail) {
    return null;
  }
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - head.length - tail.length;
  if (missing < 1) {
    return null;
  }
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isBlockedMetadataIpv4(octets) {
  if (!octets) {
    return false;
  }
  const [a, b, c, d] = octets;
  // Link-local 169.254.0.0/16 (AWS/GCP/Azure/ECS metadata endpointy)
  if (a === 169 && b === 254) {
    return true;
  }
  // 0.0.0.0 se v mnoha OS směruje na lokální stroj
  return a === 0 && b === 0 && c === 0 && d === 0;
}

export function isCloudMetadataHost(host) {
  const bare = stripIpv6Brackets(host);
  if (!bare) {
    return false;
  }

  if (CLOUD_METADATA_HOSTS.has(bare)) {
    return true;
  }

  const ipv4 = parseIpv4(bare);
  if (ipv4) {
    return isBlockedMetadataIpv4(ipv4);
  }

  const hextets = parseIpv6Hextets(bare);
  if (!hextets) {
    return false;
  }
  if (AWS_IPV6_METADATA_HEXTETS.every((h, i) => hextets[i] === h)) {
    return true; // AWS IPv6 metadata (fd00:ec2::254) v libovolném zápisu
  }
  const firstFiveZero = hextets.slice(0, 5).every((h) => h === 0);
  // "::" (nespecifikovaná adresa) a IPv4-mapped/IPv4-compatible (::ffff:a.b.c.d, ::a.b.c.d)
  if (firstFiveZero && (hextets[5] === 0xffff || hextets[5] === 0)) {
    const embedded = [
      hextets[6] >> 8,
      hextets[6] & 0xff,
      hextets[7] >> 8,
      hextets[7] & 0xff
    ];
    return isBlockedMetadataIpv4(embedded);
  }
  return false;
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
    const host = stripTrailingDots(
      new URL(String(rawUrl ?? "").trim()).hostname.toLowerCase()
    );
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

  const hostname = stripTrailingDots(parsed.hostname.toLowerCase());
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
