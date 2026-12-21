// Presentation only. An unknown extension can still be opened as content-checked text.
const extensions = {
  java: 'java', kt: 'kotlin', kts: 'kotlin', groovy: 'groovy', gradle: 'gradle', scala: 'scala',
  properties: 'properties', xml: 'xml', xsd: 'xml', xsl: 'xml', plist: 'xml',
  html: 'xml', htm: 'xml', vue: 'xml', svelte: 'xml',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  css: 'css', scss: 'scss', less: 'less',
  py: 'python', pyi: 'python', pyw: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp',
  cs: 'csharp', m: 'objectivec', mm: 'objectivec', swift: 'swift', php: 'php', dart: 'dart', lua: 'lua',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', proto: 'protobuf',
  json: 'json', jsonc: 'json', jsonl: 'json', webmanifest: 'json',
  yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', env: 'ini',
  sh: 'bash', bash: 'bash', zsh: 'bash', bashrc: 'bash', zshrc: 'bash',
  ps1: 'powershell', psm1: 'powershell', dockerfile: 'dockerfile', mk: 'makefile',
} as const;

export type CodeLanguage = typeof extensions[keyof typeof extensions];

export function codeLanguage(name: string): CodeLanguage | null {
  const base = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
  if (/^(dockerfile|containerfile)(\.|$)/.test(base)) return 'dockerfile';
  if (/^(gnu)?makefile(\.|$)/.test(base)) return 'makefile';
  if (/^\.env(\.|$)/.test(base)) return 'ini';
  if (base === 'gradlew' || base === 'mvnw') return 'bash';
  if (base === 'gemfile' || base === 'rakefile') return 'ruby';
  const dot = base.lastIndexOf('.');
  if (dot === -1) return null;
  const ext = base.slice(dot + 1);
  return Object.hasOwn(extensions, ext) ? extensions[ext as keyof typeof extensions] : null;
}

export function fencedLanguage(tag: string): CodeLanguage | null {
  if (tag === 'shell') return 'bash';
  if (tag === 'c++') return 'cpp';
  if (tag === 'c#') return 'csharp';
  return Object.values(extensions).find(language => language === tag) ?? codeLanguage('block.' + tag);
}
