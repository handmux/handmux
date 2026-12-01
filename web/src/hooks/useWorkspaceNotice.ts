import {useEffect, useRef, useState} from 'react';

export interface WorkspaceFailure {
  key: string;
  message: string;
  retry: (() => void | Promise<unknown>) | null;
  pending?: boolean;
}

export function useWorkspaceNotice(failures: WorkspaceFailure[], slotOccupied: boolean) {
  const previous = useRef(new Set<string>());
  const latest = useRef(failures);
  latest.current = failures;
  const [visible, setVisible] = useState<{key: string} | null>(null);

  useEffect(() => {
    const freshIndex = failures.findIndex(failure => !failure.pending && !previous.current.has(failure.key));
    previous.current = new Set(failures
      .filter(failure => !failure.pending || previous.current.has(failure.key))
      .map(failure => failure.key));
    const fresh = failures[freshIndex];
    if (fresh) setVisible(current => {
      const currentIndex = failures.findIndex(failure => failure.key === current?.key);
      return currentIndex >= 0 && currentIndex < freshIndex ? current : {key: fresh.key};
    });
  }, [failures]);

  const notice = visible && failures.find(failure => failure.key === visible.key);
  useEffect(() => {
    if (!visible || slotOccupied) return;
    const timer = setTimeout(() => setVisible(null), 4000);
    return () => clearTimeout(timer);
  }, [visible, slotOccupied]);

  const retry = async (failure: WorkspaceFailure): Promise<void> => {
    if (!failure.retry || !latest.current.includes(failure)) return;
    setVisible(current => current?.key === failure.key ? null : current);
    await failure.retry();
    // A failed explicit retry earns a new notice even if the underlying read kept its old error.
    if (latest.current.some(current => current.key === failure.key)) {
      setVisible(current => current ?? {key: failure.key});
    }
  };

  return {notice, retry};
}
