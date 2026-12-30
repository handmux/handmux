import { wrapModalTab } from '../hooks/useModalFocusTrap.js';
import { useNavigationDensity } from './desktopNavigationDensity.js';
import { useToast } from '../overlays/Toast.js';
import type { DeviceKind, DeviceMode } from '../desktopInput.js';
import type { WorkspaceRestoreOperation } from '../workspaceRecovery.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, MouseEventHandler, ReactNode, RefObject } from 'react';
import { notifyEnabled, enableNotifications, disableNotifications, pushSupported, getScriptPushKey } from '../push.js';
import { PushScriptContent } from './PushScriptSheet.jsx';
import {
  CHAT_TONES, type ChatTone, CONVERSATION_FONT_SIZES, DEFAULT_CONVERSATION_FONT_SIZE,
  getDocHighlight, getVoiceFillerFilter, setDocHighlight, setVoiceFillerFilter,
  getFont, setFont, clearFont,
  VOICE_FILLER_FILTER_LEVELS,
} from '../storage.js';
import { t, getLangCode, setLang, AVAILABLE } from '../i18n';
import { copyText } from '../clipboard.js';
import { collectDiagnostics } from '../diagnostics.js';
import { CLIENT_VERSION } from '../serverVersion.js';
import { SNAPSHOT_INTERVALS } from '../terminalTransport.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { CheckIcon, ChevronDownIcon } from './icons.jsx';
import DeviceManagement from './DeviceManagement.js';
import { isTrustedDeviceEnabled, isTrustedOriginEnabled } from '../authSession.js';
import type { TerminalHandle } from './Terminal.js';
import type { SnapshotInterval, TerminalTransport } from '../terminalTransport.js';
import type { ConversationFontSize, VoiceFillerFilterLevel } from '../storage.js';
import type { AgentIntegrationsController } from '../hooks/useAgentIntegrations.js';
import type {
  AgentIntegrationSnapshot,
} from '../agentIntegrationApi.js';

type DetailPage = 'language' | 'terminalFont' | 'conversationFont' | 'diagnostics'
  | 'deviceMode' | 'transport' | 'tone' | 'feedback' | 'script' | 'devices' | 'deviceHistory';
type SettingsPage = 'root' | DetailPage;
const DEVICE_MODES: readonly DeviceMode[] = ['auto', 'mobile', 'tablet', 'desktop'];
const TERMINAL_TRANSPORTS: readonly TerminalTransport[] = ['live', 'snapshot'];

interface UpdateRelease {
  version: string;
  zh?: string;
  en?: string;
}

interface UpdateInfo {
  current?: string | null;
  latest?: string | null;
  updateAvailable?: boolean;
  whatsNew?: UpdateRelease[];
}

interface WorkspaceProtection {
  status?: string;
  errorCode?: string | null;
  blockedBy?: string | null;
}

type SettingsTerminalHandle = Pick<
  TerminalHandle,
  'getFontSize' | 'setFontSize' | 'autoFont' | 'setDocHighlight'
>;

export interface SettingsProps {
  open: boolean;
  onClose: () => void;
  onDeviceLoggedOut?: () => void;
  onLogout?: () => void;
  termRef: RefObject<SettingsTerminalHandle | null>;
  onOpenChangelog?: () => void;
  changelogUnread?: boolean;
  onReloadApp?: () => void;
  terminalClassic?: boolean;
  onTerminalClassic?: (enabled: boolean) => void;
  chatTone?: ChatTone;
  onChatTone?: (tone: ChatTone) => void;
  conversationFontSize?: ConversationFontSize;
  onConversationFontSize?: (size: ConversationFontSize) => void;
  conversationAgents?: readonly { id: string; label: string; enabled: boolean; experimental: boolean }[];
  onConversationAgentEnabled?: (agentId: string, enabled: boolean) => void;
  deviceMode?: DeviceMode;
  detectedDevice?: DeviceKind;
  onDeviceMode?: (mode: DeviceMode) => void;
  terminalTransport?: TerminalTransport;
  onTerminalTransport?: (mode: TerminalTransport) => void;
  snapshotInterval?: SnapshotInterval;
  onSnapshotInterval?: (interval: SnapshotInterval) => void;
  agentIntegrations?: AgentIntegrationsController | null;
  notifUnread?: boolean;
  onOpenInbox?: () => void;
  updateInfo?: UpdateInfo | null;
  recoveryOpen?: boolean;
  recoveryPending?: boolean;
  recoveryOperation?: WorkspaceRestoreOperation | null;
  onOpenRecovery?: MouseEventHandler<HTMLButtonElement>;
  workspaceProtection?: WorkspaceProtection | null;
  voiceEnabled?: boolean;
  voiceProvider?: string | null;
  voiceMode?: 'streaming' | 'sentence' | null;
  voiceFillerFilterSupported?: boolean;
}

const DETAIL_TITLE: Record<DetailPage, string> = {
  language: 'settings.language',
  terminalFont: 'settings.terminal_font_size',
  conversationFont: 'settings.conversation_font_size',
  deviceMode: 'settings.device_mode',
  transport: 'settings.terminal_transport',
  tone: 'settings.chat_tone',
  feedback: 'settings.feedback',
  diagnostics: 'diagnostics.title',
  script: 'settings.script_push',
  devices: 'devices.title',
  deviceHistory: 'devices.historyTitle',
};

