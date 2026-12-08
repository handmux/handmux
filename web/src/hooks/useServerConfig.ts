import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getConfig } from '../api.js';
import { DEFAULT_SERVER_SHORTCUTS } from '../shortcutMerge.js';
import type { ServerShortcuts, ShortcutPreset } from '../shortcutMerge.js';
import type { TerminalBackend } from '../terminalSessions.js';

export type ClaudeHooksStatus = 'installed' | 'absent' | 'no-claude';

export interface ServerConfig {
  asr?: boolean;
  asrProvider?: string | null;
  asrMode?: 'streaming' | 'sentence' | null;
  asrFillerFilter?: boolean;
  claudeHooks?: ClaudeHooksStatus;
  managedCodex?: boolean;
  browserProxy?: boolean;
  sessionCreateBackends?: readonly TerminalBackend[];
  shortcuts: ServerShortcuts;
}

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
);

const shortcutOf = (value: unknown): ShortcutPreset | null => {
  const item = recordOf(value);
  if (item?.type === 'key' && typeof item.key === 'string' && item.key) {
    return {
      type: 'key', key: item.key,
      ...(typeof item.label === 'string' && item.label ? { label: item.label } : {}),
    };
  }
  if (item?.type === 'text' && typeof item.text === 'string' && item.text) {
    return {
      type: 'text', text: item.text,
      ...(typeof item.enter === 'boolean' ? { enter: item.enter } : {}),
    };
  }
  return null;
}

const shortcutsOf = (value: unknown): ServerShortcuts | null => {
  const shortcuts = recordOf(value);
  if (!Array.isArray(shortcuts?.command) || !Array.isArray(shortcuts.chat)) return null;
  return {
    command: shortcuts.command.map(shortcutOf)
      .filter((item): item is ShortcutPreset => item !== null),
    chat: shortcuts.chat.map(shortcutOf)
      .filter((item): item is ShortcutPreset => item !== null),
  };
};

const HOOK_STATUSES = new Set<ClaudeHooksStatus>(['installed', 'absent', 'no-claude']);

export function parseServerConfig(value: unknown): ServerConfig | null {
  const config = recordOf(value);
  if (!config) return null;
  const claudeHooks = typeof config.claudeHooks === 'string'
    && HOOK_STATUSES.has(config.claudeHooks as ClaudeHooksStatus)
    ? config.claudeHooks as ClaudeHooksStatus : undefined;
  const advertised = config.sessionCreateBackends;
  const sessionCreateBackends: TerminalBackend[] | undefined = Array.isArray(advertised) && advertised.includes('tmux')
    ? (advertised.includes('rex') ? ['tmux', 'rex'] : ['tmux'])
    : undefined;
  return {
    shortcuts: shortcutsOf(config.shortcuts) || DEFAULT_SERVER_SHORTCUTS,
    ...(typeof config.asr === 'boolean' ? { asr: config.asr } : {}),
    ...(config.asrProvider === null || typeof config.asrProvider === 'string'
      ? { asrProvider: config.asrProvider } : {}),
    ...(config.asrMode === null || config.asrMode === 'streaming' || config.asrMode === 'sentence'
      ? { asrMode: config.asrMode } : {}),
    ...(typeof config.asrFillerFilter === 'boolean' ? { asrFillerFilter: config.asrFillerFilter } : {}),
    ...(claudeHooks ? { claudeHooks } : {}),
    ...(typeof config.managedCodex === 'boolean' ? { managedCodex: config.managedCodex } : {}),
    ...(typeof config.browserProxy === 'boolean' ? { browserProxy: config.browserProxy } : {}),
    ...(sessionCreateBackends ? { sessionCreateBackends } : {}),
  };
}

function withoutRex(config: ServerConfig | null): ServerConfig | null {
  return config?.sessionCreateBackends?.includes('rex') ? { ...config, sessionCreateBackends: ['tmux'] } : config;
}

// Load the shared config on authentication, foreground return, and when the binding sheet opens.
export function useServerConfig(
  { enabled = true, refreshOnOpen = false }: { enabled?: boolean; refreshOnOpen?: boolean } = {},
): ServerConfig | null {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const requested = useRef(false);
  const inFlight = useRef(false);
  const queuedOpenEpoch = useRef<number | null>(null);
  const mounted = useRef(true);
  const enabledRef = useRef(enabled);
  const enabledEpoch = useRef(0);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Update this before passive-effect cleanup so a stale visibility listener cannot cross auth cycles.
  useLayoutEffect(() => {
    if (enabledRef.current === enabled) return;
    enabledRef.current = enabled;
    enabledEpoch.current += 1;
  }, [enabled]);

  const refresh = useCallback(function load(queueIfBusy = false) {
    if (!mounted.current || !enabledRef.current) return;
    const epoch = enabledEpoch.current;
    if (inFlight.current) {
      if (queueIfBusy) queuedOpenEpoch.current = epoch;
      return;
    }
    inFlight.current = true;
    let request: Promise<unknown>;
    try { request = getConfig(); } catch { inFlight.current = false; return; }
    Promise.resolve(request).then((value: unknown) => {
      const cfg = parseServerConfig(value);
      if (
        !mounted.current || !enabledRef.current || enabledEpoch.current !== epoch
        || !cfg
      ) return;
      setConfig(queuedOpenEpoch.current === epoch ? withoutRex(cfg) : cfg);
    }).catch(() => {}).finally(() => {
      inFlight.current = false;
      const queuedEpoch = queuedOpenEpoch.current;
      queuedOpenEpoch.current = null;
      if (queuedEpoch === enabledEpoch.current) load();
    });
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !refreshOnOpen) return;
    // The prior probe can predate this opening. Keep other capabilities while Rex is checked again.
    setConfig(withoutRex);
    refresh(true);
  }, [enabled, refresh, refreshOnOpen]);

  useEffect(() => {
    if (!enabled || requested.current) return;
    requested.current = true;
    refresh();
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onVisibility = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { document.removeEventListener('visibilitychange', onVisibility); };
  }, [enabled, refresh]);

  return config;
}
