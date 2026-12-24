import { useState, useCallback, useRef } from 'react';
import { type NewWindowTarget, type RenameTarget } from './windowTargets.js';
import type { useProjectForms } from '../project/useProjectForms.js';

interface Inputs {
  forms: Pick<ReturnType<typeof useProjectForms>, 'closeProjectNewTerminal' | 'newWindowGenerationRef'>;
}

export function useWindowDialogs({ forms }: Inputs) {
  const { closeProjectNewTerminal } = forms;

  const [newWinOpen, setNewWinOpen] = useState(false);

  const [newWindowTarget, setNewWindowTarget] = useState<NewWindowTarget | null>(null);
  const { newWindowGenerationRef } = forms;
  const newWindowTargetRef = useRef<NewWindowTarget | null>(null);
  const openNewWindowTarget = useCallback((target: NewWindowTarget) => {
    newWindowGenerationRef.current++;
    newWindowTargetRef.current = target;
    setNewWindowTarget(target);
    setNewWinOpen(true);
  }, []);
  const closeNewWindow = useCallback(() => {
    newWindowTargetRef.current = null;
    setNewWinOpen(false);
    setNewWindowTarget(null);
    closeProjectNewTerminal();
  }, [closeProjectNewTerminal]);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null); // { kind:'session'|'window', id, name } | null

  return {
    newWinOpen, closeNewWindow, renameTarget, setRenameTarget, newWindowTarget, newWindowTargetRef,
    openNewWindowTarget, newWindowGenerationRef,
  };
}
