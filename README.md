# PísařIO • Chrome Extension (v1.12.2)

**PísařIO** je lehké, open-source a bezpečné rozšíření pro prohlížeče založené na Chromiu (Google Chrome, Edge, Brave, Vivaldi) postavené na **Manifest V3** zcela bez externích runtime závislostí a bundlerů. Umožňuje okamžitou korekturu gramatiky, stylistickou úpravu a obousměrný překlad textu přímo ve formulářích, moderních editorech (`contenteditable`) i na statických webových stránkách pomocí lokální **Ollamy / LM Studia** s automatickým **Fallback řetězcem** na **OpenRouter**.

- **Repozitář:** [https://github.com/nosmall/PisarIO](https://github.com/nosmall/PisarIO)
- **Licence:** [MIT](./LICENSE) | **Soukromí:** [PRIVACY.md](./PRIVACY.md) | **Chrome Web Store podklady:** [docs/CHROME_WEB_STORE.md](./docs/CHROME_WEB_STORE.md)

---

## Klíčové vlastnosti

- **Průvodce nastavením (5 kroků):** Při první instalaci (i kdykoliv později přes tlačítko *Průvodce nastavením* v hlavičce Nastavení bez ztráty dat) provede obnovou ze Sync/zálohy, připojením lokální AI a záložního OpenRouteru, nastavením šablon a zkratek, okamžitým ověřením v **živém pískovišti** a finální synchronizací či stažením kompletní šifrované zálohy.
- **Rychlý překlad bez AI (v1.8+):** Šablony typu **Rychlý překlad (bez AI profilu)** fungují okamžitě po instalaci bez nastavování Ollamy či OpenRouter klíče – včetně výchozí aktivní šablony **Přeložit CZ ↔ EN (bez AI)** (doplnitelné jedním klikem i přes *+ Doplnit šablony*). Kombinují **vestavěný lokální překladač Chromu (100% offline na zařízení)** a automatický záložní zdroj **Google Translate Web** – s možností vynutit čistě offline režim, nebo přímo online Google Translate, a rychlým odkazem *Google ↗* v Čtecí bublině.
- **Plovoucí výběrová pilulka (v1.7+):** Po označení textu na stránce i v textových polích se pod koncem výběru zobrazí malá vektorová SVG ikona PísařIO. Jedním klikem rozbalí seznam aktivních šablon (včetně výchozí `★` a zkratek) při plném zachování výběru i fokusu editoru. Podporuje 4 režimy zobrazení (*Všude*, *Pouze v textových polích*, *Pouze u statického textu*, *Vypnuto*) a rychlé skrytí na konkrétním webu přímo z patičky pilulky (kontextové menu i klávesové zkratky fungují dál).
- **Čistá sada 5 výchozích šablon (v1.9+):** Po čisté instalaci je připravena přehledná sada 5 šablon (3 aktivní + 2 volitelné vypnuté v Nastavení):
  - *Aktivní (3):* **Psaní – úprava a doplnění** (`★` výchozí pro `Alt+Q`, 3-režimový prompt pro korekturu, doplnění konceptu i provedení autorského pokynu, formát Rich Text), **Přeložit CZ ↔ EN (bez AI)** (okamžitý překlad bez AI profilu) a **Přeložit CZ ↔ EN (AI)** (chytrý obousměrný AI překlad se zachováním tónu a odstavců).
  - *Volitelné (2, vypnuté ve výchozím menu):* **Zpřehlednit a naformátovat** (Rich Text) a **Zkrátit a shrnout**.
- **Kontextové menu, `Alt+Q` i vlastní multi-zkratky (`Alt+Q+Q`, `Alt+C+C`):** Pravé tlačítko myši (`PísařIO -> [Šablony]`), výchozí zkratka `Alt+Q` (`★`) a neomezené vlastní zkratky u libovolné šablony – včetně dvojstisku jako **`Alt+Q+Q`** nebo **`Alt+C+C`** (2× stisk do 450 ms) s ochranou českého **`AltGr`** a hlídáním kolizí.
- **Volba formátu výstupu (Čistý text / Rich Text / Markdown):** Globálně i pro každou šablonu lze zvolit čistý text, formátovaný **Rich Text** (nadpisy, tučné písmo, seznamy, inline kód a odkazy pro Gmail i moderní editory s automatickým převodem na čistý text bez hvězdiček v běžných polích) nebo standardní **Markdown**.
- **Kompaktní tažitelná Čtecí bublina (`📌`) a přímý překlad ve stránce (`↩`):**
  - Jednořádková kompaktní **Čtecí bublina** izolovaná v Shadow DOM, kterou lze myší přesouvat, plynule roztahovat za pravý dolní roh (dvojklikem obnovit výchozí velikost) a připnout (`📌`), s přepínačem šablon i volbou *Nahradit na stránce*.
  - Volitelný režim **přímého překladu přímo v textu stránky** (včetně víceodstavcových výběrů) nahradí označený text přímo v DOMu se zachováním inline formátování a jedním kliknutím nabídne bezeztrátové **vrácení originálu (`↩`)**.
- **5 kontextových režimů:** Přímý přepis v `input`/`textarea` a `contenteditable` (Gmail, Slack, LinkedIn, X, Reddit) s jedním krokem `Ctrl+Z`, automatický výběr celého pole při prázdném označení (do 10 000 znaků), schránkový fallback pro Canvas editory (Google Docs) a práce se statickým textem na webu.
- **Více AI profilů + dvoustupňový Fallback:** Automatické přepnutí na záložní profil při nedostupnosti lokálního/LAN/Tailscale serveru (`connectTimeoutMs` -> `firstByteTimeoutMs`), s možností uzamknout citlivou šablonu striktně na lokální profil bez fallbacku.
- **Řízení skrytého uvažování modelu (v1.11+):** U každého AI profilu lze nastavit úroveň uvažování (`reasoningEffort`: `none`, `minimal`, `low`, `medium`, `high`, `default`). Na OpenRouteru je výchozí `none`, což u thinking modelů (např. Gemini 3.x) zajišťuje nízkou latenci a 70–90 % úsporu nákladů za skryté reasoning tokeny (s automatickým fallbackem, pokud model parametr odmítne).
- **Lokální AI Statistiky & Náklady (v1.6+):** Samostatná záložka **AI Statistiky** v Nastavení počítá spotřebované tokeny (vstup, výstup, reasoning, cache), přesné náklady v USD přímo z API odpovědí (např. `usage.cost` na OpenRouteru) a průměrnou odezvu. Podporuje volitelný přepočet nákladů na **CZK** a **EUR** podle denního kurzu ČNB (`api.cnb.cz` / `www.cnb.cz`, stahuje se lokálně nejvýše 1× denně jen při volbě CZK/EUR ve Statistikách nebo v Nerd stats; při výchozí volbě USD bez dotazu na ČNB), volitelné zobrazení kompaktních **Nerd stats přímo na stránce (v1.10+)** (cena ve zvolené měně, tokeny a odezva v Čtecí bublině, inline mini-liště a krátkém oznámení; ve výchozím stavu vypnuto), filtrování podle období, profilu, modelu, šablony i poskytovatele, export do CSV/JSON a zůstává 100% lokální v `chrome.storage.local` bez ukládání textů či navštívených webů.
- **Šifrované zálohy (`AES-256-GCM`) & volitelný Chrome Sync:**
  - Čitelné API klíče nikdy neopouštějí `chrome.storage.local`. Volitelná synchronizace přes `chrome.storage.sync` (GZIP, chunkování, SHA-256 integrita) automaticky přenáší šablony, zkratky, profily bez klíčů a blacklist mezi zařízeními.
  - Pro přenos kompletní konfigurace včetně API klíčů slouží **šifrovaná záloha** (`pisario-backup-encrypted.json`) nebo volitelný **E2E šifrovaný trezor v Sync** (`PBKDF2-HMAC-SHA256` s 600 000 iteracemi + `AES-256-GCM`).
- **Maximální soukromí a minimální oprávnění (v1.4+):**
  - Žádný server autora, žádná telemetrie ani skryté sledování. Jediné síťové cíle jsou: zvolené AI endpointy (`/chat/completions`, `/models`), Google Translate Web (`translate.googleapis.com`, bez cookies) u šablon „bez AI“ s online překladem a veřejný kurz ČNB (`api.cnb.cz` / `www.cnb.cz`, max. 1× denně, jen při CZK/EUR ve Statistikách nebo Nerd stats). Pouze **5 nezbytných oprávnění** (`storage`, `contextMenus`, `activeTab`, `scripting`, `declarativeNetRequestWithHostAccess`) + `<all_urls>`, automatická ochrana hesel, platebních polí a uživatelský Blacklist domén.

---

## Instalace

### Varianta A – Google Chrome Web Store (doporučeno, instalace na 1 kliknutí)

Rozšíření je oficiálně publikováno v [**Google Chrome Web Store**](https://chromewebstore.google.com/detail/idammmmeojiggfgmgankoanmkklcobip):
- Instalace na 1 kliknutí bez nutnosti zapínat režim pro vývojáře.
- **Plně automatické aktualizace** spravované přímo prohlížečem (bez vlastního aktualizátoru či externích skriptů).
- Produkční balíček ověřený kontrolou Google Chrome Web Store.

> **Poznámka k verzi:** Pokud v Chrome Web Store zrovna probíhá schvalování aktualizace na nejnovější vydání `v1.12.2`, můžeš si nejnovější verzi kdykoliv nainstalovat okamžitě přes Variantu B níže.

### Varianta B – Ruční instalace z GitHub Releases (okamžitá nejnovější verze / Edge, Brave, Vivaldi)

Funguje v prohlížečích **Google Chrome, Microsoft Edge, Brave, Vivaldi** a dalších založených na Chromiu (zabere méně než minutu):

1. Stáhni poslední vydání: [**`pisario-github-v1.12.2.zip`**](https://github.com/nosmall/PisarIO/releases/download/v1.12.2/pisario-github-v1.12.2.zip) (všechna vydání a kontrolní součty `SHA256SUMS.txt` najdeš na [GitHub Releases](https://github.com/nosmall/PisarIO/releases)).
2. Rozbal ZIP archiv do stálé složky na disku (vznikne podsložka `pisario-extension` – po instalaci ji nemaž, prohlížeč z ní rozšíření načítá).
3. V prohlížeči otevři adresu `chrome://extensions` (případně `edge://extensions`, `brave://extensions` nebo `vivaldi://extensions`) a vpravo nahoře zapni **Režim pro vývojáře** (*Developer mode*).
4. Klikni na **Načíst rozbalené** (*Load unpacked*) a vyber rozbalenou složku **`pisario-extension`**. Po instalaci se automaticky otevře 5krokový Průvodce nastavením (rychlý překlad CZ ↔ EN bez AI funguje okamžitě).

> **Tip pro budoucí aktualizaci:** Stáhni nový ZIP, přepiš obsah své složky `pisario-extension` a na stránce `chrome://extensions` klikni u PísařIO na ikonu obnovení `↻`. Díky stabilnímu Extension ID (veřejný klíč v `manifest.json`) zůstanou všechna tvá nastavení, šablony i klíče beze ztráty zachovány.

### Varianta C – Lokální vývoj a testování (`git clone`)

Projekt nevyžaduje žádné `npm install` ani externí runtime závislosti (stačí **Node.js 20+** a lokální Chrome/Chromium pro CDP testy a generování grafiky):

```bash
git clone https://github.com/nosmall/PisarIO.git
cd PisarIO
```

1. V prohlížeči otevři `chrome://extensions`, zapni **Režim pro vývojáře** a přes **Načíst rozbalené** (*Load unpacked*) načti podsložku `pisario-extension`.
2. Spuštění kompletní testovací sady, sestavení release ZIP balíčků a vygenerování grafických podkladů pro Chrome Web Store:

```powershell
# Spuštění všech unit, kryptografických, balicích a živých Chrome CDP testů
node --test ./tests/*.test.mjs

# Sestavení ZIP balíčků do složky dist/ (Chrome Web Store ZIP + GitHub Release ZIP + SHA256SUMS.txt)
node ./scripts/pack-release.mjs

# Vygenerování grafických podkladů pro Chrome Web Store do složky dist/store-assets/
node ./scripts/generate-store-assets.mjs
```

Výstupy skriptů ve složce `dist/` (ignorována v Gitu):
- `dist/pisario-webstore-v1.12.2.zip` – produkční balíček pro **Google Chrome Web Store** (kořenový `manifest.json` automaticky bez pole `"key"` a bez `_metadata/`).
- `dist/pisario-github-v1.12.2.zip` + `dist/SHA256SUMS.txt` – přílohy pro **GitHub Release** (`v1.12.2`) se stabilním vývojářským `"key"`.
- `dist/store-assets/` – ikona obchodu `store-icon-128x128.png` (`96×96` + `16 px` průhledný okraj), 5× snímky obrazovky `1280×800`, malá propagační dlaždice `promo-small-440x280.png` a marquee poutač `promo-marquee-1400x560.png` ve striktním 24-bit RGB PNG formátu bez alfa kanálu.

---

## Rychlé nastavení AI profilů (3 výchozí profily)

Po čisté instalaci jsou předpřipraveny **3 AI profily** – všechny ve výchozím stavu **vypnuté** a s ochranou soukromí **`data_collection: deny` zapnutou jako výchozí**:

1. **OpenRouter – `Gemini 3.8 Flash (Chytrý)` a `Gemini 3.5 Flash Lite (Rychlý)`:**
   Vlož svůj API klíč z OpenRouteru do jednoho OpenRouter profilu (v Nastavení nebo v Průvodci nastavením) a ulož. PísařIO klíč automaticky propíše do obou OpenRouter profilů, oba profily aktivuje (s `data_collection: deny` a výchozím `reasoningEffort: "none"` pro nízkou latenci a 70–90 % úsporu nákladů) a naváže šablonu *Psaní – úprava a doplnění* na Chytrý profil a *Přeložit CZ ↔ EN (AI)* na Rychlý profil.
2. **Lokální, LAN nebo Tailscale Ollama / LM Studio (`Lokální Ollama`):**
   Spusť Ollamu (`ollama serve`), stáhni model (např. `ollama pull gemma3:12b`), v **Průvodci nastavením** vyber lokální předvolbu a zkontroluj adresu `http://127.0.0.1:11434/v1` (nebo svou LAN/Tailscale adresu), klikni na **Načíst modely** a **Otestovat spojení**. Relační (session) DNR pravidla automaticky ošetří CORS striktně pro požadavky rozšíření (`initiatorDomains: [chrome.runtime.id]`) bez nutnosti globálně nastavovat `OLLAMA_ORIGINS="*"`. Při vypnutém lokálním serveru se PísařIO umí plynule přepnout na záložní OpenRouter profil.
