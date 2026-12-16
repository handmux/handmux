import { loadHighlighter } from './codeHighlightCore.js';
import type { CodeLanguage } from './codeLanguage.js';

self.onmessage = async ({ data }: MessageEvent<{ language: CodeLanguage; source: string }>) => {
  try {
    const highlight = await loadHighlighter(data.language);
    self.postMessage(highlight(data.source));
  } catch {
    self.postMessage(null);
  }
};
