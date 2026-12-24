// Retain the existing key and values so prior manual choices survive the upgrade.
const preference = 'tw_keyboard_mode';
export type DeviceKind = 'mobile' | 'tablet' | 'desktop';
export type DeviceMode = 'auto' | DeviceKind;

export function detectDevice(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> & {
  userAgentData?: { mobile?: boolean };
} = navigator): DeviceKind {
  const {userAgent, platform, maxTouchPoints, userAgentData} = nav;
  if (/iPad/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)) return 'tablet';
  if (/iPhone|iPod/i.test(userAgent) || userAgentData?.mobile) return 'mobile';
  // Standard Android phone UAs include Mobile. Tablet UAs normally omit it.
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? 'mobile' : 'tablet';
  if (/Mac|Win|Linux|CrOS/i.test(platform + ' ' + userAgent)) return 'desktop';
  return 'mobile';
}

export function getDeviceMode(): DeviceMode {
  try {
    const mode = localStorage.getItem(preference);
    if (mode === 'mobile' || mode === 'tablet' || mode === 'desktop') return mode;
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 'auto';
}

export function setDeviceMode(mode: DeviceMode): void {
  try { localStorage.setItem(preference, mode); } catch { /* Keep the choice in React state. */ }
}
