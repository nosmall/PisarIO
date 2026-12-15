# PísařIO • Chrome Extension (v1.7.3)

**PísařIO** je lehké, open-source a bezpečné rozšíření pro prohlížeče založené na Chromiu (Google Chrome, Edge, Brave, Vivaldi) postavené na **Manifest V3** zcela bez externích runtime závislostí a bundlerů. Umožňuje okamžitou korekturu gramatiky, stylistickou úpravu a obousměrný překlad textu přímo ve formulářích, moderních editorech (`contenteditable`) i na statických webových stránkách pomocí lokální **Ollamy / LM Studia** s automatickým **Fallback řetězcem** na **OpenRouter**.

- **Repozitář:** [https://github.com/nosmall/PisarIO](https://github.com/nosmall/PisarIO)
- **Licence:** [MIT](./LICENSE) | **Soukromí:** [PRIVACY.md](./PRIVACY.md) | **Chrome Web Store podklady:** [docs/CHROME_WEB_STORE.md](./docs/CHROME_WEB_STORE.md)

---

## Klíčové vlastnosti

- **Průvodce nastavením (5 kroků):** Při první instalaci (i kdykoliv později přes tlačítko *Průvodce nastavením* v hlavičce Nastavení bez ztráty dat) provede obnovou ze Sync/zálohy, připojením lokální AI a záložního OpenRouteru, vytvořením šifrované zálohy, nastavením zkratek a okamžitým ověřením v **živém pískovišti**.
- **Plovoucí výběrová pilulka (v1.7+):** Po označení textu na stránce i v textových polích se pod koncem výběru zobrazí malá vektorová SVG ikona PísařIO. Jedním kliknutím rozbalí seznam aktivních šablon (včetně výchozí `★` a zkratek) při plném zachování výběru i fokusu editoru. Podporuje 4 režimy zobrazení (*Všude*, *Pouze v textových polích*, *Pouze u statického textu*, *Vypnuto*) a rychlé skrytí na konkrétním webu přímo z patičky pilulky (kontextové menu i klávesové zkratky fungují dál).
- **Kontextové menu, `Alt+Q` i vlastní multi-zkratky (`Alt+Q+Q`, `Alt+C+C`):** Pravé tlačítko myši (`PísařIO -> [Šablony]`), výchozí zkratka `Alt+Q` (`★`) a neomezené vlastní zkratky u libovolné šablony – včetně dvojstisku jako **`Alt+Q+Q`** nebo **`Alt+C+C`** (2× stisk do 450 ms) s ochranou českého **`AltGr`** a hlídáním kolizí.
- **Chytrý překlad `Přeložit (CZ ↔ EN)`:** Vestavěná šablona automaticky rozpozná jazyk (čeština/slovenština -> přirozená rodilá angličtina; angličtina či jiný cizí jazyk -> přirozená, stylisticky i gramaticky bezchybná čeština) se zachováním tónu a formátování.
- **Volba formátu výstupu (Čistý text / Rich Text / Markdown) a šablona *Zpřehlednit a naformátovat*:** Globálně i pro každou šablonu lze zvolit čistý text, formátovaný **Rich Text** (nadpisy, tučné písmo, seznamy, inline kód a odkazy pro Gmail i moderní editory s automatickým převodem na čistý text bez hvězdiček v běžných polích) nebo standardní **Markdown** – včetně nové výchozí šablony *Zpřehlednit a naformátovat*.
- **Kompaktní tažitelná Čtecí bublina (`📌`) a přímý překlad ve stránce (`↩`):**
  - Jednořádková kompaktní **Čtecí bublina** izolovaná v Shadow DOM, kterou lze myší přesouvat a připnout (`📌`), s přepínačem šablon i volbou *Nahradit na stránce*.
  - Volitelný režim **přímého překladu přímo v textu stránky** (včetně víceodstavcových výběrů) nahradí označený text přímo v DOMu se zachováním inline formátování a jedním kliknutím nabídne bezeztrátové **vrácení originálu (`↩`)**.
- **5 kontextových režimů:** Přímý přepis v `input`/`textarea` a `contenteditable` (Gmail, Slack, LinkedIn, X, Reddit) s jedním krokem `Ctrl+Z`, automatický výběr celého pole při prázdném označení (do 10 000 znaků), schránkový fallback pro Canvas editory (Google Docs) a práce se statickým textem na webu.
- **Více AI profilů + dvoustupňový Fallback:** Automatické přepnutí na záložní profil při nedostupnosti lokálního/LAN/Tailscale serveru (`connectTimeoutMs` -> `firstByteTimeoutMs`), s možností uzamknout citlivou šablonu striktně na lokální profil bez fallbacku.
- **Lokální AI Statistiky & Náklady (v1.6+):** Samostatná záložka **AI Statistiky** v Nastavení počítá spotřebované tokeny (vstup, výstup, reasoning, cache), přesné náklady v USD přímo z API odpovědí (např. `usage.cost` na OpenRouteru) a průměrnou odezvu. Podporuje volitelný přepočet nákladů na **CZK** a **EUR** podle denního kurzu ČNB (stahuje se lokálně nejvýše 1× denně; při výchozí volbě USD bez jakýchkoliv síťových dotazů), filtrování podle období, profilu, modelu, šablony i poskytovatele, export do CSV/JSON a zůstává 100% lokální v `chrome.storage.local` bez ukládání textů či navštívených webů.
- **Šifrované zálohy (`AES-256-GCM`) & volitelný Chrome Sync:**
  - Čitelné API klíče nikdy neopouštějí `chrome.storage.local`. Volitelná synchronizace přes `chrome.storage.sync` (GZIP, chunkování, SHA-256 integrita) automaticky přenáší šablony, zkratky, profily bez klíčů a blacklist mezi zařízeními.
  - Pro přenos kompletní konfigurace včetně API klíčů slouží **šifrovaná záloha** (`pisario-backup-encrypted.json`) nebo volitelný **E2E šifrovaný trezor v Sync** (`PBKDF2-HMAC-SHA256` s 600 000 iteracemi + `AES-256-GCM`).
- **Maximální soukromí a minimální oprávnění (v1.4+):**
  - Žádný server autora, žádná telemetrie ani dotazy na pozadí. Pouze **5 nezbytných oprávnění** (`storage`, `contextMenus`, `activeTab`, `scripting`, `declarativeNetRequestWithHostAccess`) + `<all_urls>`, automatická ochrana hesel, platebních polí a uživatelský Blacklist domén.

---

## Instalace

### Varianta A – Google Chrome Web Store (doporučeno)

Pro běžné uživatele je nejjednodušší a nejbezpečnější instalace přímo z **Google Chrome Web Store**:
- Instalace na 1 kliknutí bez nutnosti zapínat režim pro vývojáře.
- **Plně automatické aktualizace** spravované přímo prohlížečem (bez jakýchkoliv externích skriptů či pozadí dotazů).
- Bezpečný produkční balíček ověřený kontrolou Google Chrome Web Store.

### Varianta B – Ruční stažení ZIPu z GitHub Releases (testování / prohlížeče bez Web Storu)

Vhodné pro testování vydání nebo prohlížeče bez přístupu do Chrome Web Store:
1. Ze stránky [GitHub Releases](https://github.com/nosmall/PisarIO/releases) stáhni archiv **`pisario-github-v1.7.3.zip`** (a volitelně ověř jeho integritu proti souboru `SHA256SUMS.txt`).
2. Rozbal archiv do stálé složky na disku (vznikne podsložka `pisario-extension`).
3. Otevři v prohlížeči `chrome://extensions` (případně `edge://extensions` / `brave://extensions`), vpravo nahoře zapni **Režim pro vývojáře**, klikni na **Načíst rozbalené** (*Load unpacked*) a vyber složku `pisario-extension`.
4. Veřejný klíč v `manifest.json` tohoto ZIPu zajišťuje stabilní Extension ID i při ruční aktualizaci složky a kliknutí na ikonu obnovení `↻`.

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
- `dist/pisario-webstore-v1.7.3.zip` – produkční balíček pro **Google Chrome Web Store** (kořenový `manifest.json` automaticky bez pole `"key"` a bez `_metadata/`).
- `dist/pisario-github-v1.7.3.zip` + `dist/SHA256SUMS.txt` – přílohy pro **GitHub Release** (`v1.7.3`) se stabilním vývojářským `"key"`.
- `dist/store-assets/` – ikona obchodu `store-icon-128x128.png` (`96×96` + `16 px` průhledný okraj), 4× snímky obrazovky `1280×800` a propagační dlaždice `promo-small-440x280.png` ve striktním 24-bit RGB PNG formátu bez alfa kanálu.

---

## Rychlé nastavení AI profilů

1. **Lokální, LAN nebo Tailscale Ollama / LM Studio (doporučený primární profil):**
   Spusť Ollamu (`ollama serve`), stáhni model (např. `ollama pull gemma3:12b`), v **Průvodci nastavením** zkontroluj adresu `http://127.0.0.1:11434/v1` (nebo svou LAN/Tailscale adresu), klikni na **Načíst modely** a **Otestovat spojení**. Dynamická DNR pravidla automaticky ošetří CORS striktně pro požadavky rozšíření (`initiatorDomains: [chrome.runtime.id]`) bez nutnosti globálně nastavovat `OLLAMA_ORIGINS="*"`.
2. **Záložní OpenRouter profil:**
   Vlož vlastní API klíč z OpenRouteru, ponech zapnutou volbu **Zakázat trénování a sběr dat** (`data_collection: deny`) a ulož. Při vypnuté lokální Ollamě se PísařIO automaticky přepne na záložní profil.
