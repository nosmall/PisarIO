# PísařIO v1.4.0 • Průvodce publikací v Google Chrome Web Store

Tento dokument obsahuje finální „copy-paste“ podklady pro všechny záložky **Chrome Web Store Developer Dashboardu** pro vydání **PísařIO v1.4.0**. Texty jsou 100% synchronizované s `pisario-extension/manifest.json`, zdrojovým kódem rozšíření a souborem [PRIVACY.md](../PRIVACY.md).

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

> Totožný s polem `"description"` v `pisario-extension/manifest.json`.

```text
AI korektor gramatiky, stylistiky a překladač s vlastními šablonami. Podporuje lokální modely (Ollama, LM Studio) i OpenRouter.
```

### Podrobný popis (CZ – připraveno k přímému vložení)

```text
PísařIO je rychlý, bezpečný a open-source AI korektor gramatiky, stylistiky a překladač přímo ve vašem prohlížeči. Umožňuje upravovat a překládat text kdekoliv na webu – v e-mailech, formulářích, moderních editorech i na běžných čtecích stránkách – bez nutnosti kopírovat text do externích oken.

HLAVNÍ FUNKCE

• Přímý přepis v textových polích s podporou Ctrl+Z
Opravujte pravopis, stylistiku, tón i strukturu přímo v textových polích (input, textarea) a moderních editorech (Gmail, Slack, LinkedIn, X, Reddit). Úprava se vloží přímo na místo původního textu s možností vrácení jedním krokem Ctrl+Z. Pokud nic neoznačíte, PísařIO umí automaticky zpracovat celé aktivní pole (do 10 000 znaků). Pro Canvas editory (např. Google Docs) nabízí bezpečný schránkový režim.

• Přímý překlad přímo v textu stránky (↩)
Čtete cizojazyčný článek nebo dokumentaci? Přepněte režim na přímý překlad a PísařIO přeloží označený text – včetně víceodstavcových výběrů – přímo na stránce se zachováním základního formátování. Jedním kliknutím na tlačítko ↩ kdykoliv bezeztrátově vrátíte původní text.

• Tažitelná a připínatelná Čtecí bublina (📌)
Když nechcete měnit text stránky, výsledek se zobrazí v kompaktní Čtecí bublině izolované v Shadow DOM. Bublinu můžete myší libovolně přesouvat, připnout na obrazovce ikonou 📌, přepínat v ní šablony akcí nebo výsledek dodatečně nahradit přímo ve stránce.

• Chytrý obousměrný překlad CZ ↔ EN
Vestavěná šablona „Přeložit (CZ ↔ EN)“ automaticky rozpozná jazyk označeného textu: češtinu a slovenštinu přeloží do přirozené rodilé angličtiny, zatímco angličtinu i další cizí jazyky převede do plynulé, gramaticky i stylisticky čisté češtiny se zachováním tónu.

• Vlastní šablony akcí a multi-zkratky s ochranou českého AltGr
Používejte pravé tlačítko myši, výchozí zkratku Alt+Q nebo si nastavte vlastní klávesové zkratky ke každé šabloně – včetně praktických dvojstisků jako Alt+Q+Q nebo Alt+C+C. Chytrý detektor hlídá kolize a plně chrání české znaky psané přes pravý Alt (AltGr).

• 5krokový Průvodce nastavením s živým pískovištěm
Při první instalaci (a kdykoliv později bez ztráty dat) vás přehledný 5krokový průvodce provede obnovou ze zálohy či synchronizace, připojením AI modelů, nastavením šifrované zálohy, úpravou zkratek i okamžitým otestováním v vestavěném pískovišti.

• Více AI profilů a automatický Fallback (Ollama / LM Studio → OpenRouter)
Připojte si zdarma lokální modely přes Ollamu nebo LM Studio (na vlastním PC, v lokální síti nebo přes Tailscale) a nastavte záložní cloudový profil na OpenRouteru. Když lokální server zrovna neběží, PísařIO se automaticky a plynule přepne na zálohu. Citlivé šablony lze uzamknout striktně na lokální profil bez fallbacku.

• Šifrované zálohy AES-256-GCM a volitelný Chrome Sync
Své šablony, profily, zkratky a blacklist můžete volitelně synchronizovat mezi zařízeními přes účet prohlížeče (Chrome Sync) – čitelné API klíče nikdy neopouštějí lokální úložiště. Pro přenos kompletní konfigurace včetně API klíčů slouží šifrovaná záloha (AES-256-GCM + PBKDF2-SHA256 s 600 000 iteracemi) nebo volitelný end-to-end šifrovaný trezor.

MAXIMÁLNÍ SOUKROMÍ (BYOK – BRING YOUR OWN KEY)

• Žádný server autora, žádná telemetrie, žádná analytika ani reklamy.
• Text se zpracovává výhradně v okamžiku vaší ručně spuštěné akce a putuje napřímo z prohlížeče k vámi zvolenému AI poskytovateli (s výchozím příznakem zákazu trénování dat na OpenRouteru).
• Automatická ochrana blokuje pole s hesly, platební údaje i domény přidané na uživatelský Blacklist.
• Zdrojový kód je plně otevřený pod licencí MIT na GitHubu: https://github.com/nosmall/PisarIO
```

