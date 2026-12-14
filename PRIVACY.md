# Zásady ochrany soukromí / Privacy Policy • PísařIO

*Poslední aktualizace / Last updated: 2026-12-14*

---

## Česky (CZ)

**PísařIO** je open-source rozšíření pro webové prohlížeče založené na Chromiu ([zdrojový kód na GitHubu](https://github.com/nosmall/pisario)). Ochrana soukromí je základním principem jeho návrhu:

1. **Žádný server autora, žádná telemetrie ani analytika:**
   Autor rozšíření neprovozuje žádný backendový server a neshromažďuje, neukládá ani neprodává žádná osobní či provozní data uživatelů. Rozšíření neobsahuje žádné sledovací skripty, analytiku ani reklamy.
2. **Zpracování textu výhradně na pokyn uživatele:**
   PísařIO nikdy nečte ani neodesílá obsah stránek na pozadí. Text označený uživatelem (nebo obsah aktivního textového pole) je zpracován **výhradně v okamžiku**, kdy uživatel aktivně spustí akci (klávesovou zkratkou nebo z kontextového menu), a je odeslán přímo na AI server nastavený samotným uživatelem (např. lokální Ollama na `127.0.0.1` nebo vlastní účet uživatele na `openrouter.ai` s výchozím příznakem `data_collection: "deny"`).
3. **Ochrana citlivých polí a domén:**
   Pole s hesly (`type="password"`), platební pole (`autocomplete="cc-*"`) a domény na uživatelském Blacklistu (ve výchozím stavu např. správci hesel) jsou automaticky blokovány.
4. **Ukládání konfigurace a API klíčů:**
   - API klíče zadané uživatelem jsou uloženy výhradně lokálně v prohlížeči (`chrome.storage.local`) a nikdy nejsou přístupné skriptům webových stránek.
   - Volitelná synchronizace přes účet prohlížeče (`chrome.storage.sync`) přenáší pouze šablony, profily **bez čitelných API klíčů** a blacklist. Pokud uživatel využije volitelný trezor klíčů nebo šifrovaný export zálohy, data jsou před uložením lokálně zašifrována heslem uživatele pomocí Web Crypto API (`PBKDF2-HMAC-SHA256` 600 000 iterací + `AES-256-GCM`).
5. **Kontrola aktualizací (pouze u rozbalené GitHub verze):**
   U instalací mimo Chrome Web Store může rozšíření 1× denně provést anonymní dotaz `GET` na veřejné GitHub Releases API (`api.github.com/repos/nosmall/pisario/releases/latest`) za účelem zjištění nové verze. Dotaz neobsahuje žádná uživatelská data a lze jej v Nastavení kdykoliv vypnout. U instalací z Chrome Web Store je tato kontrola trvale neaktivní.

---

## English (EN) • Chrome Web Store Compliance Summary

**PísařIO** is a free, open-source browser extension ([source code on GitHub](https://github.com/nosmall/pisario)) with zero telemetry and no developer-operated servers.

- **Data Collection:** PísařIO collects **no personal data, browsing history, analytics, or telemetry**. The developer has no servers that receive user data.
- **User-Initiated AI Requests Only:** Web page text is read and transmitted **only** when the user explicitly triggers an action via a keyboard shortcut or context menu item. The selected text is sent directly from the user's browser to the OpenAI-compatible AI endpoint configured by the user (such as a local Ollama server at `127.0.0.1` or the user's own OpenRouter account with `provider.data_collection: "deny"` enabled by default).
- **Sensitive Input Protection:** Password fields (`type="password"`), payment card inputs (`autocomplete="cc-*"`), and domains listed in the user's Domain Blacklist are strictly excluded from processing.
- **API Keys & Sync:** API keys are stored locally in `chrome.storage.local` and isolated inside the background Service Worker. Plaintext API keys are never written to `chrome.storage.sync` or unencrypted exports. Optional backups and sync vaults use client-side end-to-end encryption (`PBKDF2-HMAC-SHA256` with 600,000 iterations + `AES-256-GCM`).

### Permission Justifications
- `activeTab`, `scripting`, and `<all_urls>`: Required so the user can proofread, rewrite, or translate selected text in editors and web pages on any site they visit, and to connect to user-configured self-hosted/LAN AI endpoints.
- `storage`: Stores user templates, AI endpoint profiles, shortcuts, and optional browser sync chunks.
- `contextMenus`: Adds the PísařIO action menu when right-clicking selected text or editable fields.
- `declarativeNetRequestWithHostAccess`: Strips the `Origin` header strictly for requests initiated by the extension itself (`initiatorDomains: [chrome.runtime.id]`) toward the user's local/LAN Ollama server so users do not need to weaken local CORS security globally.
- `alarms`: Schedules periodic local maintenance/update checks without keeping the Manifest V3 Service Worker awake.
