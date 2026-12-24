export type WorkspaceTool = 'files' | 'git' | 'browser';

interface ToolState {
  enabled: boolean;
  docked: boolean;
  settingsOpen: boolean;
  projectSettingsOpen: boolean;
  guidelineLinkOpen: boolean;
  filesOpen: boolean;
  gitOpen: boolean;
  browserOpen: boolean;
  consentOpen: boolean;
  guideline: boolean;
  expanded: boolean;
}

// A single-column tool owns a history layer. A docked tool leaves input and
// navigation with the workspace unless the user expands it over the content.
function surface(open: boolean, docked: boolean) {
  return { open, docked, ownsHistory: open && !docked };
}

export function workspaceToolPresentation(state: ToolState) {
  const { docked, settingsOpen, filesOpen, gitOpen, browserOpen, consentOpen, guideline, expanded } = state;
  // Resizing while Settings is open must not push a tool sheet above it.
  const visible = state.enabled && (docked || !settingsOpen);
  const workspaceVisible = visible && (docked || !state.projectSettingsOpen);
  // An explicitly followed link must appear above the full-screen guideline
  // even on wide screens. An already-open browser stays behind the reader.
  const guidelineLink = guideline && state.guidelineLinkOpen;
  const browserDocked = docked && !guidelineLink;
  const activeTool: WorkspaceTool | undefined = !visible || !docked ? undefined
    : browserDocked && (browserOpen || consentOpen) ? 'browser'
    : filesOpen && !guideline ? 'files'
    : gitOpen ? 'git'
    : undefined;

  // A resize may put the previous dock behind project settings. Only the
  // guideline itself and links explicitly opened from it can cover that sheet.
  const showFiles = guideline ? visible : workspaceVisible && (!docked || activeTool === 'files');
  const files = surface(showFiles && filesOpen, docked && !guideline);
  const git = surface(workspaceVisible && (docked ? activeTool === 'git' : gitOpen), docked);
  const showBrowser = workspaceVisible || (visible && guidelineLink);
  // Consent is modal on a phone but does not register a browser page in history.
  const browser = {
    ...surface(showBrowser && browserOpen, browserDocked),
    consentOpen: showBrowser && consentOpen,
    modal: showBrowser && !browserDocked && (browserOpen || consentOpen),
  };
  return { activeTool, toolExpanded: !!activeTool && expanded, files, git, browser };
}
