import { useState } from 'react';
import { useExitConfirm } from '../hooks/useExitConfirm.js';
import type { useAccessState } from './useAccessState.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useExitGuard({ access }: Inputs) {
  const { needToken } = access;

  const [exitHint, setExitHint] = useState(false); // "press Back again to exit" hint (double-back guard)
  // Install root protection before the page/overlay history levels, including cold direct entries.
  useExitConfirm(!needToken, setExitHint);

  return {
    exitHint,
  };
}
