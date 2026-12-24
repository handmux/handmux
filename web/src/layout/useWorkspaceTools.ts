import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { useBrowser } from '../hooks/useBrowser.js';
import { useProjectDirectoryTool } from '../projectTask/useProjectDirectoryTool.js';
import { workspaceToolPresentation, type WorkspaceTool } from './workspaceToolPresentation.js';

interface WorkspaceToolsOptions {
  enabled: boolean;
  desktop?: boolean;
  docked: boolean;
  settingsOpen: boolean;
  projectSettingsOpen: boolean;
  owner: string | null;
  rootPath: string | null;
  message: string | null;
  navigation: string;
  visibleProjectPageId: string | null;
  browser: ReturnType<typeof useBrowser>;
  invalidateDocumentOpen: () => void;
  activateHome: () => void;
  refreshDocument: () => void;
}

// Toolbar, document links, incoming shares and browser consent all enter the
// same tool host. Document contents and browser tabs live outside its lifetime.
export function useWorkspaceTools({
  enabled, desktop = false, docked, settingsOpen, projectSettingsOpen, owner, rootPath, message, navigation, visibleProjectPageId,
  browser, invalidateDocumentOpen, activateHome, refreshDocument,
}: WorkspaceToolsOptions) {
  const directory = useProjectDirectoryTool(owner, rootPath, message, docked, navigation);
  const [directFilesOpen, setFileManagerOpen] = useState(false);
  const [sessionGitOpen, setSessionGitOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [guidelineLinkOpen, setGuidelineLinkOpen] = useState(false);
  const guidelineOwner = useRef<string | null>(null);
  const lastFilesProject = useRef<string | null>(null);
  const previousOwner = useRef(owner);
  const filesOpen = directFilesOpen || directory.kind === 'files';
  const gitOpen = sessionGitOpen || directory.kind === 'git';
  const guideline = directFilesOpen && !!visibleProjectPageId && guidelineOwner.current === visibleProjectPageId;
  const presentation = workspaceToolPresentation({
    enabled, docked, settingsOpen, projectSettingsOpen, filesOpen, gitOpen, guideline, guidelineLinkOpen, expanded,
    browserOpen: browser.open, consentOpen: browser.consentOpen,
  });
  useLayoutEffect(() => {
    if (!guideline || (!browser.open && !browser.consentOpen)) setGuidelineLinkOpen(false);
  }, [guideline, browser.open, browser.consentOpen]);
  const { activeTool } = presentation;
  const collapse = useCallback(() => setExpanded(false), []);
  useLayoutEffect(() => { if (!activeTool) collapse(); }, [activeTool, collapse]);

  const closeDirectFiles = () => {
    invalidateDocumentOpen();
    setFileManagerOpen(false);
  };
  const closeFiles = () => {
    closeDirectFiles();
    if (!guideline && directory.kind === 'files') directory.close();
  };
  const closeGit = () => {
    setSessionGitOpen(false);
    if (directory.kind === 'git') directory.close();
  };
  const closeBrowser = () => {
    if (browser.consentOpen) browser.cancelAccess();
    void browser.setOpen(false);
  };
  const reopenFiles = () => {
    invalidateDocumentOpen();
    if (owner) {
      if (!docked || lastFilesProject.current !== owner) activateHome();
      lastFilesProject.current = owner;
      directory.open('files');
    } else {
      setFileManagerOpen(true);
      refreshDocument();
    }
  };
  const openTool = (kind: WorkspaceTool, toggle = false) => {
    if (kind === 'browser') {
      // Keep the current tool until the browser's proxy or consent state is ready.
      if (toggle && activeTool === kind) closeBrowser();
      else void browser.setOpen(true);
      return;
    }
    if (docked) {
      closeBrowser();
      if (filesOpen) closeFiles();
      if (gitOpen) closeGit();
      if (toggle && activeTool === kind) return;
    }
    if (kind === 'files') reopenFiles();
    else if (owner) directory.open('git');
    else setSessionGitOpen(true);
  };

  useLayoutEffect(() => {
    if (!directFilesOpen) {
      guidelineOwner.current = null;
    } else if (guidelineOwner.current && guidelineOwner.current !== visibleProjectPageId) {
      guidelineOwner.current = null;
      closeDirectFiles();
    }
  }, [visibleProjectPageId, directFilesOpen]);

  // Reconcile tools opened outside the toolbar. A workspace change restores
  // only the destination project's directory choice, never an outgoing tab.
  useLayoutEffect(() => {
    const changed = previousOwner.current !== owner;
    previousOwner.current = owner;
    if (!docked) return;
    if (changed) {
      if (directFilesOpen) closeDirectFiles();
      setSessionGitOpen(false);
      closeBrowser();
      lastFilesProject.current = null;
      if (directory.kind === 'files') activateHome();
    } else if (!guideline && activeTool === 'browser') {
      if (filesOpen) closeFiles();
      if (gitOpen) closeGit();
    } else if (!guideline && directFilesOpen && gitOpen) closeGit();
  }, [owner, docked, activeTool, directFilesOpen, guideline, gitOpen, filesOpen]);

  return {
    ...presentation, desktop, openTool, closeFiles, closeGit, collapse,
    toggleExpanded: () => setExpanded(value => !value),
    projectFiles: docked || directory.kind === 'files' ? directory.directory : null,
    projectGit: docked || directory.kind === 'git' ? directory.directory : null,
    browserModel: presentation.browser.open === browser.open && presentation.browser.consentOpen === browser.consentOpen
      ? browser : { ...browser, open: presentation.browser.open, consentOpen: presentation.browser.consentOpen },
    guideline, setFileManagerOpen,
    revealGuidelineLink: () => setGuidelineLinkOpen(true),
    beginGuideline: () => { guidelineOwner.current = visibleProjectPageId; },
    prepareDocument: () => {
      if (docked && !guidelineOwner.current) closeBrowser();
      // A failed guideline open must restore the previous docked directory.
      return guidelineOwner.current ? directFilesOpen : filesOpen;
    },
    openShare: () => {
      if (docked) closeBrowser();
      invalidateDocumentOpen();
      activateHome();
      setFileManagerOpen(true);
    },
  };
}
