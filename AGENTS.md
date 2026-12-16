# Projektová pravidla pro AI agenty • PísařIO

Tato pravidla platí pro všechny úpravy v repozitáři **PísařIO** (`pisario-extension/`, `scripts/`, `tests/`, `docs/`).

## 1. Povinné povyšování verze (KRITICKÉ)
* **Při KAŽDÉ úpravě kódu nebo UI v `pisario-extension/` VŽDY povyš verzi** (minimálně patch `x.y.z+1` dle SemVer), aby uživatel při ručním obnovení (`↻`) lokálně rozbaleného rozšíření v `chrome://extensions` i v hlavičce Nastavení okamžitě viděl, že Chrome načetl novou verzi.
* Zkontroluj a udržuj synchronizovanou verzi na těchto místech:
  1. `pisario-extension/manifest.json` (`"version"`) – jediný zdroj pravdy za běhu.
  2. `pisario-extension/src/options/options.html` (výchozí text v `#app-version-badge` a `#about-version`).
  3. `pisario-extension/src/options/options.js` (fallback řetězec v `renderAppVersion`).
  4. `README.md` (nadpis a příklady názvů ZIP balíčků při vydání verze).
  5. `PRIVACY.md` (hlavička aktualizace a verze).
  6. `docs/CHROME_WEB_STORE.md` (nadpis, názvy balíčků a pokyny pro kontrolory).
* Při vydání nové verze také přegeneruj archivy v `dist/` pomocí `node ./scripts/pack-release.mjs`.

## 2. Distribuce a Manifest V3 (Chrome Web Store)
* V `pisario-extension/manifest.json` zachovávej veřejný vývojářský `"key"` pro stabilní lokální dev ID (`pkmcinfjpapaeafblhjdomiacbljkdpi`). Balicí skript `scripts/pack-release.mjs` pole `"key"` automaticky odstraňuje v produkčním `dist/pisario-webstore-v*.zip`.
* Nepřidávej zbytečná oprávnění (`alarms`, `clipboardWrite` apod.) ani statické `declarative_net_request` soubory – drž minimální sadu 5 oprávnění (`storage`, `contextMenus`, `activeTab`, `scripting`, `declarativeNetRequestWithHostAccess`) + `<all_urls>`.
* `manifest.description` musí mít maximálně **132 znaků** (limit Chrome Web Store).

## 3. Kvalita kódu, bezpečnost a typografie
* **Zero runtime dependencies:** Žádné externí balíčky ani bundlery v `pisario-extension/`.
* **Bezpečnost DOM:** Nikdy nepoužívej `innerHTML`, `outerHTML`, `eval`, `new Function` ani inline event handlery. Čitelné API klíče zůstávají výhradně v `chrome.storage.local` (nikdy v `chrome.storage.sync` ani v `pisario_shortcuts_index`).
* **Zámek nastavení (`SETTINGS_IO_LOCK`):** Uvnitř `SETTINGS_IO_LOCK` (`withSettingsLock` / `updateSettings` / `withSyncLock`) nikdy nevolej sync push (`pushSettingsToSync`) ani jinou zamčenou funkci – Web Locks (`navigator.locks`) nejsou reentrantní a způsobily by deadlock.
* **Modularita:** Tvrdý strop **750 řádků** na zdrojový soubor (`options.css` je blízko stropu – nové komponenty přidávej do `options-components.css` nebo samostatných modulů).
* **Typografie:** V kódu, UI i dokumentaci nepoužívej dlouhou pomlčku (em-dash U+2014). V titulcích používej středovou tečku `•` (`Nastavení • PísařIO`), v textu kratší pomlčku `–`.

## 4. Povinné ověření před odevzdáním změny
1. `node --check` na upravené JS/MJS soubory.
2. `node --test ./tests/*.test.mjs` – všechny testy (včetně živých Chrome CDP testů) musí projít.
3. Public-ready audit (`audit_repo.py`) musí skončit `Status: CLEAN (0 findings)`.