### Grafické podklady (`dist/store-assets/`)

Vygenerujte spuštěním `node ./scripts/generate-store-assets.mjs`:

| Soubor v `dist/store-assets/` | Rozměry | Formát | Pole v Chrome Web Store |
| :--- | :--- | :--- | :--- |
| `store-icon-128x128.png` | `128×128 px` | RGBA PNG (`96×96` + `16 px` okraj) | Ikona obchodu (*Store icon*) |
| `01-inline-and-bubble-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #1 |
| `02-profiles-fallback-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #2 |
| `03-templates-shortcuts-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #3 |
| `04-backup-sync-1280x800.png` | `1280×800 px` | 24-bit RGB PNG (bez alfy) | Snímek obrazovky #4 |
| `promo-small-440x280.png` | `440×280 px` | 24-bit RGB PNG (bez alfy) | Malá propagační dlaždice (*Small promo tile*) |

---

## 2. Postupy ochrany soukromí (*Privacy Practices* – EN pro revizory Googlu)

### Single Purpose Description (EN)

```text
PísařIO has a single purpose: AI-assisted grammar proofreading, stylistic rewriting, and bidirectional translation of user-selected text directly inside web pages, forms, and rich-text editors using user-configured OpenAI-compatible AI endpoints (such as local Ollama / LM Studio or the user's own OpenRouter API key).
```

### Permission Justifications (EN – přesně pro 5 oprávnění + `<all_urls>` z `manifest.json`)

> [!IMPORTANT]
> **Nevyplňujte `alarms` ani `clipboardWrite`!**
> Oprávnění `alarms` i `clipboardWrite` v `manifest.json` (v1.4.0) **nejsou obsažena** – Chrome Web Store se na ně nezeptá a v žádosti se neuvádějí.

#### 1. `contextMenus`
```text
Used to add a "PísařIO" submenu to the browser's right-click context menu on editable fields and selected text, allowing users to trigger any configured proofreading, rewriting, or translation template on demand.
```

#### 2. `storage`
```text
Used to persist user configuration locally in chrome.storage.local (AI endpoint profiles, API keys isolated inside the extension's background service worker, action templates, custom shortcuts, domain blacklist, and onboarding state). Optionally, users may enable chrome.storage.sync to synchronize non-sensitive templates, profiles (with plaintext API keys strictly stripped), shortcuts, and blacklist across their Chrome devices, as well as an optional client-side encrypted key vault (PBKDF2-HMAC-SHA256 with 600,000 iterations + AES-256-GCM). No developer-operated servers exist.
```

#### 3. `activeTab`
```text
Used when the user explicitly invokes an action via the keyboard shortcut or context menu to read the selected text (or active editable input) in the currently active tab and insert the AI-processed result or display the draggable Reading Bubble overlay.
```

#### 4. `scripting`
```text
Used as an on-demand fallback to programmatically inject PísařIO's bundled content scripts into already-open tabs (for example immediately after installation or extension reload) when the user explicitly triggers a proofreading or translation action. No remote scripts are ever loaded.
```

#### 5. `declarativeNetRequestWithHostAccess`
```text
Used solely to strip the browser-added Origin header via dynamic session rules strictly scoped with initiatorDomains: [chrome.runtime.id] when the extension's service worker sends requests to the user's self-hosted local, LAN, or Tailscale Ollama server. This allows local Ollama communication to work reliably without forcing users to weaken local CORS security globally (such as setting OLLAMA_ORIGINS="*").
```

#### 6. `Host permissions (<all_urls>)`
```text
Required for two user-initiated capabilities: (1) proofreading, rewriting, and translating selected text on any arbitrary website, email client, or web editor the user chooses to work on, and (2) sending API requests directly from the background service worker to arbitrary user-configured OpenAI-compatible AI endpoints (such as OpenRouter or self-hosted local/LAN/Tailscale Ollama and LM Studio servers). No page content is read or transmitted in the background; password fields (type="password"), payment fields (autocomplete="cc-*"), and domains on the built-in/user domain blacklist are strictly excluded.
```

---

## 3. Využití dat a vzdálený kód (*Data Usage & Remote Code*)

### Vzdálený kód (*Are you using remote code?*)

- **Vybrat volbu:** **`No, I am not using remote code`**
- **Proč:** Veškerý spustitelný JavaScript je lokálně zabalen uvnitř `pisario-webstore-v1.4.0.zip` bez externích knihoven, CDN skriptů či `eval()`. Požadavky na OpenRouter, Ollamu nebo LM Studio jsou čistě datové HTTP/JSON API dotazy (odeslání textu a přijetí textové odpovědi), nikoliv spouštění vzdáleného kódu.

### Využití dat (*Data Usage* – zaškrtávací pole)

PísařIO neprovozuje žádný server autora a nesbírá žádnou telemetrii ani analytiku. Protože však při výslovné akci uživatele odešle označený úsek textu z webové stránky napřímo do uživatelem zvoleného AI endpointu (BYOK), postupujte v sekci **Data usage** takto:

1. **Zaškrtnout pouze:**
   - **`Website content`** *(Obsah webových stránek)* – výhradně text označený uživatelem nebo obsah aktivního textového pole, přenášený jen při ručně vyvolané akci napřímo do AI endpointu zvoleného samotným uživatelem (nikdy na server vývojáře).
2. **Ponechat NEZAŠKRTNUTÉ:**
   - *Personally identifiable information*, *Health information*, *Financial and payment information*, *Authentication information*, *Personal communications*, *Location*, *Web history*, *User activity*.
3. **Povinná prohlášení (*Chrome Web Store Limited Use Certifications*) – zaškrtnout VŠECHNA 3:**
   - `[x]` *I do not sell or transfer user data to third parties, outside of the approved use cases.*
   - `[x]` *I do not use or transfer user data for purposes that are unrelated to the item's single purpose.*
   - `[x]` *I do not use or transfer user data to determine creditworthiness or for lending purposes.*

---

## 4. Pokyny pro kontrolory (*Reviewer / Test Instructions* – EN)

Vložte do pole **Poznámky pro kontrolora / Pokyny k testování** (*Testing instructions*) na kartě Soukromí nebo Distribuce – předejdete tím zbytečnému zamítnutí kvůli chybějícím přihlašovacím údajům:

```text
Architecture Note (BYOK – Bring Your Own Key / Local AI):
PísařIO is a client-side, open-source Bring-Your-Own-Key extension with NO developer account, login wall, or backend server. Users either connect a local OpenAI-compatible server (Ollama at http://127.0.0.1:11434/v1 or LM Studio) or supply their own OpenRouter API key. Therefore, no developer test credentials are required.

30-Second Reviewer Walkthrough:
1. Install the extension. The 5-step Setup Wizard (options.html?wizard=1) opens automatically on first install (and can be reopened anytime via the "Průvodce nastavením" button in the Options header).
2. Without entering any API key, you can immediately inspect all core UI and security features in Options:
   - Tab 1 (AI Profily & Fallback): Local Ollama + fallback OpenRouter profile configuration, timeouts, and data_collection: "deny" toggle.
   - Tab 2 (Šablony akcí): Built-in proofreading and smart bidirectional translation templates (CZ <-> EN), custom shortcuts (Alt+Q, Alt+Q+Q, Alt+C+C), and Reading Bubble vs. In-page inline translation mode.
   - Tab 3 (Soukromí & Blacklist): Pre-populated sensitive domain blacklist and custom domain rules.
   - Tab 4 (Záloha & Synchronizace): AES-256-GCM encrypted backup export/import, optional Chrome Sync (without plaintext API keys), and the About card.
3. Optional Live AI Execution Test:
   - Configure any OpenAI-compatible API endpoint + API key (e.g., OpenRouter) or a local Ollama server (http://127.0.0.1:11434/v1) in Tab 1 (or Wizard Step 2).
   - Run a test directly inside Wizard Step 5 (live sandbox), OR open any standard webpage, select a sentence, and press Alt+Q (or right-click -> "PísařIO" -> choose a template).
   - Observe either direct in-place replacement with Ctrl+Z support (in editable fields), inline webpage translation with the "↩" restore button, or the draggable pinned Reading Bubble ("📌").
4. Security Boundary Verification:
   - Attempting to invoke PísařIO inside a password field (type="password"), credit card field (autocomplete="cc-*"), or a blacklisted domain is blocked automatically.
```

---

## 5. Kontrolní seznam před kliknutím na „Odeslat ke kontrole“

1. **Sestavení a validace balíčku:**
   - Spusťte `node ./scripts/pack-release.mjs` a ověřte existenci `dist/pisario-webstore-v1.4.0.zip`.
   - Zkontrolujte, že archiv obsahuje kořenový `manifest.json` verze `1.4.0` bez pole `"key"`, bez `"alarms"`, bez statického bloku `"declarative_net_request"` a bez složky `_metadata/`.
2. **Grafické podklady:**
   - Spusťte `node ./scripts/generate-store-assets.mjs` a ověřte všech 6 souborů v `dist/store-assets/`:
     - `store-icon-128x128.png`
     - `01-inline-and-bubble-1280x800.png`
     - `02-profiles-fallback-1280x800.png`
     - `03-templates-shortcuts-1280x800.png`
     - `04-backup-sync-1280x800.png`
     - `promo-small-440x280.png`
3. **Veřejná dostupnost Zásad ochrany soukromí:**
   - Ověřte, že odkaz `https://github.com/nosmall/PisarIO/blob/HEAD/PRIVACY.md` je veřejně přístupný (HTTP 200) a obsahuje aktuální verzi v1.4.0 bez zmínky o `alarms` a `api.github.com`.
4. **Nahrání a vyplnění v Chrome Web Store Developer Dashboardu:**
   - **Balíček:** nahrát `dist/pisario-webstore-v1.4.0.zip`.
   - **Záznam v obchodě:** vložit krátký popis (127 znaků), podrobný popis, kategorii `Produktivita → Nástroje`, jazyk `Čeština`, odkazy a nahrát všech 6 PNG souborů z `dist/store-assets/`.
   - **Postupy ochrany soukromí:** vložit *Single purpose*, přesných 5 oprávnění + `<all_urls>`, vybrat *Remote code = No*, nastavit *Data usage* (`Website content` + 3× *Limited Use*), vložit *Privacy Policy URL* a *Testing instructions* (sekce 4).
5. **Finální kontrola a odeslání:**
   - Zkontrolovat, že na všech záložkách svítí zelené zaškrtnutí bez varování, a kliknout na **Odeslat ke kontrole** (*Submit for review*).
