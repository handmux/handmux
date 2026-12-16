import { useEffect, useMemo, useState } from 'react';
import { codeLanguage, type CodeLanguage } from './codeLanguage.js';
import { loadHighlighter, type Highlighter } from './codeHighlightCore.js';
import './codeHighlight.css';

export { codeLanguage };
export { MAX_HIGHLIGHT_CHARS } from './codeHighlightCore.js';

const pending = new Map<CodeLanguage, Promise<Highlighter>>();

export function useCodeHighlighter(name: string): Highlighter | null {
  const language = codeLanguage(name);
  const [ready, setReady] = useState<{ language: CodeLanguage; highlight: Highlighter }>();
  useEffect(() => {
    if (!language) return;
    let active = true;
    let request = pending.get(language);
    if (!request) {
      request = loadHighlighter(language);
      pending.set(language, request);
    }
    void request.then(highlight => {
      if (active) setReady({ language, highlight });
    }, () => {
      if (pending.get(language) === request) pending.delete(language);
    });
    return () => { active = false; };
  }, [language]);
  return ready?.language === language ? ready.highlight : null;
}

// Keep large document parsing off the UI thread. Only one file owns a worker,
// so switching files can terminate even a slow synchronous grammar immediately.
export function useHighlightedSource(name: string, source: string): string | null {
  const background = source.length > 8 * 1024;
  const language = background ? codeLanguage(name) : null;
  const highlight = useCodeHighlighter(background ? '' : name);
  const inline = useMemo(() => highlight?.(source) ?? null, [highlight, source]);
  const [result, setResult] = useState<{ language: CodeLanguage; source: string; html: string } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!language || typeof Worker === 'undefined') return;
    let worker: Worker;
    try {
      worker = new Worker(new URL('./codeHighlight.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      return; // A blocked worker leaves the original numbered source in place.
    }
    const stop = () => {
      clearTimeout(timeout);
      worker.onmessage = null;
      worker.terminate();
    };
    const timeout = setTimeout(stop, 5000);
    worker.onerror = worker.onmessageerror = stop;
    worker.onmessage = ({ data }: MessageEvent<string | null>) => {
      stop();
      if (data !== null) setResult({ language, source, html: data });
    };
    worker.postMessage({ language, source });
    return stop;
  }, [language, source]);
  return result?.language === language && result.source === source ? result.html : inline;
}
