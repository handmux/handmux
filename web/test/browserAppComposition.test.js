import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const readSource = file => readFileSync(path.resolve(process.cwd(), 'src', file), 'utf8');
const keys = readSource('workspace/surfaceKeys.ts');
const source = [
  'App.tsx', 'app/useResources.ts', 'app/WorkspaceToolbar.tsx', 'app/usePreferences.ts',
  'app/SettingsLayers.tsx', 'workspace/useSurface.ts', 'workspace/WorkspaceContent.tsx',
  'features/conversation/ConversationPane.tsx', 'features/conversation/ConversationDock.tsx',
  'features/session/SessionWindowBar.tsx', 'workspace/useWorkspaceStatus.ts',
  'features/project/ProjectWorkspace.tsx', 'layout/useWorkspaceTools.ts',
  'features/inbox/useOpenInboxRow.ts', 'features/conversation/useConversationTarget.ts',
  'features/conversation/useConversationAccess.ts', 'features/conversation/useRecovery.ts',
  'features/conversation/useConversationControls.ts', 'features/conversation/useConversationCommands.ts',
].map(readSource).join('\n');
const surfaceHost = readFileSync(path.resolve(process.cwd(), 'src/components/PaneSurfaceHost.tsx'), 'utf8');
const composer = readFileSync(path.resolve(process.cwd(), 'src/components/AgentConversationComposer.tsx'), 'utf8');
const styles = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');