function SettingsHeader({ title, onBack, close, root }: { title: string; onBack: () => void; close: (() => void) | undefined; root: boolean }) {
  return (
    <header className="settings-page-head">
      {close && root ? <span /> : <button type="button" className="settings-page-back" onClick={onBack} aria-label={t('common.back')}>‹</button>}
      <h1>{title}</h1>
      {close ? <button type="button" className="settings-page-back settings-dismiss" onClick={close} aria-label={t('common.close')}>×</button>
        : <span className="settings-page-head-spacer" aria-hidden="true" />}
    </header>
  );
}

function SettingsGroup({ title, children, footer }: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="settings-page-group">
      <h2>{title}</h2>
      <div className="settings-page-list">{children}</div>
      {footer && <div className="settings-page-footer">{footer}</div>}
    </section>
  );
}

function SettingsNavRow({ label, value, valueTone, onClick, dot = false, disabled = false }: {
  label: string;
  value?: string;
  valueTone?: 'good' | 'warn' | 'bad';
  onClick: MouseEventHandler<HTMLButtonElement>;
  dot?: boolean;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="settings-page-row" onClick={onClick} disabled={disabled}>
      <span className="settings-page-row-label">{label}</span>
      <span className="settings-page-row-trailing">
        {value && <span className={`settings-page-row-value${valueTone ? ` settings-page-row-value-${valueTone}` : ''}`}>{value}</span>}
        {dot && <span className="settings-page-dot" aria-hidden="true" />}
        <span className="settings-page-chevron" aria-hidden="true">›</span>
      </span>
    </button>
  );
}

function SettingsValueRow({ label, value, dot = false }: {
  label: string;
  value: string;
  dot?: boolean;
}) {
  return (
    <div className="settings-page-row settings-page-value-row">
      <span className="settings-page-row-label">{label}</span>
      <span className="settings-page-row-trailing">
        <span className="settings-page-row-value">{value}</span>
        {dot && <span className="settings-page-dot" aria-hidden="true" />}
      </span>
    </div>
  );
}

function DiagnosticsPage({ serverVersion }: { serverVersion: string | null | undefined }) {
  const [snapshot] = useState(collectDiagnostics);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'manual'>('idle');
  const availability = (ok: boolean) => t(ok ? 'diagnostics.available' : 'diagnostics.unavailable');
  const basic = [
    [t('diagnostics.client'), CLIENT_VERSION ?? '—'],
    [t('diagnostics.server'), typeof serverVersion === 'string' && /^\d+\.\d+\.\d+$/.test(serverVersion) ? serverVersion : '—'],
    [t('diagnostics.os'), snapshot.os],
    [t('diagnostics.browser'), snapshot.browser],
    [t('diagnostics.engine'), snapshot.engine],
    [t('diagnostics.screen'), snapshot.screen],
    [t('diagnostics.mode'), snapshot.standalone ? 'PWA' : t('diagnostics.tab')],
  ] as const;
  const checks = [
    [t('diagnostics.secure'), t(snapshot.secure ? 'diagnostics.yes' : 'diagnostics.no')],
    ['crypto.randomUUID', snapshot.uuid === 'failed' ? t('diagnostics.failed') : availability(snapshot.uuid === 'ok')],
    ['WebSocket', availability(snapshot.websocket)],
    [t('diagnostics.clipboard'), availability(snapshot.clipboard)],
    [t('diagnostics.storage'), availability(snapshot.storage)],
  ] as const;
  const errors = snapshot.errors.length ? snapshot.errors : [t('diagnostics.empty')];
  const layouts = snapshot.keyboardLayouts ?? [];
  const report = [
    'Handmux', ...[...basic, ...checks].map(([label, value]) => `${label}: ${value}`),
    ...(layouts.length ? ['', t('diagnostics.keyboard'), ...layouts] : []),
    '', t('diagnostics.errors'), ...errors,
  ].join('\n');
  const copy = async () => {
    setCopyState('copying');
    try {
      setCopyState(await copyText(report) ? 'copied' : 'manual');
    } catch {
      setCopyState('manual');
    }
  };
  return (
    <div className="settings-diagnostics">
      <div className="settings-page-list">
        <button type="button" className="settings-page-row settings-page-text-action"
          disabled={copyState === 'copying'} onClick={copy}>
          <span className="settings-page-row-label">{t('diagnostics.copy')}</span>
          <span role="status">{copyState === 'copied' && t('common.copied')}</span>
        </button>
      </div>
      <p className="settings-detail-note">{t('diagnostics.privacy')}</p>
      {copyState === 'manual' && <label className="diagnostics-manual">
        <span role="status">{t('diagnostics.manual')}</span>
        <textarea readOnly rows={6} value={report} onFocus={event => event.currentTarget.select()} />
      </label>}
      <SettingsGroup title={t('diagnostics.basic')}>
        {basic.map(([label, value]) => <SettingsValueRow key={label} label={label} value={value} />)}
      </SettingsGroup>
      <SettingsGroup title={t('diagnostics.checks')}>
        {checks.map(([label, value]) => <SettingsValueRow key={label} label={label} value={value} />)}
      </SettingsGroup>
      {layouts.length > 0 && <SettingsGroup title={t('diagnostics.keyboard')}>
        {layouts.map((layout, index) => <div key={index} className="settings-page-row diagnostics-error">{layout}</div>)}
      </SettingsGroup>}
      <SettingsGroup title={t('diagnostics.errors')}>
        {errors.map((error, index) => <div key={index} className="settings-page-row diagnostics-error">{error}</div>)}
      </SettingsGroup>
    </div>
  );
}

