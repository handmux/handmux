import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { codeLanguage, MAX_HIGHLIGHT_CHARS, useCodeHighlighter } from '../src/codeHighlight.js';

afterEach(cleanup);

describe('code reader language selection', () => {
  it('uses the last path component, including compound and extensionless build files', () => {
    const cases = {
      'Main.JAVA': 'java', 'src/build.gradle.kts': 'kotlin', 'build.gradle': 'gradle',
      'app/gradle.properties': 'properties', 'pom.xml': 'xml', 'db/t.sql': 'sql',
      'Dockerfile.prod': 'dockerfile', 'path/Makefile': 'makefile', '.env.local': 'ini',
      'Cargo.toml': 'ini', 'a.yml': 'yaml', 'lib.hpp': 'cpp', 'src/test.cc': 'cpp',
      'a.py': 'python', 'file.tsx': 'typescript', 'app.jsx': 'javascript', 'a.dart': 'dart',
      'test.ps1': 'powershell', 'a.bash': 'bash', 'main.lua': 'lua', 'data.proto': 'protobuf',
      'a.md': null, 'a.log': null, 'a.constructor': null, 'src.java/README': null, java: null,
    };
    for (const [name, expected] of Object.entries(cases)) expect(codeLanguage(name), name).toBe(expected);
  });

  it.each([
    ['source.ts', 'const link = "https://site"; // x', 'keyword', 'const'],
    ['source.py', '#中文', 'comment', '#中文'],
    ['a.css', 'color: red;', 'attribute', 'color'],
    ['app.yaml', 'url: "https://site"', 'attr', 'url:'],
    ['setup.sql', 'SELECT * FROM t;', 'keyword', 'SELECT'],
    ['build.gradle.kts', 'val app = "demo"', 'keyword', 'val'],
    ['a.xml', '<img onerror="alert(1)"/>', 'name', 'img'],
    ['Main.java', '/* a\nb */\npublic class Main {}', 'comment', '/* a\nb */'],
  ])('loads the %s grammar and preserves literal text', async (name, code, token, text) => {
    const { result } = renderHook(() => useCodeHighlighter(name));
    await waitFor(() => expect(result.current).toBeTypeOf('function'));
    const preview = document.createElement('div');
    preview.innerHTML = result.current!(code) ?? '';
    expect(preview.textContent).toBe(code);
    expect(preview.querySelector('img')).toBeNull();
    expect(preview.querySelector('.hljs-' + token)?.textContent).toBe(text);
  });

  it('colors Java above the previous size and token caps, retaining a bounded output', async () => {
    const { result } = renderHook(() => useCodeHighlighter('Main.java'));
    await waitFor(() => expect(result.current).toBeTypeOf('function'));
    const line = '    public final boolean isMember = true;\n';
    const code = line.repeat(2000);
    expect(result.current!(code)).toContain('hljs-keyword');
    expect(result.current!(code + line)).toBeNull();
  });

  it('drops stale grammars immediately and skips generated and dense input', async () => {
    const { result, rerender } = renderHook(name => useCodeHighlighter(name), { initialProps: 'a.ts' });
    await waitFor(() => expect(result.current).toBeTypeOf('function'));
    expect(result.current!('a'.repeat(1025))).toBeNull();
    expect(result.current!('true '.repeat(81))).toBeNull();
    expect(result.current!('x\n'.repeat(MAX_HIGHLIGHT_CHARS))).toBeNull();
    rerender('a.log');
    expect(result.current).toBeNull();
  });
});