describe('built-in browser App composition', () => {
  it('routes each pane through one keyed Surface bundle with distinct view and controls identities', () => {
    expect(source).toContain("import PaneSurfaceHost from '../components/PaneSurfaceHost.jsx'");
    expect(keys).toContain('const paneSurfaceOwnerKey =');
    expect(source.match(/<PaneSurfaceHost\b/g)).toHaveLength(1);
    expect(source).toContain('primary={displayWorkspace.paneId && (');
    expect(source).toContain('controls={placeholderPane ? null : chatLens ? (');
    expect(source).toContain('key={`conversation-view\\0');
    expect(surfaceHost).toContain('key={`controls\\0${controlsKey}`}');
  });

  it('keeps chat composer lifetime independent from topology revisions', () => {
    const controlsKeyBlock = keys.match(
      /const paneSurfaceControlsKey =([\s\S]*?)return \{/,
    )?.[1] ?? '';
    const chatControlsKey = controlsKeyBlock.match(/\bchatLens\s*\?\s*([^:]+)\s*:/)?.[1] ?? '';
    expect(chatControlsKey.trim()).toBe("'conversation-controls'");
    expect(controlsKeyBlock).toContain('projectTerminalSurfaceKey ??');
    expect(controlsKeyBlock).toContain('chatLens');
    expect(controlsKeyBlock).toContain('conversation-controls');
    expect(chatControlsKey).not.toContain('controlsRevision');
    expect(composer).not.toContain('composerFocusIntentRef');
  });

  it('keeps the selected chat lens mounted through transient capability failures', () => {
    expect(source).toMatch(/const chatLens = lens === 'chat' && !currentPaneIsPlaceholder && !projectTerminalChatUnsupported\s*&& \(projectAgent\.selection \? projectChatAllowed\s*: \(currentPaneIdentityPending \|\| conversationEnabled \|\| recoveryLookupUncertain/);
    expect(source).not.toMatch(/const chatLens\s*=\s*chatLensAvailable\s*&&/);
    expect(source).toContain('currentAgentDescriptor?.capabilities.conversation === true');
    expect(source).toContain('normalizedConversationIdentity');
    expect(source).not.toMatch(/chatAgent\s*===\s*['"](?:codex|claude|pi)['"]/);
    expect(source).toContain('chatLensEnabled={chatLensAvailable || chatLens}');
    expect(source).toContain('currentAgentDescriptor.capabilities.conversationActivation === true');
    expect(source).toContain('conversationRecoveryForSessionlessPane(');
    expect(source).toContain('authoritativePaneRun,');
    expect(source).toContain('authoritativePaneSession?.agentId');
    expect(source).toMatch(/<ConversationRecoveryGuide operation=\{restartRecoveryGuideVisible \? 'restart' : 'activation'\}\s+controller=\{restartRecoveryGuideVisible \? conversationRestart : conversationRecovery\}/);
    expect(source).toContain('conversationEnabled || recoveryLookupUncertain');
    expect(source).toContain('isAgentConversationEnabled(chatAgent)');
    expect(source).not.toContain("activationRun.agentId === 'codex'");
    expect(source).toContain('<AgentConversationActivationGuide run={activationRun}');
    expect(source).not.toContain('AgentConversationGuideTabs');
    expect(styles).not.toContain('.conversation-guide-tabs');
    expect(styles).toMatch(/\.codex-managed-guide-command code \{[^}]*white-space: nowrap/);
    expect(source).not.toContain('/api/codex/takeover');
    expect(source).not.toContain('codexChatReady');
    expect(source).not.toContain('codexChatLoading');
    expect(source).not.toContain('onInteractiveSlash');
    expect(source).toContain('lensSelection.paneId === displayPaneId');
    // Lens restoration remains render-owned; switching a perspective no longer fades any Surface.
    const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let checked = 0;
    const checkLayoutEffects = node => {
      if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useLayoutEffect') {
        checked += 1;
        const effect = node.arguments[0]?.getText(ast) ?? '';
        expect(effect).not.toMatch(/\b(?:setLens|setLensSelection|animate)\s*\(/);
      }
      ts.forEachChild(node, checkLayoutEffects);
    };
    checkLayoutEffects(ast);
    expect(checked).toBeGreaterThan(0);
  });

  it('pins a confirmed activation through the shell gap and avoids sessionless controls', () => {
    expect(source).toContain('currentPaneAgent(current, states, conversationActivationOwnershipPin)');
    expect(source).toContain('useConversationActivationTarget({');
    expect(source).toContain('activationPending && !currentAgentRun?.sessionId');
    expect(source).toContain('clearConversationActivation();');
    expect(source).toContain('&& !!currentAgentRun?.sessionId');
    expect(source).toContain('const controlsRun = conversationDisplayIdentity && projectLiveReady && conversationControlsEnabled ? normalizedConversationRun : null;');
    expect(source).toContain("useAgentConversationControls(controlsRun, !!controlsRun && observation !== 'paused', onAuthFail,");
  });

  it('uses Catalog-driven Conversation preferences and never provider-specific Settings props', () => {
    expect(source).toContain('.filter((descriptor) => descriptor.capabilities.conversation)');
    expect(source).toContain('experimental: descriptor.capabilityMetadata?.conversation?.experimental === true');
    expect(source).toContain('conversationAgents={conversationAgents}');
    expect(source).toContain('onConversationAgentEnabled={toggleAgentConversation}');
    expect(source).not.toMatch(/claudeChatLensEnabled|codexChatLensEnabled/);
    expect(source).toMatch(/if \(!enabled && agentId === chatAgent && current\?\.paneId\s*&& !projectStartupAvailable\)/);
  });

  it('loads, persists, and passes one conversation font size through Settings to the message view', () => {
    expect(source).toContain('getConversationFontSize, setConversationFontSize');
    expect(source).toContain('useState(getConversationFontSize)');
    expect(source).toContain('setConversationFontSize(size);');
    expect(source).toContain('conversationFontSize={conversationFontSize}');
    expect(source).toContain('onConversationFontSize={pickConversationFontSize}');
    expect(source.match(/conversationFontSize=\{conversationFontSize\}/g)).toHaveLength(2);
  });

  it('keeps a remembered managed identity until takeover is authoritatively available', () => {
    expect(source).toContain('conversationIdentityForActivation(');
    expect(source).toContain('invalidateRememberedConversationOnTakeover(');
    expect(source).toContain("conversationActivation.status === 'ready'");
  });

  it('creates a one-shot completed-answer entry only after a done inbox row opens successfully', () => {
    expect(source).toContain("if (opened && row.view === 'done')");
    expect(source).toMatch(/setCompletedChatEntry\(\{\s*paneId: row\.pane,\s*session: row\.session,\s*window: row\.window,/);
    expect(source).toContain('completedEntryRequest={completedEntryRequest}');
    expect(source).toContain('onCompletedEntryConsumed={consumeCompletedChatEntry}');
  });

  const browser = readFileSync(path.resolve(process.cwd(), 'src/features/browser/useBrowserWorkspace.tsx'), 'utf8');
  const resources = readFileSync(path.resolve(process.cwd(), 'src/layout/useWorkspaceResources.tsx'), 'utf8');

  it('mounts one global browser model and its sheet', () => {
    expect(source).toContain('browserProxy: !!serverConfig?.browserProxy');
    expect(source).toContain('{resources.browserSheet}');
    expect(resources).toContain('useBrowserWorkspace(host.enabled, browserProxy,');
    expect(resources).toContain('useBrowserSheet(web, tools)');
    expect(browser).toContain('const browser = useBrowser({ enabled, browserProxy })');
    expect(browser).toContain('<BrowserSheet browser={tools.browserModel} staticPreview={staticPreview} docked={tools.browser.docked} desktop={tools.desktop} />');
    expect(browser).toContain('open: tools.browser.ownsHistory');
    expect(browser).toContain('historyActive: browser.historyActive && !staticPreview.selected');
    expect(browser).toMatch(/switchTab: \(\) => \{\s*staticPreview\.deactivate\(\);\s*browser\.switchTab\('history'\)/);
  });

  it('shows device-tab status on the browser entry with proxy precedence', () => {
    expect(browser).toMatch(/const browserStatus = browserEntryStatus\(\[\s*\.\.\.browser\.tabs,[\s\S]*mode: 'static'/);
    expect(source).toContain("browserStatus={browserStatus}");
    expect(source).not.toContain('browser-entry-status-dot');
    expect(styles).not.toContain('.browser-entry-status-dot');
    expect(styles).toMatch(/\.browser-entry\.direct\s*>\s*svg\s*\{[^}]*color:\s*var\(--blue\)/);
    expect(styles).toMatch(/\.browser-entry\.proxy\s*>\s*svg\s*\{[^}]*color:\s*#d9b44a/);
    expect(styles).toMatch(/\.browser-entry\.static\s*>\s*svg\s*\{[^}]*color:\s*var\(--green\)/);
  });

  it('routes confirmed terminal web links into the built-in browser', () => {
    const webLink = readFileSync(path.resolve(process.cwd(), 'src/features/browser/useWebLink.tsx'), 'utf8');
    expect(resources).toContain('webLink.show(raw, { x: cx, y: cy })');
    expect(webLink).toContain('await browser.openUrl(p.raw, { mode, signal: controller.signal })');
    expect(webLink).toContain('modeChoices={true}');
    expect(webLink).toContain('proxyAvailable={browser.proxyAvailable}');
    expect(webLink).toContain('const [localUrlBusyMode, setLocalUrlBusyMode] = useState');
    expect(webLink).toContain('busyMode={localUrlBusyMode}');
    expect(webLink).not.toContain('if (!p || localUrlOpeningRef.current) return');
    expect(webLink).toMatch(/const p = localUrlPrompt;[\s\S]*?localUrlAbortRef\.current\?\.abort\(\);[\s\S]*?const controller = new AbortController\(\)/);
    expect(webLink).toContain('allowRepeat={true}');
    expect(webLink).not.toContain('startUrlPreview({');
    expect(webLink).not.toContain('disabled={!dynamicEnabled}');
  });

  it('keeps the loading progress visual while page interaction remains available', () => {
    const rule = styles.match(/\.browser-page-loading\s*\{([^}]+)\}/)?.[1] || '';
    expect(rule).toContain('pointer-events: none');
    expect(rule).not.toContain('touch-action: none');
  });
});
