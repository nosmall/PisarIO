/**
 * Správa dynamického kontextového menu PísařIO v Service Workeru.
 */
import { getSettings } from "./storage.js";

export const MENU_ROOT_ID = "pisario-root";
export const MENU_TPL_PREFIX = "pisario-tpl:";
export const MENU_SEP_ID = "pisario-sep";
export const MENU_OPTIONS_ID = "pisario-open-options";

let menuQueue = Promise.resolve();

function createMenuItem(options) {
  return new Promise((resolve) => {
    chrome.contextMenus.create(options, () => {
      // Ignoruj případnou neškodnou race hlášku při rychlém přebudování
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function removeAllMenuItems() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

export function rebuildContextMenus() {
  menuQueue = menuQueue
    .catch(() => {})
    .then(async () => {
      const settings = await getSettings();
      await removeAllMenuItems();

      const contexts = ["selection", "editable"];
      await createMenuItem({
        id: MENU_ROOT_ID,
        title: "PísařIO",
        contexts
      });

      const enabledTemplates = settings.templates.filter((tpl) => tpl.enabled);
      for (const tpl of enabledTemplates) {
        const isDefault = tpl.id === settings.defaultTemplateId;
        const prefix = isDefault ? "★ " : "";
        const shortcutSuffix = tpl.shortcut ? ` [${tpl.shortcut}]` : "";
        await createMenuItem({
          id: `${MENU_TPL_PREFIX}${tpl.id}`,
          parentId: MENU_ROOT_ID,
          title: `${prefix}${tpl.title}${shortcutSuffix}`,
          contexts
        });
      }

      await createMenuItem({
        id: MENU_SEP_ID,
        parentId: MENU_ROOT_ID,
        type: "separator",
        contexts
      });

      await createMenuItem({
        id: MENU_OPTIONS_ID,
        parentId: MENU_ROOT_ID,
        title: "⚙ Nastavení PísařIO",
        contexts
      });
    });
  return menuQueue;
}
