import { t } from './i18n';
import {
  isRexSessionBinding, REX_TERMINAL_CAPABILITIES, TMUX_TERMINAL_CAPABILITIES,
} from '../../server/src/terminalBackendProtocol.js';
import type { TerminalBackendCapabilities } from '../../server/src/terminalBackendProtocol.js';

export type TerminalBackend = 'tmux' | 'rex';

export interface TerminalSessionIdentity {
  // For a tmux session, this is its existing unique name. Other backends retain a binding reference.
  name: string;
  backend?: 'rex';
  displayName?: string;
  capabilities?: TerminalBackendCapabilities;
}

export { isRexSessionBinding };

export function terminalSessionBackend(session: TerminalSessionIdentity): TerminalBackend {
  return session.backend === 'rex' || isRexSessionBinding(session.name) ? 'rex' : 'tmux';
}

export function terminalSessionNameParts(session: TerminalSessionIdentity): { name: string; badge: string | null } {
  if (terminalSessionBackend(session) === 'tmux') return { name: session.name, badge: null };
  return { name: session.displayName?.trim() ? session.displayName : '', badge: 'Rex' };
}

export function terminalSessionLabel(session: TerminalSessionIdentity): string {
  const { name, badge } = terminalSessionNameParts(session);
  return name && badge ? `${name} · ${badge}` : name || badge || '';
}

export function terminalSessionCapabilities(session: TerminalSessionIdentity | undefined): TerminalBackendCapabilities {
  return session?.capabilities ?? (session && isRexSessionBinding(session.name)
    ? REX_TERMINAL_CAPABILITIES : TMUX_TERMINAL_CAPABILITIES);
}

interface TerminalPaneIdentity {
  id: string;
  name?: string;
  command?: string | null;
  renderable?: boolean;
}

export function terminalPaneLabel(pane: TerminalPaneIdentity): string {
  if (pane.renderable === false) return pane.name || t('pane.unnamed');
  if (pane.name !== undefined) return pane.name || t('settings.group_terminal');
  return pane.command || pane.id;
}

export function terminalPaneNavigationLabel(pane: TerminalPaneIdentity): string {
  const label = terminalPaneLabel(pane);
  return pane.renderable === false ? `${label} · ${t('pane.unavailable')}` : label;
}

export function terminalPaneTypeLabel(paneType: string | undefined): string {
  switch (paneType) {
    case 'com.superlogical.fs': return t('pane.type.files');
    case 'com.superlogical.onboarding': return t('pane.type.onboarding');
    case 'com.superlogical.terminal': return t('settings.group_terminal');
    case 'com.superlogical.tunnel': return t('pane.type.tunnel');
    default: return t('pane.unknownType');
  }
}

export function isRexWindowAddress(value: string | null | undefined): boolean {
  return value?.startsWith('rex:w:') === true;
}

export function isRexPaneAddress(value: string | null | undefined): boolean {
  return value?.startsWith('rex:p:') === true;
}
