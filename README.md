# PísařIO • Chrome Extension (v1.3.1)

**PísařIO** je lehké, open-source a bezpečné rozšíření pro prohlížeče založené na Chromiu (Google Chrome, Edge, Brave, Vivaldi) postavené na **Manifest V3** zcela bez externích runtime závislostí a bundlerů. Umožňuje okamžitou korekturu, stylistickou úpravu a obousměrný překlad textu přímo ve formulářích, moderních editorech (`contenteditable`) i na statických stránkách pomocí lokální **Ollamy / LM Studia** s automatickým **Fallback řetězcem** na **OpenRouter**.

- **Repozitář:** [https://github.com/nosmall/pisario](https://github.com/nosmall/pisario)
- **Licence:** [MIT](./LICENSE) | **Soukromí:** [PRIVACY.md](./PRIVACY.md)

---

## Klíčové vlastnosti

- **Průvodce nastavením (5 kroků):** Při první instalaci (i kdykoliv později přes tlačítko *Průvodce nastavením* v hlavičce Nastavení bez ztráty dat) provede obnovou ze Sync/zálohy, připojením lokální AI a záložního OpenRouteru, vytvořením šifrované zálohy, nastavením zkratek a okamžitým ověřením v **živém pískovišti**.
- **Kontextové menu, `Alt+Q` i vlastní multi-zkratky (`Alt+Q+Q`, `Alt+C+C`):** Pravé tlačítko myši (`PísařIO -> [Šablony]`), výchozí zkratka `Alt+Q` (`★`) a neomezené vlastní zkratky u libovolné šablony – včetně dvojstisku jako **`Alt+Q+Q`** nebo **`Alt+C+C`** (2× stisk do 450 ms) s ochranou českého **`AltGr`** a hlídáním kolizí.
- **Chytrý překlad `Přeložit (CZ ↔ EN)`:** Vestavěná šablona automaticky rozpozná jazyk (čeština/slovenština -> přirozená rodilá angličtina; angličtina či jiný cizí jazyk -> přirozená, stylisticky i gramaticky bezchybná čeština) se zachováním tónu a formátování.
- **Kompaktní tažitelná Čtecí bublina (`📌`) a přímý překlad ve stránce (`↩`):**
  - Jednořádková kompaktní **Čtecí bublina** v Shadow DOM, kterou lze myší přesouvat a připnout (`📌`), s přepínačem šablon i volbou *Nahradit na stránce*.
  - Volitelný režim **přímého překladu přímo v textu stránky** (včetně víceodstavcových výběrů) nahradí označený text přímo v DOMu se zachováním inline formátování a jedním kliknutím nabídne bezeztrátové **vrácení originálu (`↩`)**.
- **5 kontextových režimů:** Přímý přepis v `input`/`textarea` a `contenteditable` (Gmail, Slack, LinkedIn, X, Reddit) s jedním krokem `Ctrl+Z`, automatický výběr celého pole při prázdném označení (do 10 000 znaků), schránkový fallback pro Canvas editory (Google Docs) a práce se statickým textem na webu.
- **Více AI profilů + dvoustupňový Fallback:** Automatické přepnutí na záložní profil při nedostupnosti lokálního/LAN serveru (`connectTimeoutMs` -> `firstByteTimeoutMs`), s možností uzamknout citlivou šablonu striktně na lokální profil bez fallbacku.
- **Automatická synchronizace mezi PC a NTB + šifrované zálohy:**
  - Díky trvalému veřejnému identifikátoru rozšíření má PísařIO **stejné Extension ID na každém počítači i v libovolné složce** – volitelná synchronizace přes `chrome.storage.sync` (GZIP, chunkování, SHA-256 integrita) tak automaticky přenáší šablony, zkratky, profily a blacklist mezi PC a notebookem.
  - Čitelné API klíče nikdy neopouštějí `chrome.storage.local`. Pro přenos včetně API klíčů slouží **šifrovaná záloha** (`pisario-backup-encrypted.json`) nebo volitelný **E2E šifrovaný trezor v Sync** (`PBKDF2-SHA256` 600 000 iterací + `AES-256-GCM`).
- **Upozornění na nové verze z GitHub Releases & 1-kliková aktualizace:**
  - Rozšíření 1× denně (s `ETag` cache, lze vypnout) zkontroluje nové vydání na GitHubu a při dostupnosti nové verze zobrazí odznak `↑` na ikoně v liště a přehled změn v Nastavení. *(Při budoucí instalaci z Chrome Web Store se tato kontrola automaticky deaktivuje a aktualizace řídí prohlížeč.)*

---

## Instalace a aktualizace (PC i další NTB)

### Varianta A – Rychlá instalace / aktualizace na 1 příkaz (doporučeno pro další PC a NTB)

Skript automaticky stáhne nejnovější vydání z [GitHub Releases](https://github.com/nosmall/pisario/releases), **ověří kontrolní součet SHA-256** a uloží rozšíření do stálé uživatelské složky bez nutnosti práv správce:

- **Windows (PowerShell 5.1+ / 7+):**
  ```powershell
  irm https://raw.githubusercontent.com/nosmall/pisario/HEAD/scripts/install-or-update.ps1 | iex
  ```
  *(Cesta `%LOCALAPPDATA%\PisarIO\pisario-extension` se automaticky zkopíruje do schránky. Případně můžeš poklepat na [scripts/install-or-update.cmd](./scripts/install-or-update.cmd).)*

- **Linux / macOS:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/nosmall/pisario/HEAD/scripts/install-or-update.sh | bash
  ```
  *(Rozbalí do `~/.local/share/pisario/pisario-extension`.)*

Poté v prohlížeči:
1. Otevři `chrome://extensions` (případně `edge://extensions` / `brave://extensions`) a vpravo nahoře zapni **Režim pro vývojáře**.
2. **Při první instalaci:** Klikni na **Načíst rozbalené** (*Load unpacked*) a vyber složku `pisario-extension` (ve Windows stačí vložit cestu ze schránky `Ctrl+V`).
3. **Při aktualizaci:** Po doběhnutí skriptu jen klikni na ikonu obnovení **`↻`** u karty PísařIO • **všechna tvá nastavení, šablony i API klíče zůstanou zachovány**.

### Varianta B – Ruční stažení ZIPu z GitHub Releases
1. Stáhni `pisario-github-vX.Y.Z.zip` ze stránky [Releases](https://github.com/nosmall/pisario/releases) a rozbal jej do stálé složky na disku.
2. Načti složku `pisario-extension` přes `chrome://extensions` -> **Načíst rozbalené**.

### Varianta C – Pro vývojáře (`git clone`)
```bash
git clone https://github.com/nosmall/pisario.git
```
Načti podsložku `pisario-extension` v `chrome://extensions`. Pro aktualizaci stačí spustit `git pull` (nebo `./scripts/install-or-update.ps1`) a kliknout na `↻`.

---

## Rychlé nastavení AI profilů

1. **Lokální nebo LAN Ollama (doporučený primární profil):**
   Spusť Ollamu (`ollama serve`), stáhni model (např. `ollama pull gemma3:12b`), v **Průvodci nastavením** zkontroluj adresu `http://127.0.0.1:11434/v1` (nebo svou LAN/Tailscale adresu), klikni na **Načíst modely** a **Otestovat spojení**. Dynamická DNR pravidla automaticky ošetří CORS bez nutnosti nastavovat `OLLAMA_ORIGINS="*"`.
2. **Záložní OpenRouter profil:**
   Vlož API klíč z OpenRouteru, ponech zapnutou volbu **Zakázat trénování a sběr dat** (`data_collection: deny`) a ulož. Při vypnuté lokální Ollamě PísařIO do 1,5 s automaticky přepne na zálohu.

---

## Testování a sestavení balíčků pro Release / Chrome Web Store (Node.js 20+)

Projekt nevyžaduje žádné `npm install` ani externí závislosti:

```powershell
# Spuštění všech unit, kryptografických a živých CDP testů
node --test ./tests/*.test.mjs

# Sestavení ZIP balíčků do složky dist/ (GitHub Release ZIP + Chrome Web Store ZIP + SHA256SUMS.txt)
node ./scripts/pack-release.mjs
```

Skript `pack-release.mjs` vygeneruje do `dist/`:
- `pisario-github-v1.3.1.zip` + `SHA256SUMS.txt` – nahraj jako přílohy k novému **GitHub Release** (`v1.3.1`).
- `pisario-webstore-v1.3.1.zip` – připravený přímo pro budoucí nahrání do **Chrome Web Store** (automaticky bez vývojářského pole `"key"` a bez `_metadata/`).
