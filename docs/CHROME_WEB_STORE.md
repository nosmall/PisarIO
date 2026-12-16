# PísařIO v1.12.2 • Průvodce aktualizací a publikací v Google Chrome Web Store

Tento dokument obsahuje finální „copy-paste“ podklady pro všechny záložky **Chrome Web Store Developer Dashboardu** pro aktualizaci publikovaného rozšíření **PísařIO (`v1.4.0` → `v1.12.2`)**. Texty jsou 100% synchronizované s `pisario-extension/manifest.json`, zdrojovým kódem rozšíření a souborem [PRIVACY.md](../PRIVACY.md).

- **ID položky v Chrome Web Store:** `idammmmeojiggfgmgankoanmkklcobip`
- **Veřejný odkaz v obchodě:** [https://chromewebstore.google.com/detail/idammmmeojiggfgmgankoanmkklcobip](https://chromewebstore.google.com/detail/idammmmeojiggfgmgankoanmkklcobip)
- **Developer Dashboard:** [https://chrome.google.com/webstore/devconsole](https://chrome.google.com/webstore/devconsole)
- **Balíček k nahrání:** `dist/pisario-webstore-v1.12.2.zip`

---

## 1. Záznam v obchodě (*Store Listing* – CZ)

### Základní údaje

| Pole v Developer Dashboardu | Hodnota k vložení |
| :--- | :--- |
| **Název** | `PísařIO` |
| **Kategorie** | `Produktivita` → `Nástroje` (*Productivity → Tools*) |
| **Primární jazyk** | `Čeština` |
| **Adresa URL domovské stránky** | `https://github.com/nosmall/PisarIO` |
| **Adresa URL podpory** | `https://github.com/nosmall/PisarIO/issues` |
| **Adresa URL zásad ochrany soukromí** | `https://github.com/nosmall/PisarIO/blob/HEAD/PRIVACY.md` |

### Krátký popis / Souhrn (přesně 127 znaků z limitu 132 znaků)

> Totožný s polem `"description"` v `pisario-extension/manifest.json` (Chrome Web Store jej přebírá z balíčku).

```text
AI korektor gramatiky, stylistiky a překladač s vlastními šablonami. Podporuje lokální modely (Ollama, LM Studio) i OpenRouter.
```

### Podrobný popis (CZ – připraveno k přímému vložení)

```text
PísařIO je rychlý, bezpečný a open-source AI korektor gramatiky, stylistiky a překladač přímo ve vašem prohlížeči. Umožňuje upravovat, formátovat a překládat text kdekoliv na webu – v e-mailech, formulářích, moderních editorech i na běžných čtecích stránkách – bez nutnosti kopírovat text do externích oken.

HLAVNÍ FUNKCE

• Přímý přepis v textových polích s podporou Ctrl+Z a volbou formátu (Rich Text / Markdown / Čistý text)
Opravujte pravopis, stylistiku, tón i strukturu přímo v textových polích (input, textarea) a moderních editorech (Gmail, Slack, LinkedIn, X, Reddit). Úprava se vloží přímo na místo původního textu s možností vrácení jedním krokem Ctrl+Z. Pokud nic neoznačíte, PísařIO umí automaticky zpracovat celé aktivní pole (do 10 000 znaků). Pro každou šablonu i globálně lze zvolit čistý text, formátovaný Rich Text (nadpisy, tučné písmo, seznamy pro Gmail a moderní editory s automatickým převodem na čistý text v obyčejných polích) nebo Markdown. Pro Canvas editory (např. Google Docs) nabízí bezpečný schránkový režim.

• Plovoucí výběrová pilulka při označení textu
Po označení textu na stránce nebo v textovém poli se nenápadně zobrazí malá ikona PísařIO. Jedním kliknutím rozbalí seznam aktivních šablon (včetně výchozí ★ a klávesových zkratek) při plném zachování výběru i fokusu editoru. Podporuje 4 režimy zobrazení (všude, pouze v polích, pouze u statického textu, vypnuto) i rychlé skrytí na konkrétní doméně.

• Přímý překlad přímo v textu stránky (↩)
Čtete cizojazyčný článek nebo dokumentaci? Přepněte režim na přímý překlad a PísařIO přeloží označený text – včetně víceodstavcových výběrů – přímo na stránce se zachováním základního formátování. Jedním kliknutím na tlačítko ↩ kdykoliv bezeztrátově vrátíte původní text.

• Tažitelná, roztahovatelná a připínatelná Čtecí bublina (📌)
Když nechcete měnit text stránky, výsledek se zobrazí v kompaktní Čtecí bublině izolované v Shadow DOM. Bublinu můžete myší přesouvat, plynule měnit její velikost tažením za pravý dolní roh (dvojklikem obnovíte výchozí velikost), připnout na obrazovce ikonou 📌, přepínat v ní šablony akcí, otevřít překlad na webu přes „Google ↗“ nebo výsledek dodatečně nahradit přímo ve stránce.

• Rychlý překlad bez AI a čistá sada 5 výchozích šablon
Po instalaci máte ihned připraveny 3 aktivní šablony (další 2 – „Zpřehlednit a naformátovat“ a „Zkrátit a shrnout“ – lze kdykoliv zapnout v Nastavení):
- „Psaní – úprava a doplnění“ (výchozí Alt+Q, formát Rich Text): chytrý 3-režimový asistent automaticky rozpozná, zda chcete hotový text opravit, hrubý koncept rozepsat nebo provést pokyn v hranatých závorkách.
- „Přeložit CZ ↔ EN (bez AI)“: funguje okamžitě po instalaci bez Ollamy či API klíče – přednostně využívá vestavěný lokální překladač Chromu (100% offline na zařízení) s automatickou zálohou Google Translate Web a rychlým odkazem „Google ↗“.
- „Přeložit CZ ↔ EN (AI)“: automaticky rozpozná jazyk a přeloží češtinu/slovenštinu do přirozené angličtiny nebo cizí jazyky do plynulé češtiny se zachováním tónu a odstavců.

• Vlastní šablony akcí a multi-zkratky s ochranou českého AltGr
Používejte plovoucí pilulku, pravé tlačítko myši, výchozí zkratku Alt+Q nebo si nastavte vlastní klávesové zkratky ke každé šabloně – včetně praktických dvojstisků jako Alt+Q+Q nebo Alt+C+C. Chytrý detektor hlídá kolize a plně chrání české znaky psané přes pravý Alt (AltGr).

• 3 předpřipravené AI profily, řízení uvažování (Reasoning Effort) a automatický Fallback
Rozšíření obsahuje 3 výchozí AI profily – Gemini 3.8 Flash (Chytrý), Gemini 3.5 Flash Lite (Rychlý) a Lokální Ollama – všechny po instalaci bezpečně vypnuté, s výchozím zákazem sběru dat (data_collection: deny) a u OpenRouter profilů s výchozím vypnutým skrytým uvažováním (reasoningEffort: none) pro nízkou latenci a 70–90 % úsporu nákladů u thinking modelů (úroveň lze u každého profilu změnit). Po vložení vlastního OpenRouter API klíče se oba OpenRouter profily automaticky aktivují; lokální Ollamu nebo LM Studio (PC / LAN / Tailscale) lze kdykoliv zapnout jako primární či záložní profil bez nutnosti globálně oslabovat CORS. Citlivé šablony lze uzamknout striktně na lokální profil bez fallbacku.

• Lokální AI Statistiky, náklady v CZK / EUR / USD (kurz ČNB) a Nerd stats
Samostatná záložka AI Statistiky v Nastavení přehledně sleduje spotřebu tokenů (vstup, výstup, cache, reasoning), přesné náklady z API a průměrnou odezvu podle modelu, profilu i šablony. Podporuje přepočet do CZK a EUR dle oficiálního denního kurzu ČNB (api.cnb.cz / www.cnb.cz, stahuje se nejvýše 1× denně jen při volbě CZK/EUR ve Statistikách nebo Nerd stats; při výchozí měně USD bez dotazu na ČNB), export do CSV/JSON a volitelné zobrazení kompaktních Nerd stats (cena, tokeny, odezva) přímo v Čtecí bublině a mini-liště. Statistiky jsou 100% lokální – nikdy neukládají samotné texty ani navštívené weby.

• 5krokový Průvodce nastavením s živým pískovištěm, šifrované zálohy AES-256-GCM a Chrome Sync
Při první instalaci (a kdykoliv později bez ztráty dat) vás přehledný 5krokový průvodce provede obnovou ze zálohy či synchronizace, připojením AI modelů, úpravou šablon a otestováním v živém pískovišti. Šablony, profily, zkratky a blacklist lze volitelně synchronizovat přes Chrome Sync (čitelné API klíče nikdy neopouštějí lokální úložiště). Pro přenos kompletní konfigurace včetně klíčů slouží šifrovaná záloha (AES-256-GCM + PBKDF2-SHA256 s 600 000 iteracemi) nebo volitelný end-to-end šifrovaný trezor.

MAXIMÁLNÍ SOUKROMÍ (BYOK – BRING YOUR OWN KEY)

• Žádný server autora, žádná telemetrie, žádná analytika ani reklamy.
• Jediné síťové cíle jsou: vámi zvolené AI endpointy (/chat/completions, /models – s výchozím zákazem trénování dat na OpenRouteru), Google Translate Web (translate.googleapis.com, bez cookies) pouze při ručním spuštění ne-AI překladové šablony s online režimem, a veřejný kurz ČNB (api.cnb.cz / www.cnb.cz, max. 1× denně, bez cookies) pouze při přepnutí na CZK/EUR ve Statistikách nebo Nerd stats. Text se zpracovává výhradně v okamžiku vaší ručně spuštěné akce; u ne-AI překladu lze zvolit i čistě lokální režim v Chromu (100% offline).
• Automatická ochrana blokuje pole s hesly, platební údaje i domény přidané na uživatelský Blacklist.
• Zdrojový kód je plně otevřený pod licencí MIT na GitHubu: https://github.com/nosmall/PisarIO
```

### Grafické podklady (`dist/store-assets/`)

Vygenerujte spuštěním `node ./scripts/generate-store-assets.mjs` (celkem **7 souborů**: ikona + maximální sada 5 snímků obrazovky + malá propagační dlaždice):

| Soubor v `dist/store-assets/` | Rozměry | Formát | Pole v Chrome Web Store |
| :--- | :--- | :--- | :--- |
| `store-icon-128x128.png` | `128×128 px` | RGBA PNG (`96×96` + `16 px` okraj) | Ikona obchodu (*Store icon*) |
| `01-inline-and-bubble-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #1 (Přímý překlad, Nerd stats, offline bublina s `Google ↗`) |
| `02-profiles-fallback-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #2 (AI Profily, Fallback, Reasoning Effort & ZDR) |
| `03-templates-shortcuts-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #3 (Šablony, Rychlý překlad bez AI, Pilulka & Multi-zkratky) |
| `04-ai-stats-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #4 (AI Statistiky, kurz ČNB v CZK, Nerd stats & rozpad modelů) |
| `05-backup-sync-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #5 (Chrome Sync, E2E trezor, AES-256-GCM záloha & v1.12.2) |
| `promo-small-440x280.png` | `440×280 px` | 24-bit RGB PNG (bez alfy) | Malá propagační dlaždice (*Small promo tile*) |

---

## 2. Postupy ochrany soukromí (*Privacy Practices* – EN pro revizory Googlu)

### Single Purpose Description (EN)

```text
PísařIO has a single purpose: AI-assisted grammar proofreading, stylistic rewriting, and bidirectional translation of user-selected text directly inside web pages, forms, and rich-text editors using user-configured OpenAI-compatible AI endpoints (such as local Ollama / LM Studio or the user's own OpenRouter API key) or optional zero-config quick translation (Chrome's built-in on-device Translator API with optional Google Translate Web fallback).
```

### Permission Justifications (EN – přesně pro 5 oprávnění + `<all_urls>` z `manifest.json`)

> [!IMPORTANT]
> **Oprávnění se oproti schválené v1.4.0 nezměnila!**
> V `manifest.json` (v1.12.2) zůstává přesně stejná minimální sada 5 oprávnění + `<all_urls>` (žádné `alarms` ani `clipboardWrite`).

#### 1. `contextMenus`
```text
Used to add a "PísařIO" submenu to the browser's right-click context menu on editable fields and selected text, allowing users to trigger any configured proofreading, rewriting, or translation template on demand.
```

#### 2. `storage`
```text
Used to persist user configuration locally in chrome.storage.local (AI endpoint profiles, API keys isolated inside the extension's background service worker, action templates, custom shortcuts, domain blacklist, local-only usage counters, and onboarding state). Optionally, users may enable chrome.storage.sync to synchronize non-sensitive templates, profiles (with plaintext API keys strictly stripped), shortcuts, and blacklist across their Chrome devices, as well as an optional client-side encrypted key vault (PBKDF2-HMAC-SHA256 with 600,000 iterations + AES-256-GCM). No developer-operated servers exist.
```

#### 3. `activeTab`
```text
Used when the user explicitly invokes an action via the keyboard shortcut, context menu, or optional floating selection pill to read the selected text (or active editable input) in the currently active tab and insert the processed result or display the draggable, resizable Reading Bubble overlay.
```

#### 4. `scripting`
```text
Used as an on-demand fallback to programmatically inject PísařIO's bundled content scripts into already-open tabs (for example immediately after installation or extension update/reload) when the user explicitly triggers a proofreading or translation action. No remote scripts are ever loaded.
```

#### 5. `declarativeNetRequestWithHostAccess`
```text
Used solely to strip the browser-added Origin header via DNR session rules (chrome.declarativeNetRequest.updateSessionRules, cleared automatically when the browser closes) strictly scoped with initiatorDomains: [chrome.runtime.id] when the extension's service worker sends requests to the user's active self-hosted local, LAN, or Tailscale Ollama server. This allows local Ollama communication to work reliably without forcing users to weaken local CORS security globally (such as setting OLLAMA_ORIGINS="*").
```

#### 6. `Host permissions (<all_urls>)`
```text
Required for user-initiated capabilities: (1) proofreading, rewriting, and translating selected text on any arbitrary website, email client, or web editor the user chooses to work on, (2) sending API requests (/chat/completions, /models) directly from the background service worker to arbitrary user-configured OpenAI-compatible AI endpoints (such as OpenRouter or self-hosted local/LAN/Tailscale Ollama and LM Studio servers), (3) sending selected text without cookies (credentials: "omit") to translate.googleapis.com solely when the user explicitly triggers a non-AI translation template configured for Google Translate Web / Auto fallback, and (4) optionally fetching the public daily Czech National Bank exchange rate list (api.cnb.cz / www.cnb.cz, credentials: "omit", at most once per day) only if the user switches cost display from default USD to CZK or EUR in AI Statistics or enables on-page Nerd stats with CZK/EUR. No page content is read or transmitted in the background; password fields (type="password"), payment fields (autocomplete="cc-*"), and domains on the built-in/user domain blacklist are strictly excluded.
```

---

## 3. Využití dat a vzdálený kód (*Data Usage & Remote Code*)

### Vzdálený kód (*Are you using remote code?*)

- **Vybrat volbu:** **`No, I am not using remote code`**
- **Proč:** Veškerý spustitelný JavaScript je lokálně zabalen uvnitř `pisario-webstore-v1.12.2.zip` bez externích knihoven, CDN skriptů či `eval()`. Síťové dotazy na zvolené AI endpointy (`/chat/completions`, `/models` na OpenRouteru, Ollamě, LM Studiu), `translate.googleapis.com` (pouze při ručním spuštění ne-AI překladové šablony s online překladem) nebo na veřejný kurzovní lístek ČNB (`api.cnb.cz` / `www.cnb.cz`, max. 1× denně, pouze při přepnutí měny na CZK/EUR ve Statistikách nebo Nerd stats) jsou čistě datové HTTP/JSON/TXT dotazy, nikoliv stahování či spouštění vzdáleného kódu.

### Využití dat (*Data Usage* – zaškrtávací pole)

PísařIO neprovozuje žádný server autora a nesbírá žádnou telemetrii ani analytiku. Protože však při výslovné akci uživatele odešle označený úsek textu z webové stránky napřímo do uživatelem zvoleného AI endpointu (BYOK) – případně do `translate.googleapis.com` bez cookies při ručním spuštění ne-AI překladové šablony s online zdrojem – ponechte v sekci **Data usage** nastaveno:

1. **Zaškrtnout pouze:**
   - **`Website content`** *(Obsah webových stránek)* – výhradně text označený uživatelem nebo obsah aktivního textového pole, přenášený jen při ručně vyvolané akci napřímo do AI endpointu zvoleného samotným uživatelem či do Google Translate Web při ne-AI online překladu (nikdy na server vývojáře).
2. **Ponechat NEZAŠKRTNUTÉ:**
   - *Personally identifiable information*, *Health information*, *Financial and payment information*, *Authentication information*, *Personal communications*, *Location*, *Web history*, *User activity*.
3. **Povinná prohlášení (*Chrome Web Store Limited Use Certifications*) – zaškrtnout VŠECHNA 3:**
   - `[x]` *I do not sell or transfer user data to third parties, outside of the approved use cases.*
   - `[x]` *I do not use or transfer user data for purposes that are unrelated to the item's single purpose.*
   - `[x]` *I do not use or transfer user data to determine creditworthiness or for lending purposes.*

---

## 4. Pokyny pro kontrolory (*Reviewer / Test Instructions* – EN)

Vložte do pole **Poznámky pro kontrolora / Pokyny k testování** (*Testing instructions*) – shrnuje i hlavní novinky v aktualizaci `v1.4.0 → v1.12.2`:

```text
Update Note (v1.4.0 -> v1.12.2) & Architecture (BYOK / Local AI + Zero-Config Quick Translate):
Permissions in manifest.json remain unchanged from the approved v1.4.0 release (storage, contextMenus, activeTab, scripting, declarativeNetRequestWithHostAccess + <all_urls>).
PísařIO is a client-side, open-source Bring-Your-Own-Key extension with NO developer account, login wall, or backend server. On fresh install, all 3 default AI profiles (Gemini 3.8 Flash, Gemini 3.5 Flash Lite on OpenRouter, and Local Ollama) start disabled with data_collection: "deny" enabled by default (and reasoningEffort: "none" on OpenRouter profiles for low latency and 70-90% cost savings on thinking models). Users either connect a local OpenAI-compatible server (Ollama at http://127.0.0.1:11434/v1 or LM Studio) or supply their own OpenRouter API key. PísařIO also includes a zero-config non-AI translation template ("Přeložit CZ ↔ EN (bez AI)") powered by Chrome's built-in on-device Translator API with optional Google Translate Web (translate.googleapis.com, credentials: "omit") fallback. Therefore, no developer test credentials are required.

30-Second Reviewer Walkthrough:
1. Install or update the extension. The 5-step Setup Wizard (options.html?wizard=1) opens automatically on first install (and can be reopened anytime via "Průvodce nastavením" in the Options header).
2. Immediate Zero-Config Live Test (No API Key Needed):
   - Open any standard webpage, select an English or Czech sentence, and trigger "Přeložit CZ ↔ EN (bez AI)" via the floating Selection Pill, right-click -> "PísařIO", or Wizard Step 4 live sandbox.
   - Observe the draggable, corner-resizable, pinnable Reading Bubble ("📌") with the quick "Google ↗" link, or in-page replacement with the "↩" restore button.
3. Inspect all 5 Options tabs without entering any API key:
   - Tab 1 (AI Profily & Fallback): 3 pre-configured profiles (Gemini 3.8 Flash, Gemini 3.5 Flash Lite, Local Ollama – disabled by default, data_collection: "deny", per-profile reasoningEffort defaulting to "none" on OpenRouter).
   - Tab 2 (Šablony akcí): Clean set of 5 default templates (3 active, 2 optional disabled), Rich Text / Markdown / Plain output format selector, floating Selection Pill mode, and custom multi-tap shortcuts (Alt+Q, Alt+Q+Q, Alt+C+C).
   - Tab 3 (AI Statistiky): Local-only usage and cost analytics stored strictly in chrome.storage.local (no texts or URLs saved), optional CZK/EUR currency conversion via public CNB daily exchange rates (api.cnb.cz / www.cnb.cz, credentials: "omit", at most once per day, fetched only if switched from default USD in AI Statistics or when on-page Nerd stats are enabled with CZK/EUR), and optional on-page Nerd stats toggle (disabled by default).
   - Tab 4 (Soukromí & Blacklist): Pre-populated sensitive domain blacklist and per-domain hidden list for the floating Selection Pill.
   - Tab 5 (Záloha & Synchronizace): AES-256-GCM encrypted backup export/import, optional Chrome Sync (without plaintext API keys), and the About card (v1.12.2).
4. Optional Live AI Execution Test:
   - Configure any OpenAI-compatible API endpoint + API key (e.g., OpenRouter) or a local Ollama server (http://127.0.0.1:11434/v1) in Tab 1 (or Wizard Step 2), then run any AI template in Wizard Step 4 or on a webpage (Alt+Q).
5. Security Boundary Verification:
   - Attempting to invoke PísařIO inside a password field (type="password"), credit card field (autocomplete="cc-*"), or a blacklisted domain is blocked automatically.
```

---

## 5. Rychlý postup aktualizace v Chrome Web Store (`v1.4.0` → `v1.12.2`)

1. **Otevřít položku v Developer Dashboardu:**
   - Přejdi do [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) a otevři publikovanou položku **PísařIO** (`idammmmeojiggfgmgankoanmkklcobip`).
2. **Záložka „Balíček“ (*Package*):**
   - Klikni na **Nahrát nový balíček** (*Upload new package*) a vyber soubor **`dist/pisario-webstore-v1.12.2.zip`**.
   - Ověř, že Dashboard rozpoznal verzi **`1.12.2`** bez varování (žádné `"key"`, žádná nová oprávnění).
3. **Záložka „Záznam v obchodě“ (*Store listing*):**
   - **Podrobný popis:** nahraď starý text z `v1.4.0` novým textem ze **sekce 1** výše.
   - **Snímky obrazovky (Screenshots):** smaž staré 4 snímky z `v1.4.0` a nahraj všech **5 nových snímků** z `dist/store-assets/`:
     1. `01-inline-and-bubble-1280x800.png`
     2. `02-profiles-fallback-1280x800.png`
     3. `03-templates-shortcuts-1280x800.png`
     4. `04-ai-stats-1280x800.png`
     5. `05-backup-sync-1280x800.png`
   - **Malá propagační dlaždice (*Small promo tile*):** nahraď novým `dist/store-assets/promo-small-440x280.png` (*Store icon* `store-icon-128x128.png` je stejná, není nutné měnit).
4. **Záložka „Postupy ochrany soukromí“ (*Privacy practices*):**
   - Zaktualizuj texty pro **Single purpose**, zdůvodnění oprávnění (`storage`, `activeTab`, `scripting`, `<all_urls>`) a **Testing instructions** ze **sekcí 2 a 4** výše (obsahují Rychlý překlad bez AI i volitelné načtení kurzu ČNB).
   - Ověř, že *Remote code = No*, *Data usage = Website content*, všechna 3 prohlášení *Limited Use* jsou zaškrtnutá a *Privacy Policy URL* směřuje na `https://github.com/nosmall/PisarIO/blob/HEAD/PRIVACY.md` (už obsahuje v1.12.2).
5. **Uložit a odeslat ke kontrole:**
   - Klikni na **Uložit koncept** (*Save draft*), zkontroluj zelené fajfky u všech záložek a klikni na **Odeslat ke kontrole** (*Submit for review*).
   - Poznámka: Protože oprávnění zůstávají beze změny oproti schválené `v1.4.0`, aktualizace obvykle projde výrazně rychleji než první schválení a stávajícím uživatelům se aktualizuje automaticky.
