import { useEffect, useState } from 'react';

export function useRestartNotice() {
  const [restartToast, setRestartToast] = useState<string | null>(null);

  useEffect(() => {
    if (!restartToast) return;
    const id = setTimeout(() => setRestartToast(null), 4000);
    return () => clearTimeout(id);
  }, [restartToast]);

  return {
    setRestartToast, restartToast,
  };
}
