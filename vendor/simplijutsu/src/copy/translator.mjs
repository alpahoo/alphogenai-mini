// Flat dotted-key translator over nested JSON bundles. Falls back: language, base language, en, then the caller's fallback, then the key.
const flatten = (obj, prefix = '', out = {}) => {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === 'object') flatten(v, `${prefix}${k}.`, out);
    else out[`${prefix}${k}`] = String(v);
  }
  return out;
};

const fill = (text, vars) => (vars ? text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : text);

export function createTranslator({ bundles, language }) {
  const flat = Object.fromEntries(Object.entries(bundles).map(([lang, b]) => [lang, flatten(b)]));
  let current = language;

  const chain = () => {
    const base = String(current || 'en').split('-')[0];
    return [...new Set([current, base, 'en'])].filter((l) => flat[l]);
  };

  return {
    t(key, fallback, vars) {
      for (const lang of chain()) {
        if (key in flat[lang]) return fill(flat[lang][key], vars);
      }
      return fill(fallback ?? key, vars);
    },
    setLanguage(next) { current = next; },
    language: () => current,
  };
}