function AgentIntegrationRow({ label, status, action, busy = false, disabled = false, onAction }: {
  label: string;
  status: string;
  action?: string;
  busy?: boolean;
  disabled?: boolean;
  onAction?: () => void;
}) {
  return (
    <div className="settings-page-row settings-agent-integration-row">
      <span className="settings-page-row-label">{label}</span>
      <span className="settings-page-row-trailing">
        <span className="settings-page-row-value">{status}</span>
        {action && <button type="button" className="settings-agent-integration-action"
          disabled={disabled} onClick={onAction}>
          {busy ? t('settings.agent_integration_processing') : action}
        </button>}
      </span>
    </div>
  );
}

function SettingsLinkRow({ label, href }: { label: string; href: string }) {
  return (
    <a className="settings-page-row" href={href} target="_blank" rel="noreferrer">
      <span className="settings-page-row-label">{label}</span>
      <span className="settings-page-row-trailing">
        <span className="settings-page-external" aria-hidden="true">↗</span>
      </span>
    </a>
  );
}

function SettingsSwitchRow({ label, checked, onChange, disabled = false, busy = false }: {
  label: ReactNode;
  checked: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <label className={`settings-page-row settings-page-switch${disabled ? ' disabled' : ''}`}>
      <span className="settings-page-row-label">{label}</span>
      <span className="settings-page-row-trailing">
        {busy && <span className="spinner" role="status" aria-label={t('settings.processing')} />}
        <span className="cmd-switch">
          <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} />
          <span className="cmd-switch-track" aria-hidden="true" />
          <span className="cmd-switch-knob" aria-hidden="true" />
        </span>
      </span>
    </label>
  );
}

function SettingsChoiceGroup<T extends string | number>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="settings-page-list settings-choice-list" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" className="settings-page-row settings-choice-row"
          aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          <span className="settings-page-row-label">{option.label}</span>
          <span className="settings-choice-check" aria-hidden="true">
            {value === option.value && <CheckIcon />}
          </span>
        </button>
      ))}
    </div>
  );
}

function SettingsLevelSlider({ label, value, onChange }: {
  label: string;
  value: VoiceFillerFilterLevel;
  onChange: (value: VoiceFillerFilterLevel) => void;
}) {
  const current = VOICE_FILLER_FILTER_LEVELS.indexOf(value);
  const labels = VOICE_FILLER_FILTER_LEVELS.map((level) => t(`settings.voice_filter_${level}`));
  return (
    <div className="settings-page-row settings-level-row">
      <div className="settings-level-head">
        <span className="settings-page-row-label">{label}</span>
        <span className="settings-page-row-value">{labels[current]}</span>
      </div>
      <input type="range" min="0" max="2" step="1" value={current}
        aria-label={label} aria-valuetext={labels[current]}
        onChange={(event) => onChange(VOICE_FILLER_FILTER_LEVELS[Number(event.target.value)] ?? 'medium')} />
      <div className="settings-level-labels" aria-hidden="true">
        {labels.map((item) => <span key={item}>{item}</span>)}
      </div>
    </div>
  );
}

