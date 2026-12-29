import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8');

function cssRule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 's'));
  expect(match, `missing CSS rule: ${selector}`).toBeTruthy();
  return match[1];
}

describe('chat tone overlay surfaces', () => {
  it('gives the warm-gold tone an opaque overlay surface', () => {
    const tone = cssRule('.chat-tone-surface[data-chat-tone="ink"]');
    expect(tone).toMatch(/--ct-overlay:\s*#[0-9a-f]{6}\s*;/i);
    expect(tone.match(/--ct-overlay:\s*([^;]+)/)?.[1]).not.toMatch(/rgba|transparent|color-mix/i);
  });

  it.each(['.tool-sheet', '.cc-context-popover', '.agent-model-menu', '.conversation-goal-menu'])(
    'keeps %s isolated from the conversation behind it',
    (selector) => {
      expect(cssRule(selector)).toMatch(/background:\s*var\(--ct-overlay\)/);
    },
  );

  it('keeps the model menu footer on the same opaque surface', () => {
    expect(cssRule('.agent-model-footer')).toMatch(/background:\s*var\(--ct-overlay\)/);
    expect(cssRule('.conversation-goal-actions')).toMatch(/background:\s*var\(--ct-overlay\)/);
  });
});

function luminance(tone, token) {
  const hex = tone.match(new RegExp('--ct-' + token + ': *#([0-9a-f]{6});', 'i'))?.[1];
  expect(hex, token).toBeTruthy();
  const [r, g, b] = hex.match(/../g).map(channel => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

it.each(['classic', 'pure'])('keeps %s text readable on the conversation and sidebar', name => {
  const tone = cssRule(`.chat-tone-surface[data-chat-tone="${name}"]`);
  for (const surface of ['bg', 'bar']) {
    for (const text of ['ink', 'muted', 'chip-ink', 'accent']) {
      const a = luminance(tone, surface);
      const b = luminance(tone, text);
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
