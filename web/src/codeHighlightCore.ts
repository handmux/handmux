import type { CodeLanguage } from './codeLanguage.js';

export const MAX_HIGHLIGHT_CHARS = 128 * 1024;
export type Highlighter = (text: string) => string | null;

// Explicit imports keep each grammar lazy, with no runtime paths derived from user input.
const grammars = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  dart: () => import('highlight.js/lib/languages/dart'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  go: () => import('highlight.js/lib/languages/go'),
  gradle: () => import('highlight.js/lib/languages/gradle'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  groovy: () => import('highlight.js/lib/languages/groovy'),
  ini: () => import('highlight.js/lib/languages/ini'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  less: () => import('highlight.js/lib/languages/less'),
  lua: () => import('highlight.js/lib/languages/lua'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  objectivec: () => import('highlight.js/lib/languages/objectivec'),
  php: () => import('highlight.js/lib/languages/php'),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  properties: () => import('highlight.js/lib/languages/properties'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  python: () => import('highlight.js/lib/languages/python'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  scala: () => import('highlight.js/lib/languages/scala'),
  scss: () => import('highlight.js/lib/languages/scss'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

const embedded: Partial<Record<CodeLanguage, (keyof typeof grammars)[]>> = {
  dockerfile: ['bash'], dart: ['markdown'], yaml: ['ruby'],
  javascript: ['xml'], typescript: ['xml'], xml: ['javascript', 'css'],
};

export async function loadHighlighter(language: CodeLanguage): Promise<Highlighter> {
  const names = [language, ...(embedded[language] ?? [])];
  const [{ default: core }, definitions] = await Promise.all([
    import('highlight.js/lib/core'), Promise.all(names.map(name => grammars[name]())),
  ]);
  // Isolate embedded-language detection from the order in which other files were opened.
  const hljs = core.newInstance();
  names.forEach((name, i) => hljs.registerLanguage(name, definitions[i]!.default));
  return text => {
    // A generated file or a dense diff line should stay cheap to render on a phone.
    if (!text || text.length > MAX_HIGHLIGHT_CHARS) return null;
    if (text.length > 1024 && text.split('\n').some(line => line.length > 1024)) return null;
    try {
      // Only Highlight.js produces markup. It escapes all source, including HTML literals.
      const html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
      if ((html.match(/<span /g)?.length ?? 0) > (text.includes('\n') ? 12_000 : 80)) return null;
      return html;
    } catch {
      return null;
    }
  };
}
