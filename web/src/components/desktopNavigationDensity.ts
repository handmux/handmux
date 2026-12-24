import { useSyncExternalStore, type CSSProperties } from 'react';
import { getLangCode } from '../i18n';

export const densities = {
  compact: { height: 30, padding: 8, indent: 18, gap: 5, section: 2 },
  standard: { height: 34, padding: 10, indent: 22, gap: 7, section: 5 },
  relaxed: { height: 40, padding: 12, indent: 26, gap: 9, section: 8 },
};
type Density = keyof typeof densities;
const labels = {
  zh: ['导航密度', '紧凑', '标准', '宽松'],
  'zh-TW': ['導覽密度', '緊湊', '標準', '寬鬆'],
  en: ['Navigation density', 'Compact', 'Standard', 'Comfortable'],
  ja: ['ナビゲーションの密度', 'コンパクト', '標準', 'ゆったり'],
  ko: ['탐색 밀도', '좁게', '표준', '넓게'],
} as const;

const preference = 'handmux.desktop.navigation.density';
let temporary: Density | undefined;
function current(): Density {
  try {
    const saved = temporary ?? localStorage.getItem(preference);
    if (saved === 'compact' || saved === 'relaxed') return saved;
  } catch { /* Storage may be unavailable. */ }
  return 'standard';
}
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
function change(density: Density) {
  try { localStorage.setItem(preference, density); temporary = undefined; }
  catch { temporary = density; }
  listeners.forEach(notify => notify());
}

export function densityStyle({height,padding,indent,gap,section}: typeof densities.standard): CSSProperties {
  return {
    '--nav-height': height + 'px', '--nav-padding': padding + 'px', '--nav-indent': indent + 'px',
    '--nav-gap': gap + 'px', '--nav-section': section + 'px',
  } as CSSProperties;
}

export function useNavigationDensity() {
  const value = useSyncExternalStore(subscribe, current);
  const [label, ...names] = labels[getLangCode()];
  const options = (Object.keys(densities) as Density[]).map((key, index) => ({value:key,label:names[index]!}));
  return { value, label, options, change, style: densityStyle(densities[value]) };
}
