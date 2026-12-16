# Zásady ochrany soukromí / Privacy Policy • PísařIO

*Poslední aktualizace / Last updated: 2026-12-16 (v1.12.2)*

---

## Česky (CZ)

**PísařIO** je bezplatné, open-source rozšíření pro webové prohlížeče založené na Chromiu ([zdrojový kód na GitHubu](https://github.com/nosmall/PisarIO)). Ochrana soukromí je základním principem jeho návrhu (architektura BYOK – *Bring Your Own Key* / lokální AI):

1. **Žádný server autora, žádná telemetrie ani síťové dotazy na pozadí:**
   Autor rozšíření neprovozuje žádný backendový server a neshromažďuje, neukládá ani neprodává žádná osobní či provozní data uživatelů. Rozšíření neobsahuje žádné sledovací skripty, analytiku, reklamy ani vlastní aktualizátor na pozadí (aktualizace spravuje přímo Google Chrome Web Store).
2. **Zpracování textu výhradně na pokyn uživatele (AI profily i Rychlý překlad bez AI):**
   PísařIO nikdy nečte ani neodesílá obsah stránek automaticky na pozadí. Text označený uživatelem (nebo obsah aktivního textového pole) je přečten a zpracován **výhradně v okamžiku**, kdy uživatel ručně spustí akci (klávesovou zkratkou, z kontextového menu nebo kliknutím na šablonu v plovoucí výběrové pilulce):
   - **AI šablony (BYOK / lokální AI):** Všechny 3 předpřipravené AI profily (Gemini 3.8 Flash, Gemini 3.5 Flash Lite na `openrouter.ai` a Lokální Ollama na `127.0.0.1`) jsou po čisté instalaci vypnuté a mají výchozí příznak `provider.data_collection: "deny"` (u OpenRouter profilů také výchozí `reasoning.effort: "none"` pro nízkou latenci a 70–90 % úsporu nákladů u thinking modelů). Zvolený text putuje napřímo z prohlížeče až na endpoint výslovně aktivovaný a nakonfigurovaný samotným uživatelem.
   - **Šablony typu Rychlý překlad (bez AI profilu):**
     - **Vestavěný lokální překladač Chromu (`Translator` / `LanguageDetector` API):** Běží 100% lokálně a offline přímo na zařízení uvnitř prohlížeče Chrome bez jakéhokoliv odesílání dat ven.
     - **Google Translate Web (`translate.googleapis.com`):** Použije se **pouze** tehdy, když uživatel výslovně spustí ne-AI překladovou šablonu nastavenou na *Google Translate Web* nebo automatický záložní režim (*Auto* fallback při nedostupnosti lokálního překladače Chromu pro daný prohlížeč či jazykový pár). Odesílá se výhradně označený text napřímo z prohlížeče bez cookies (`credentials: "omit"`), bez telemetrie a bez serverů autora. Uživatelé vyžadující striktní provoz zcela bez cloudu mohou zvolit režim *Chrome lokální (100% offline)* nebo lokální profil Ollama / LM Studio bez fallbacku.
3. **Ochrana citlivých polí a domén:**
   Pole s hesly (`type="password"`), platební pole (`autocomplete="cc-*"`) a domény na výchozím či uživatelském Blacklistu (např. správci hesel a citlivé služby) jsou automaticky a striktně blokovány.
4. **Ukládání konfigurace, API klíčů a volitelná synchronizace:**
   - Profily, nastavení a uživatelem zadané API klíče jsou uloženy lokálně v prohlížeči (`chrome.storage.local`) a API klíče jsou izolovány v servisním procesu rozšíření – nikdy nejsou přístupné skriptům navštívených webových stránek.
   - Lokální statistiky využití AI (záložka **AI Statistiky**) ukládají výhradně v `chrome.storage.local` agregované počty tokenů, ceny z API, latenci a názvy profilů/modelů/šablon – nikdy neukládají samotné zpracovávané texty, prompty ani adresy navštívených webů, a nikdy se nesynchronizují do cloudu. Dokud zůstává výchozí měna USD, rozšíření žádné kurzy nestahuje; pouze pokud uživatel v záložce **AI Statistiky** volitelně přepne zobrazení nákladů na CZK nebo EUR, prohlížeč maximálně 1× denně při otevření statistik stáhne veřejný kurzovní lístek ČNB (`api.cnb.cz` / `www.cnb.cz`) bez odesílání jakýchkoliv uživatelských dat či cookies.
   - Volitelná synchronizace přes účet prohlížeče (`chrome.storage.sync`) přenáší pouze šablony, klávesové zkratky, profily **bez čitelných API klíčů** a blacklist.
   - Pokud uživatel využije volitelný šifrovaný export zálohy nebo end-to-end šifrovaný trezor klíčů v Sync, data jsou před uložením lokálně zašifrována heslem uživatele přes Web Crypto API (`PBKDF2-HMAC-SHA256` s 600 000 iteracemi + `AES-256-GCM`).
5. **Žádný vzdálený spustitelný kód:**
   Veškerý JavaScript je zabalen přímo uvnitř balíčku rozšíření. Síťová komunikace s uživatelem zvoleným AI serverem (případně s `translate.googleapis.com` při ručním spuštění ne-AI překladové šablony s online zdrojem) slouží výhradně pro výměnu textových dat (JSON API), nikdy pro stahování ani spouštění vzdáleného kódu.

### Přehled oprávnění v `manifest.json`
- `contextMenus`: Přidává nabídku **PísařIO** do kontextového menu pravého tlačítka pro spuštění šablon nad označeným textem nebo aktivním polem.
- `storage`: Ukládá lokální konfiguraci a API klíče (`chrome.storage.local`) a volitelnou synchronizaci šablon/profilů bez čitelných klíčů (`chrome.storage.sync`), včetně volitelného klientsky šifrovaného trezoru (`AES-256-GCM`).
- `activeTab`: Umožňuje při ručním spuštění akce přečíst označený text v aktivní kartě a vložit výsledek nebo zobrazit Čtecí bublinu.
- `scripting`: Slouží jako záložní vložení vlastních lokálních skriptů rozšíření do již otevřených karet při prvním spuštění akce (např. ihned po instalaci).
- `declarativeNetRequestWithHostAccess`: Dynamicky odstraňuje hlavičku `Origin` striktně jen u požadavků iniciovaných samotným rozšířením (`initiatorDomains: [chrome.runtime.id]`) směrem k lokálnímu, LAN nebo Tailscale serveru Ollama, aby uživatel nemusel globálně oslabovat CORS zabezpečení.
- `host_permissions` (`<all_urls>`): Nezbytné pro uživatelem spouštěnou korekturu a překlad na libovolném webu a pro přímé spojení se zvoleným AI endpointem (OpenRouter nebo lokální/LAN Ollama / LM Studio), případně s `translate.googleapis.com` při ručním spuštění ne-AI překladové šablony s online překladem.

---

## English (EN) • Chrome Web Store Compliance Summary

**PísařIO** is a free, open-source browser extension ([source code on GitHub](https://github.com/nosmall/PisarIO)) built on a Bring-Your-Own-Key (BYOK) / local-AI architecture with zero telemetry, zero background tracking, and no developer-operated servers.

- **No Developer Servers & Zero Telemetry:** PísařIO collects **no personal data, browsing history, analytics, or telemetry**. The developer operates no backend servers and receives no user data. Extension updates are handled natively by the Chrome Web Store with zero background update requests.
- **User-Initiated Requests Only (AI Profiles & Non-AI Quick Translate):** Web page content is never read or transmitted in the background. Selected text (or the active editable input) is read and processed **solely** when the user explicitly triggers an action via a keyboard shortcut, context menu item, or the optional floating selection pill:
  - **AI Templates (BYOK / Local AI):** All 3 pre-configured AI profiles (Gemini 3.8 Flash, Gemini 3.5 Flash Lite on OpenRouter, and Local Ollama) start disabled by default with `provider.data_collection: "deny"` enabled by default (and `reasoning.effort: "none"` on OpenRouter profiles for low latency and 70–90% cost savings on thinking models). Selected text is sent directly from the user's browser only to the OpenAI-compatible AI endpoint explicitly enabled and configured by the user.
  - **Non-AI Translation Templates (*Quick Translate*):**
    - **Chrome Built-in Local Translator (`Translator` / `LanguageDetector` API):** Runs 100% on-device and offline inside Chrome with zero external data transfer.
    - **Google Translate Web (`translate.googleapis.com`):** Used **only** when the user explicitly triggers a non-AI translation template configured for Google Translate Web or Auto fallback (when Chrome's local translator is unavailable for the browser or language pair). It sends only the selected text directly from the browser without cookies (`credentials: "omit"`), telemetry, or developer servers. Users who require strict zero-cloud operation can select the *Chrome local (100% offline)* engine or a local Ollama / LM Studio profile without fallback.
- **Sensitive Input & Domain Protection:** Password fields (`type="password"`), payment card inputs (`autocomplete="cc-*"`), and domains listed in the built-in or user-defined Domain Blacklist are strictly excluded from processing.
- **API Keys, Local Usage Stats, Encrypted Backups & Optional Sync:** Profiles, API keys, and optional local AI usage counters (token counts, API-reported costs, latency, and profile/model/template labels – never user text or visited website URLs) are stored locally in `chrome.storage.local` and isolated inside the background Service Worker; web page scripts cannot access them. Plaintext API keys and local usage statistics are never written to `chrome.storage.sync` or unencrypted exports. While the default USD currency remains selected, the extension fetches no exchange rates; only if the user optionally switches cost display in the **AI Statistics** tab to CZK or EUR does the browser fetch the public Czech National Bank (CNB) daily exchange rate list (`api.cnb.cz` / `www.cnb.cz`) at most once per day when opening statistics, without sending any user data or cookies. Optional encrypted backups and sync vaults use client-side end-to-end encryption (`PBKDF2-HMAC-SHA256` with 600,000 iterations + `AES-256-GCM`).
- **No Remote Code:** All executable JavaScript is bundled inside the extension package. Network calls to user-configured AI endpoints (and, when explicitly triggered by a non-AI translation template with online fallback, to `translate.googleapis.com`) strictly exchange JSON text payloads and never load or execute remote code.

### Permission Justifications
- `contextMenus`: Adds the **PísařIO** submenu when right-clicking selected text or editable fields so users can invoke any configured proofreading or translation template.
- `storage`: Persists profiles, templates, shortcuts, blacklist, and API keys locally in `chrome.storage.local`, and supports optional `chrome.storage.sync` for templates/profiles without plaintext API keys plus an optional client-side `AES-256-GCM` encrypted key vault.
- `activeTab`: Reads the selected text or active editable field in the currently active tab only when explicitly invoked by the user, and applies the AI result or displays the Reading Bubble overlay.
- `scripting`: Injects the extension's bundled content scripts on demand into already-open tabs when a user explicitly invokes an action (for example immediately after installation or reload).
- `declarativeNetRequestWithHostAccess`: Dynamically strips the `Origin` header strictly for requests initiated by the extension itself (`initiatorDomains: [chrome.runtime.id]`) toward the user's local, LAN, or Tailscale Ollama server so users do not need to weaken local CORS security globally.
- `host_permissions` (`<all_urls>`): Required to perform user-initiated proofreading and translation on any website the user visits and to connect directly to user-configured AI endpoints (OpenRouter or self-hosted local/LAN/Tailscale Ollama and LM Studio servers) or `translate.googleapis.com` when the user explicitly triggers a non-AI translation template configured for online Google Translate / Auto fallback, strictly constrained by the domain blacklist and automatic exclusion of password/payment fields.
