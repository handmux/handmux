// Lightweight i18n. Default English; auto-detect the browser language; manual override persisted in
// localStorage. Adding a language = create ./<code>.js with the same keys, import it, and add it to the
// two maps below — nothing else changes, and any missing key falls back to English.
import en from './en.js';
import zh from './zh.js';
import zhTW from './zh-TW.js';
import ja from './ja.js';
import ko from './ko.js';

export type LanguageCode = 'zh' | 'zh-TW' | 'en' | 'ja' | 'ko';
type Locale = Record<string, string>;

const LOCALES: Record<LanguageCode, Locale> = { zh, 'zh-TW': zhTW, en, ja, ko };
export const AVAILABLE: readonly { code: LanguageCode; label: string }[] = [
  { code: 'zh',    label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'en',    label: 'English' },
  { code: 'ja',    label: '日本語' },
  { code: 'ko',    label: '한국어' },
];

const LANG_KEY = 'tw_lang';

// pure + testable: saved override wins, else first browser language we have a locale for, else English.
// Matching priority: exact code (e.g. zh-TW) first, then base language (e.g. zh), to avoid zh-TW
// collapsing to zh before the exact entry is checked.
export function detectLang(
  saved: unknown,
  languages: readonly unknown[] | null | undefined,
  available: Record<string, Locale> = LOCALES,
): LanguageCode {
  const codes = new Map(Object.keys(available).map(code => [code.toLowerCase(), code as LanguageCode]));
  const normalize = (code: string) => code.trim().replaceAll('_', '-').toLowerCase();
  const chosen = typeof saved === 'string' && codes.get(normalize(saved));
  if (chosen) return chosen;
  for (const language of languages ?? []) {
    if (typeof language !== 'string') continue;
    const full = normalize(language);
    const exact = codes.get(full);
    if (exact) return exact;
    if (/^zh-(hant|tw|hk|mo)(-|$)/.test(full) && codes.has('zh-tw')) return 'zh-TW';
    const base = codes.get(full.split('-')[0] ?? '');
    if (base) return base;
  }
  return 'en';
}

// pure + testable: current-dict → English-fallback → key, then {var} interpolation.
export function translate(
  dict: Locale | null | undefined,
  fallback: Locale | null | undefined,
  key: string,
  vars?: Record<string, unknown>,
): string {
  let s = dict && dict[key] != null ? dict[key]
        : fallback && fallback[key] != null ? fallback[key]
        : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, name: string) => (
    vars[name] != null ? String(vars[name]) : `{${name}}`
  ));
  return s;
}

const navLangs = (): readonly string[] | null => (
  typeof navigator !== 'undefined' ? (navigator.languages || [navigator.language]) : null
);
const saved = (): string | null => {
  try { return localStorage.getItem(LANG_KEY); } catch { return null; }
};

let current = detectLang(saved(), navLangs());
if (typeof document !== 'undefined') document.documentElement.lang = current;

export function t(key: string, vars?: Record<string, unknown>): string {
  return translate(LOCALES[current], en, key, vars);
}
export function getLangCode(): LanguageCode { return current; }

export function setLang(code: unknown): void {
  if (typeof code !== 'string' || !Object.hasOwn(LOCALES, code) || code === current) return;
  try { localStorage.setItem(LANG_KEY, code); } catch { /* private mode: in-memory only */ }
  current = code as LanguageCode;
  if (typeof document !== 'undefined') document.documentElement.lang = current;
  // The terminal is rebuilt from a fresh capture on load, so a reload is cheap and avoids threading
  // i18n reactivity through every component just to retranslate static labels.
  if (typeof location !== 'undefined') location.reload();
}