function UpdateNotice({ updateInfo }: { updateInfo: UpdateInfo | null | undefined }) {
  if (!updateInfo?.updateAvailable) return null;
  const whatsNew = updateInfo.whatsNew || [];
  return (
    <div className="settings-update">
      <div className="settings-update-title">{t('settings.update_available', { v: updateInfo.latest })}</div>
      {whatsNew.length > 0 && (
        <ul className="settings-update-new">
          {whatsNew.slice(0, 1).map((release) => (
            <li key={release.version}>
              <span className="settings-update-new-ver">v{release.version}</span>
              {(getLangCode().startsWith('zh') ? release.zh : release.en) || release.en}
            </li>
          ))}
        </ul>
      )}
      {whatsNew.length > 1 && (
        <details className="settings-update-more">
          <summary>{t('settings.update_more', { n: whatsNew.length - 1 })}<ChevronDownIcon /></summary>
          <ul className="settings-update-new">
            {whatsNew.slice(1).map((release) => (
              <li key={release.version}>
                <span className="settings-update-new-ver">v{release.version}</span>
                {(getLangCode().startsWith('zh') ? release.zh : release.en) || release.en}
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="settings-update-how">
        <summary>{t('settings.update_host')}</summary>
        <div>{t('settings.update_choose')}</div>
        <div>npm · <code>handmux update</code></div>
        <div>Homebrew · <code>brew upgrade handmux</code></div>
        <div>{t('settings.update_restart')}</div>
        <code>handmux restart</code>
      </details>
    </div>
  );
}

// Full-screen, browser-local app preferences. Window/pane sizing stays with its concrete management
// target, while web-preview settings remain in that tool's own menu.
export default function Settings({ open, onClose, termRef, onOpenChangelog = () => {}, changelogUnread = false,
  onDeviceLoggedOut = () => {},
  onLogout = () => {},
  onReloadApp = () => window.location.reload(),
  chatTone = 'dusk', onChatTone = () => {}, terminalClassic = false, onTerminalClassic = () => {},
  conversationFontSize = DEFAULT_CONVERSATION_FONT_SIZE, onConversationFontSize = () => {},
  conversationAgents = [], onConversationAgentEnabled = () => {},
  deviceMode = 'auto', detectedDevice, onDeviceMode = () => {},
  terminalTransport = 'live', onTerminalTransport = () => {},
  snapshotInterval = 1000, onSnapshotInterval = () => {},
  agentIntegrations = null,
  notifUnread = false, onOpenInbox,
  updateInfo = null,
  workspaceProtection = null, recoveryOpen = false, recoveryPending = false, recoveryOperation, onOpenRecovery,
  voiceEnabled, voiceProvider = null, voiceMode = null,
  voiceFillerFilterSupported = false }: SettingsProps) {
  const [page, setPage] = useState<SettingsPage>('root');
  const [terminalFont, setTerminalFont] = useState<{ size: number | null; auto: boolean } | null>(null);
  const [docHl, setDocHl] = useState(getDocHighlight());
  const [voiceFillerFilter, setVoiceFillerFilterState] = useState(getVoiceFillerFilter);
  const [notify, setNotify] = useState(notifyEnabled());
  const [notifyBusy, setNotifyBusy] = useState(false);
  const density = useNavigationDensity();
  const toast = useToast();
  const [notifyMsg, setNotifyMsg] = useState('');
  const [notifyDisableConfirm, setNotifyDisableConfirm] = useState(false);
  const [scriptPushKey, setScriptPushKey] = useState<string | null>(null);
  const device = deviceMode === 'auto' ? detectedDevice : deviceMode;
  const dialog = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || device !== 'desktop') return;
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLElement>('.settings-dismiss')?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && !previous.closest('[inert]'))
        previous.focus({ preventScroll: true });
    };
  }, [open, device]);
  useLayoutEffect(() => {
    if (open && device === 'desktop' && !recoveryOpen && document.activeElement === document.body)
      dialog.current?.querySelector<HTMLElement>('.settings-page-back')?.focus({ preventScroll: true });
  }, [open, device, page, recoveryOpen, notifyDisableConfirm]);
  const rootScrollRef = useRef(0);

  const notificationsSupported = pushSupported();

  useEffect(() => {
    if (open) {
      const storedSize = getFont();
      setTerminalFont(termRef.current?.getFontSize?.() ?? { size: storedSize, auto: storedSize == null });
      setNotify(notifyEnabled());
      setVoiceFillerFilterState(getVoiceFillerFilter());
    } else {
      setPage('root');
      setNotifyMsg('');
      setNotifyDisableConfirm(false);
      rootScrollRef.current = 0;
    }
  }, [open, termRef]);

  useBackButton(open && page !== 'root', () => setPage(page === 'deviceHistory' ? 'devices' : 'root'));
  useBackButton(open && notifyDisableConfirm, () => setNotifyDisableConfirm(false));

  useLayoutEffect(() => {
    if (open && page === 'root' && bodyRef.current) bodyRef.current.scrollTop = rootScrollRef.current;
    if (open && page === 'diagnostics' && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [open, page]);

  const scriptOpen = open && page === 'script' && notify;
  const [loadingKey, setLoadingKey] = useState(false);
  useEffect(() => {
    if (!scriptOpen) return;
    let active = true;
    setLoadingKey(true);
    void getScriptPushKey().then(key => {
      if (active) setScriptPushKey(key);
    }, () => { if (active) setScriptPushKey(null); })
      .finally(() => { if (active) setLoadingKey(false); });
    return () => { active = false; };
  }, [scriptOpen]);

  if (!open) return null;

  const openPage = (nextPage: DetailPage): void => {
    if (page === 'root') rootScrollRef.current = bodyRef.current?.scrollTop ?? 0;
    setPage(nextPage);
  };
  const backToRoot = (): void => setPage('root');

  const stepFont = (delta: number): void => {
    const current = termRef.current?.getFontSize?.();
    const size = current?.size ?? getFont() ?? 14;
    const next = Math.max(8, Math.min(40, Math.round(size + delta)));
    if (delta < 0 && next > size) return; // a fitted font can already be smaller than 8px
    const applied = termRef.current?.setFontSize?.(next);
    if (applied == null) setFont(next);
    window.dispatchEvent(new Event('handmux:terminal-preferences'));
    setTerminalFont({ size: applied ?? next, auto: false });
  };
  const autoFont = (): void => {
    termRef.current?.autoFont?.();
    clearFont();
    window.dispatchEvent(new Event('handmux:terminal-preferences'));
    setTerminalFont({ size: null, auto: true });
  };
  const stepConversationFont = (delta: -1 | 1): void => {
    const current = CONVERSATION_FONT_SIZES.indexOf(conversationFontSize);
    const next = CONVERSATION_FONT_SIZES[current + delta];
    if (next !== undefined) onConversationFontSize(next);
  };
  const toggleDocHl = (on: boolean): void => {
    setDocHl(on);
    setDocHighlight(on);
    window.dispatchEvent(new Event('handmux:terminal-preferences'));
  };

  const setNotificationEnabled = async (enabled: boolean): Promise<void> => {
    setNotifyBusy(true);
    setNotifyMsg('');
    try {
      if (enabled) {
        await enableNotifications();
        setNotify(true);
        toast.success(t('settings.notify_enabled'));
      } else {
        await disableNotifications();
        setNotify(false);
        toast.success(t('settings.notify_disabled'));
      }
    } catch (error: unknown) {
      setNotifyMsg(error instanceof Error && error.message ? error.message : t('settings.notify_failed'));
    } finally {
      setNotifyBusy(false);
    }
  };

  const changeNotify = (event: ChangeEvent<HTMLInputElement>): void => {
    if (!event.target.checked) {
      setNotifyDisableConfirm(true);
      return;
    }
    void setNotificationEnabled(true);
  };

  const confirmDisableNotify = (): void => {
    setNotifyDisableConfirm(false);
    void setNotificationEnabled(false);
  };

  const openScriptPush = (): void => {
    openPage('script');
    setScriptPushKey(null);
  };

  const terminalFontLabel = terminalFont?.auto
    ? t('settings.terminal_font_auto') : terminalFont?.size ? `${terminalFont.size}px` : '—';
  const conversationFontLabel = `${conversationFontSize}px`;
  const conversationFontIndex = CONVERSATION_FONT_SIZES.indexOf(conversationFontSize);
  const languageLabel = AVAILABLE.find((language) => language.code === getLangCode())?.label || '—';
  const voiceEnabledLabel = voiceEnabled === undefined ? '—'
    : t(voiceEnabled ? 'settings.voice_on' : 'settings.voice_off');
  const voiceProviderLabel = !voiceEnabled ? t('settings.voice_not_configured')
    : voiceProvider === 'tencent' && voiceMode === 'sentence'
      ? t('settings.voice_profile_tencent_sentence')
      : voiceProvider === 'tencent'
        ? t('settings.voice_profile_tencent_streaming')
        : voiceProvider === 'xfyun'
          ? t('settings.voice_profile_xfyun')
          : voiceProvider || '—';
  const changeVoiceFillerFilter = (level: VoiceFillerFilterLevel): void => {
    setVoiceFillerFilter(level);
    setVoiceFillerFilterState(level);
  };
  const recoveryStatus = recoveryOperation?.status === 'pending' || recoveryOperation?.status === 'running'
    ? t('workspace.progress', {
      completed: recoveryOperation.progress?.completed ?? 0, total: recoveryOperation.progress?.total ?? 0,
    }) : recoveryPending ? t('workspace.available') : '';
  const protectionCode = workspaceProtection?.errorCode;
  const protectionReason = protectionCode === 'live-corrupt' || protectionCode === 'live-unavailable'
    || protectionCode === 'writer-locked'
    ? protectionCode : 'unknown';
  const integrationItems = agentIntegrations?.items ?? [];
  const integrationLabel = (item: AgentIntegrationSnapshot): string => {
    if (item.label) return item.label;
    // Older servers returned only the integration ID.
    const key = `settings.agent_integration_${item.name}`;
    const label = t(key);
    return label === key ? item.name : label;
  };
  const integrationFooter = agentIntegrations ? (
    <>
      {agentIntegrations.error?.kind === 'load' && <div>
        {t('settings.agent_integration_load_error')}
        <button type="button" className="settings-page-inline-action"
          onClick={() => { void agentIntegrations.refresh(); }}>{t('common.retry')}</button>
      </div>}
      {agentIntegrations.error?.kind === 'action' && <div className="settings-hint-err">
        {t('settings.agent_integration_action_error')} <code>
          handmux agent enable {agentIntegrations.error.name}
        </code>
      </div>}
      {agentIntegrations.items.filter((item) => item.status === 'conflict').map((item) => (
        <div key={`conflict:${item.name}`}>
          {t('settings.agent_integration_conflict_hint', { agent: integrationLabel(item) })}{' '}
          <code>handmux agent status {item.name}</code>
        </div>
      ))}
      {agentIntegrations.items.filter((item) => item.status === 'not-installed').map((item) => (
        <div key={`missing:${item.name}`}>{t('settings.agent_integration_not_installed_hint', {
          agent: integrationLabel(item),
        })}</div>
      ))}
      {integrationItems.filter(item => item.managed === false && item.status === 'ready').map(item => (
        <div key={`builtin:${item.name}`}>{t('settings.agent_integration_builtin_hint', {agent:integrationLabel(item)})}</div>
      ))}
      {agentIntegrations.items.filter((item) => item.reason === 'initialize-first').map((item) => (
        <div key={`initialize:${item.name}`}>
          {t('settings.agent_integration_initialize_first_hint', {
            agent: integrationLabel(item),
          })}
        </div>
      ))}
    </>
  ) : null;

  const detectedLabel = detectedDevice ? t(`settings.device_mode_${detectedDevice}`) : null;
  const deviceLabel = t(`settings.device_mode_${deviceMode}`);
  const index = ['general','terminal','chat','agent_integration','notifications','voice','about'];
  const rootContent = (
    <>
      {workspaceProtection?.status === 'degraded' && (
        <div className="settings-page-alert" role="status">
          <strong>{t('workspace.protectionTitle')}</strong>
          <span>{t(`workspace.protection.${protectionReason}`)}</span>
          {workspaceProtection.blockedBy && <span><code>{workspaceProtection.blockedBy}</code></span>}
        </div>
      )}
      {(!isTrustedDeviceEnabled() || !isTrustedOriginEnabled()) && (
        <div className="settings-page-alert device-security-banner" role="status">
          <strong>{t('devices.insecureTitle')}</strong>
          <span>{t('devices.insecureHint')}</span>
          <button type="button" className="settings-page-inline-action" onClick={() => openPage('devices')}>{t('devices.openSecurity')}</button>
        </div>
      )}

      <SettingsGroup title={t('settings.group_general')}>
        <SettingsNavRow label={t('devices.title')} value={t(isTrustedDeviceEnabled() && isTrustedOriginEnabled() ? 'devices.protectionEnabled' : isTrustedDeviceEnabled() || isTrustedOriginEnabled() ? 'devices.protectionPartial' : 'devices.protectionDisabled')} valueTone={isTrustedDeviceEnabled() && isTrustedOriginEnabled() ? 'good' : isTrustedDeviceEnabled() || isTrustedOriginEnabled() ? 'warn' : 'bad'} onClick={() => openPage('devices')} />
        {onOpenRecovery && <SettingsNavRow label={t('workspace.title')} value={recoveryStatus} onClick={onOpenRecovery} />}
        <SettingsNavRow label={t('settings.language')} value={languageLabel} onClick={() => openPage('language')} />
        <SettingsNavRow label={t('settings.chat_tone')} value={t(`settings.chat_tone_${chatTone}`)}
          onClick={() => openPage('tone')} />
        <SettingsNavRow label={t('settings.device_mode')}
          value={deviceMode === 'auto' && detectedLabel ? `${deviceLabel} · ${detectedLabel}` : deviceLabel}
          onClick={() => openPage('deviceMode')} />
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_terminal')} footer={t('settings.path_highlight_hint')}>
        <SettingsNavRow label={t('settings.terminal_font_size')} value={terminalFontLabel}
          onClick={() => openPage('terminalFont')} />
        <SettingsNavRow label={t('settings.terminal_transport')}
          value={t(`settings.terminal_transport_${terminalTransport}`)} onClick={() => openPage('transport')} />
        <SettingsSwitchRow label={t('settings.path_highlight')} checked={docHl}
          onChange={(event) => toggleDocHl(event.target.checked)} />
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_chat')}>
        <SettingsNavRow label={t('settings.conversation_font_size')} value={conversationFontLabel}
          onClick={() => openPage('conversationFont')} />
        {conversationAgents.map((agent) => (
          <SettingsSwitchRow key={agent.id}
            label={<span className="settings-conversation-agent-label">
              <span className="settings-conversation-agent-name">
                {t('settings.conversation_view_agent', { agent: agent.label })}
              </span>
              {agent.experimental && <span className="settings-conversation-experimental">
                {t('settings.experimental')}
              </span>}
            </span>}
            checked={agent.enabled}
            onChange={(event) => onConversationAgentEnabled(agent.id, event.target.checked)} />
        ))}
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_agent_integration')} footer={integrationFooter}>
        {!integrationItems.length && agentIntegrations?.status !== 'error' &&
          <div className="settings-page-row" role="status">
            {t(agentIntegrations?.status === 'ready' ? 'settings.agent_integration_empty' : 'settings.agent_integration_loading')}
          </div>}
        {integrationItems.map((item) => {
          const action = item.managed === false || item.reason === 'initialize-first' ? undefined
            : item.status === 'not-enabled'
            ? t('settings.agent_integration_enable')
            : item.status === 'needs-repair' ? t('settings.agent_integration_repair') : undefined;
          return <AgentIntegrationRow key={item.name} label={integrationLabel(item)}
            status={t(`settings.agent_integration_status_${item.status.replace('-', '_')}`)}
            {...(action ? { action } : {})} busy={agentIntegrations?.busy === item.name}
            disabled={Boolean(agentIntegrations?.busy)}
            onAction={() => { if (agentIntegrations) void agentIntegrations.enable(item.name); }} />;
        })}
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_notifications')} footer={notifyMsg || (
        notificationsSupported ? t('settings.push_hint') : t('settings.push_unsupported')
      )}>
        <SettingsSwitchRow label={t('settings.push_notifications')} checked={notify}
          disabled={!notificationsSupported || notifyBusy} busy={notifyBusy} onChange={changeNotify} />
        <SettingsNavRow label={t('settings.script_push')} value={t('settings.script_push_open')}
          disabled={!notificationsSupported} onClick={openScriptPush} />
        <SettingsNavRow label={t('pushInbox.title')} dot={notifUnread} onClick={() => onOpenInbox?.()} />
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_voice')}
        footer={voiceEnabled === false ? t('settings.voice_setup_hint') : null}>
        <SettingsValueRow label={t('settings.voice_enabled')} value={voiceEnabledLabel} />
        {voiceEnabled && <>
          <SettingsValueRow label={t('settings.voice_provider')} value={voiceProviderLabel} />
          {voiceFillerFilterSupported ? (
            <SettingsLevelSlider label={t('settings.voice_filler_filter')} value={voiceFillerFilter}
              onChange={changeVoiceFillerFilter} />
          ) : (
            <SettingsValueRow label={t('settings.voice_filler_filter')}
              value={t('settings.voice_not_supported')} />
          )}
        </>}
      </SettingsGroup>

      <SettingsGroup title={t('settings.group_about')}
        footer={updateInfo?.updateAvailable ? <UpdateNotice updateInfo={updateInfo} /> : null}>
        <SettingsValueRow label={t('settings.version')}
          value={updateInfo?.current ? `v${updateInfo.current}` : '—'} dot={!!updateInfo?.updateAvailable} />
        <SettingsNavRow label={t('settings.view_changelog')} dot={changelogUnread} onClick={onOpenChangelog} />
        <SettingsNavRow label={t('diagnostics.title')} onClick={() => openPage('diagnostics')} />
        <SettingsNavRow label={t('settings.feedback')} onClick={() => openPage('feedback')} />
        <button type="button" className="settings-page-row settings-page-danger-action" onClick={onLogout}>
          <span className="settings-page-row-label">{t('drawer.logout')}</span>
        </button>
        <button type="button" className="settings-page-row settings-page-text-action" onClick={onReloadApp}>
          <span className="settings-page-row-label">{t('settings.reload_app')}</span>
        </button>
      </SettingsGroup>
    </>
  );

  const detailContent: Record<DetailPage, ReactNode> = {
    diagnostics: <DiagnosticsPage serverVersion={updateInfo?.current} />,
    language: (
      <SettingsChoiceGroup label={t('settings.language')} value={getLangCode()} onChange={setLang}
        options={AVAILABLE.map((language) => ({ value: language.code, label: language.label }))} />
    ),
    terminalFont: (
      <section className="settings-detail-card settings-font-card">
        <div className="settings-font-value">{terminalFontLabel}</div>
        <div className="settings-font-controls" role="group" aria-label={t('settings.terminal_font_size')}>
          <button type="button" onClick={() => stepFont(-1)}
            aria-label={t('settings.terminal_font_decrease')}>A−</button>
          <button type="button" onClick={() => stepFont(1)}
            aria-label={t('settings.terminal_font_increase')}>A+</button>
          <button type="button" className={terminalFont?.auto ? 'selected' : ''} onClick={autoFont}
            aria-pressed={!!terminalFont?.auto}>{t('settings.terminal_font_auto')}</button>
        </div>
        <p>{t('settings.terminal_font_auto_title')}</p>
      </section>
    ),
    conversationFont: (
      <section className="settings-detail-card settings-font-card">
        <div className="settings-font-value">{conversationFontLabel}</div>
        <div className="settings-font-controls" role="group" aria-label={t('settings.conversation_font_size')}>
          <button type="button" onClick={() => stepConversationFont(-1)}
            disabled={conversationFontIndex <= 0}
            aria-label={t('settings.conversation_font_decrease')}>A−</button>
          <button type="button" onClick={() => stepConversationFont(1)}
            disabled={conversationFontIndex >= CONVERSATION_FONT_SIZES.length - 1}
            aria-label={t('settings.conversation_font_increase')}>A+</button>
          <button type="button"
            className={conversationFontSize === DEFAULT_CONVERSATION_FONT_SIZE ? 'selected' : ''}
            onClick={() => onConversationFontSize(DEFAULT_CONVERSATION_FONT_SIZE)}
            aria-pressed={conversationFontSize === DEFAULT_CONVERSATION_FONT_SIZE}>
            {t('settings.conversation_font_default')}
          </button>
        </div>
        <p>{t('settings.conversation_font_hint')}</p>
      </section>
    ),
    deviceMode: (
      <>
        <SettingsChoiceGroup label={t('settings.device_mode')} value={deviceMode} onChange={onDeviceMode}
          options={DEVICE_MODES.map((mode) => ({
            value: mode, label: t(`settings.device_mode_${mode}`),
          }))} />
        {detectedLabel && <p className="settings-detail-note" role="status">
          {t('settings.device_mode_detected', {device: detectedLabel})}
        </p>}
        <p className="settings-detail-note">{t('settings.device_mode_hint')}</p>
        {device === 'desktop' && <section className="settings-page-group">
          <h2>{density.label}</h2>
          <SettingsChoiceGroup label={density.label} value={density.value} onChange={density.change}
            options={density.options} />
        </section>}
      </>
    ),
    transport: (
      <>
        <SettingsChoiceGroup label={t('settings.terminal_transport')} value={terminalTransport}
          onChange={onTerminalTransport} options={TERMINAL_TRANSPORTS.map((mode) => ({
            value: mode, label: t(`settings.terminal_transport_${mode}`),
          }))} />
        <p className="settings-detail-note">{t('settings.terminal_transport_hint')}</p>
        {terminalTransport === 'snapshot' && (
          <section className="settings-page-group settings-detail-group">
            <h2>{t('settings.snapshot_interval')}</h2>
            <SettingsChoiceGroup label={t('settings.snapshot_interval')} value={snapshotInterval}
              onChange={onSnapshotInterval} options={SNAPSHOT_INTERVALS.map((intervalMs) => ({
                value: intervalMs,
                label: `${(intervalMs / 1000).toFixed(intervalMs % 1000 ? 1 : 0)}s`,
              }))} />
            <p className="settings-page-footer">{t('settings.snapshot_interval_hint')}</p>
          </section>
        )}
      </>
    ),
    tone: (
      <>
        <SettingsChoiceGroup label={t('settings.chat_tone')} value={chatTone} onChange={onChatTone}
          options={CHAT_TONES.map((tone) => ({
            value: tone, label: <span className="theme-option">
              <span aria-hidden="true" className="theme-swatch chat-tone-surface" data-chat-tone={tone} />
              {t(`settings.chat_tone_${tone}`)}
            </span>,
          }))} />
        <div className="settings-page-list theme-terminal-option">
          <SettingsSwitchRow label={t('settings.terminal_classic')} checked={terminalClassic}
            onChange={event => onTerminalClassic(event.target.checked)} />
        </div>
        <p className="settings-detail-note">{t('settings.chat_tone_hint')}</p>
      </>
    ),
    feedback: (
      <>
        <div className="settings-page-list">
          <SettingsLinkRow label={t('settings.feedback_issues')} href="https://github.com/handmux/handmux/issues" />
          {getLangCode().startsWith('zh') && (
            <SettingsLinkRow label={t('settings.feedback_group')} href="https://handmux.com/#community" />
          )}
        </div>
        <p className="settings-detail-note">{t('settings.feedback_hint')}</p>
      </>
    ),
    script: <PushScriptContent pushKey={scriptPushKey} notifyOn={notify} loading={loadingKey} />,
    devices: <DeviceManagement onLoggedOut={onDeviceLoggedOut} onOpenHistory={() => openPage('deviceHistory')} />,
    deviceHistory: <DeviceManagement onLoggedOut={onDeviceLoggedOut} historyPage />,
  };

  return (
    <>
    {device === 'desktop' && <div className="settings-page-shield" aria-hidden="true"
      onClick={() => { if (!recoveryOpen && !notifyDisableConfirm) onClose(); }} />}
    <div ref={dialog} className="settings-page" data-device={device}
      onKeyDown={event => {
        if (device !== 'desktop' || event.key !== 'Tab' || event.defaultPrevented
          || !event.currentTarget.contains(event.target as Node)) return;
        const panel = (event.target as Element).closest<HTMLElement>('[aria-modal="true"]');
        wrapModalTab(panel ?? event.currentTarget, event, { navigateWithin: true });
      }} {...(recoveryOpen ? { inert: '' as const } : {})} aria-hidden={recoveryOpen} role="dialog" aria-label={t('settings.title')} aria-modal="true">
      <SettingsHeader root={page === 'root'} close={device === 'desktop' ? onClose : undefined} title={page === 'root' ? t('settings.title') : t(DETAIL_TITLE[page])}
        onBack={page === 'root' ? onClose : page === 'deviceHistory' ? () => setPage('devices') : backToRoot} />
      {(device === 'desktop' || device === 'tablet') && page === 'root' && (
        <nav className="settings-index" aria-label={t('settings.title')}>
          {index.map((name, i) => <button type="button" key={name} onClick={() => {
            const section = bodyRef.current?.querySelectorAll<HTMLElement>('.settings-page-group')[i];
            if (!section) return;
            section.tabIndex = -1;
            section.focus({ preventScroll: true });
            section.scrollIntoView({ block: 'start' });
          }}>{t('settings.group_' + name)}</button>)}
        </nav>
      )}
      <div ref={bodyRef} className="settings-page-body">
        <main className={`settings-page-content${page === 'root' ? '' : ' detail'}`}>
          {page === 'root' ? rootContent : detailContent[page]}
        </main>
      </div>
      {notifyDisableConfirm && (
        <div className="settings-confirm-backdrop" onClick={() => setNotifyDisableConfirm(false)}>
          <div className="settings-confirm" role="alertdialog" aria-modal="true"
            aria-labelledby="settings-notify-disable-title" aria-describedby="settings-notify-disable-hint"
            onClick={(event) => event.stopPropagation()}>
            <h2 id="settings-notify-disable-title">{t('settings.notify_disable_title')}</h2>
            <p id="settings-notify-disable-hint">{t('settings.notify_disable_hint')}</p>
            <div className="settings-confirm-actions">
              <button type="button" autoFocus onClick={() => setNotifyDisableConfirm(false)}>{t('common.cancel')}</button>
              <button type="button" className="danger" onClick={confirmDisableNotify}>
                {t('settings.notify_disable_confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
