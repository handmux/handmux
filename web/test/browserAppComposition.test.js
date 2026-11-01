import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const source = readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const surfaceHost = readFileSync(path.resolve(process.cwd(), 'src/components/PaneSurfaceHost.tsx'), 'utf8');
const composer = readFileSync(path.resolve(process.cwd(), 'src/components/AgentConversationComposer.tsx'), 'utf8');
const styles = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');

describe('built-in browser App composition', () => {
  it('routes each pane through one keyed Surface bundle with distinct view and controls identities', () => {
    expect(source).toContain("import PaneSurfaceHost from './components/PaneSurfaceHost.jsx'");
    expect(source).toContain('const paneSurfaceOwnerKey =');
    expect(source).toContain('<PaneSurfaceHost');
    expect(source).toContain('primary={displayWorkspace.paneId && (');
    expect(source).toContain('controls={chatLens ? (');
    expect(source).toContain('key={`conversation-view\\0');
    expect(surfaceHost).toContain('key={`controls\\0${controlsKey}`}');
  });

  it('keeps chat composer lifetime independent from topology revisions', () => {
    const controlsKeyBlock = source.match(
      /const paneSurfaceControlsKey =([\s\S]*?)const completedEntryRequest =/,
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
    expect(source).toMatch(/const chatLens = lens === 'chat'\s*&& \(projectAgent\.selection \? projectChatAllowed\s*: \(currentPaneIdentityPending \|\| conversationEnabled \|\| recoveryLookupUncertain/);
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
    // Lens restoration stays in render; the only layout effect is the explicit opacity entrance.
    const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const effects = [];
    const findEffects = node => {
      if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useLayoutEffect') effects.push(node);
      ts.forEachChild(node, findEffects);
    };
    findEffects(ast);
    expect(effects).toHaveLength(1);
    expect(effects[0].arguments[1].getText(ast)).toBe('[perspectiveSwitchRevision, rootView]');
    const calls = [], writes = [];
    const inspectEffect = node => {
      if (ts.isCallExpression(node)) calls.push(node);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) writes.push(node.left.getText(ast));
      ts.forEachChild(node, inspectEffect);
    };
    inspectEffect(effects[0].arguments[0]);
    expect(calls.every(call => ts.isPropertyAccessExpression(call.expression)
      && ['matchMedia', 'querySelectorAll', 'forEach', 'push', 'animate', 'cancel'].includes(call.expression.name.text))).toBe(true);
    expect(writes).toEqual(['animatedPerspectiveRevision.current']);
    const entrance = calls.find(call => call.expression.name?.text === 'animate');
    expect(entrance?.arguments[0].getText(ast).replace(/\s/g, '')).toBe('[{opacity:0},{opacity:1}]');
  });

  it('pins a confirmed activation through the shell gap and avoids sessionless controls', () => {
    expect(source).toContain('currentPaneAgent(current, states, conversationActivationOwnershipPin)');
    expect(source).toContain('useConversationActivationTarget({');
    expect(source).toContain('activationPending && !currentAgentRun?.sessionId');
    expect(source).toContain('clearConversationActivation();');
    expect(source).toContain('&& !!currentAgentRun?.sessionId');
    expect(source).toContain('chatLens && conversationControlsEnabled ? normalizedConversationRun : null');
    expect(source).toContain('chatLens && conversationControlsEnabled && !!normalizedConversationRun');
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
    expect(source).toContain('waiting={currentKind === \'permission\'}');
  });

  it('creates a one-shot completed-answer entry only after a done inbox row opens successfully', () => {
    expect(source).toContain("if (opened && row.view === 'done')");
    expect(source).toMatch(/setCompletedChatEntry\(\{\s*paneId: row\.pane,\s*session: row\.session,\s*window: row\.window,/);
    expect(source).toContain('completedEntryRequest={completedEntryRequest}');
    expect(source).toContain('onCompletedEntryConsumed={consumeCompletedChatEntry}');
  });

  it('mounts one global browser model and its sheet', () => {
    expect(source).toContain("import BrowserSheet from './components/BrowserSheet.jsx'");
    expect(source).toContain("import { useBrowser } from './hooks/useBrowser.js'");
    expect(source).toMatch(/const browser = useBrowser\(\{ enabled: !needToken, browserProxy: !!serverConfig\?\.browserProxy \}\)/);
    expect(source).toContain('<BrowserSheet browser={browser} staticPreview={staticPreview} />');
    expect(source).toContain('historyActive: browser.historyActive && !staticPreview.selected');
    expect(source).toMatch(/switchTab: \(\) => \{\s*staticPreview\.deactivate\(\);\s*browser\.switchTab\('history'\)/);
  });

  it('renders the browser toolbar entry unconditionally', () => {
    const browserEntryIndex = source.indexOf('className={`topbar-icon browser-entry');
    expect(browserEntryIndex).toBeGreaterThan(-1);
    expect(source.slice(browserEntryIndex, browserEntryIndex + 240))
      .toContain('onClick={() => browser.setOpen(true)}');
    expect(source).not.toMatch(/\{shownPreview && \(\s*<button className="topbar-icon preview-live"/);
    expect(browserEntryIndex).toBeLessThan(source.indexOf('aria-label={t(\'app.files\')}'));
    expect(source.slice(
      browserEntryIndex,
      source.indexOf('aria-label={t(\'app.files\')}'),
    )).not.toContain('aria-label={t(\'usage.title\')}');
  });

  it('shows device-tab status on the browser entry with proxy precedence', () => {
    expect(source).toMatch(/const browserStatus = browserEntryStatus\(\[\s*\.\.\.browser\.tabs,[\s\S]*mode: 'static'/);
    expect(source).toContain("className={`topbar-icon browser-entry${browserStatus ? ` ${browserStatus}` : ''}`}");
    expect(source).not.toContain('browser-entry-status-dot');
    expect(styles).not.toContain('.browser-entry-status-dot');
    expect(styles).toMatch(/\.browser-entry\.direct\s*>\s*svg\s*\{[^}]*color:\s*var\(--blue\)/);
    expect(styles).toMatch(/\.browser-entry\.proxy\s*>\s*svg\s*\{[^}]*color:\s*#d9b44a/);
    expect(styles).toMatch(/\.browser-entry\.static\s*>\s*svg\s*\{[^}]*color:\s*var\(--green\)/);
  });

  it('routes confirmed terminal web links into the built-in browser', () => {
    expect(source).toContain('await browser.openUrl(p.raw, { mode, signal: controller.signal })');
    expect(source).toContain('modeChoices={true}');
    expect(source).toContain('proxyAvailable={browser.proxyAvailable}');
    expect(source).toContain('const [localUrlBusyMode, setLocalUrlBusyMode] = useState');
    expect(source).toContain('busyMode={localUrlBusyMode}');
    expect(source).not.toContain('if (!p || localUrlOpeningRef.current) return');
    expect(source).toMatch(/const p = localUrlPrompt;[\s\S]*?localUrlAbortRef\.current\?\.abort\(\);[\s\S]*?const controller = new AbortController\(\)/);
    expect(source).toContain('allowRepeat={true}');
    expect(source).not.toContain('startUrlPreview({');
    expect(source).not.toContain('disabled={!dynamicEnabled}');
  });

  it('keeps the loading progress visual while page interaction remains available', () => {
    const rule = styles.match(/\.browser-page-loading\s*\{([^}]+)\}/)?.[1] || '';
    expect(rule).toContain('pointer-events: none');
    expect(rule).not.toContain('touch-action: none');
  });

  // App is too heavy to mount here, so these are source-shape assertions like the rest of this file. The
  // contract: openAbsDoc reveals the sheet to show the loading page, and a failed open must undo that
  // reveal — closing only the tab stranded the user on a file listing with the recovery prompt on top.
  it('takes a failed doc open back out of the viewer sheet it revealed', () => {
    const attempt = source.match(/const sheetWasOpen = fileManagerOpen;[\s\S]*?\n  \};/)?.at(0);
    expect(attempt).toBeTruthy();
    expect(attempt).toContain('setFileManagerOpen(true)'); // the reveal the loading page needs
    expect(attempt).toContain('docTabs.closeTab(abs)'); // the dead tab goes either way
    expect(attempt).toMatch(/if \(!sheetWasOpen\) setFileManagerOpen\(false\)/);
  });
});
