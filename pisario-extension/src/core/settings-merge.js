/**
 * Čistá funkce pro 3-way sloučení změn nejvyšší úrovně nastavení PísařIO.
 * Aplikuje na `fresh` pouze ta pole nejvyšší úrovně, která se liší mezi `base` a `next`,
 * takže souběžné úpravy jiných sekcí (např. `pillHiddenDomains` ze Service Workeru) přežijí.
 */
export function mergeTopLevelChanges(base, next, fresh) {
  const baseObj = base && typeof base === "object" ? base : {};
  const nextObj = next && typeof next === "object" ? next : {};
  const freshObj = fresh && typeof fresh === "object" ? fresh : {};
  const out = { ...freshObj };
  const keys = new Set([...Object.keys(baseObj), ...Object.keys(nextObj)]);

  for (const key of keys) {
    if (JSON.stringify(baseObj[key]) !== JSON.stringify(nextObj[key])) {
      if (Object.prototype.hasOwnProperty.call(nextObj, key)) {
        out[key] = nextObj[key];
      } else {
        delete out[key];
      }
    }
  }

  return out;
}
