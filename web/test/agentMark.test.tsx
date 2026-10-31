import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentMark, TerminalMark, CommandIcon } from '../src/components/icons.js';
import { AgentCatalogProvider } from '../src/agentCatalog.js';

describe('AgentMark', () => {
  it('uses bundled brand assets only for known icon ids', () => {
    const { container, rerender } = render(<AgentMark agent="claude" />);
    const claude = container.querySelector('[data-agent-icon="claude"]');
    expect(claude).not.toBeNull();
    // Claude's mark is the pixel robot its CLI prints on startup, drawn in the tab's own text colour like
    // every other Agent mark. Its eyes are cut out of the one path rather than painted: the CLI's black
    // plate behind them cannot work on a light background.
    const claudeSvg = claude?.querySelector('svg');
    // Each artwork carries its OWN box — Claude's robot is 17:10, inset 7.5% horizontally so it renders 7%
    // narrower than the cap — so a badge sized by height can show it without letterboxing it into a square.
    expect(claudeSvg?.getAttribute('viewBox')).toBe('-0.637 0 18.275 10');
    const claudePaths = Array.from(claudeSvg?.querySelectorAll('path') ?? []);
    expect(claudePaths.map((path) => path.getAttribute('fill'))).toEqual(['currentColor']);
    // The eyes are holes: nothing is filled black anywhere in the mark.
    expect(claudeSvg?.querySelector('[fill="#000000"]')).toBeNull();

    rerender(<AgentMark agent="codex" />);
    const codex = container.querySelector('[data-agent-icon="codex"]');
    expect(codex).not.toBeNull();
    // The prompt glyph the CLI ships, with the circle it draws around it dropped: geometry and stroke
    // weight are the CLI's own, and the stroke is currentColor so the badge follows the tab's text.
    const codexSvg = codex?.querySelector('svg');
    expect(codexSvg?.getAttribute('viewBox')).toBe('6.826 9.998 18.366 12.089');
    const glyph = codexSvg?.querySelector('path');
    expect(glyph?.getAttribute('d')).toMatch(/^M22\.356 19\.797H17\.17/);
    expect(glyph?.getAttribute('stroke')).toBe('currentColor');
    expect(glyph?.getAttribute('stroke-width')).toBe('2.484');
    expect(codexSvg?.querySelector('mask')).toBeNull();

    rerender(<AgentMark agent="pi" />);
    const pi = container.querySelector('[data-agent-icon="pi"]');
    const svg = pi?.querySelector('svg');
    expect(pi).not.toBeNull();
    expect(container.querySelector('[data-agent-icon="generic"]')).toBeNull();
    // A square mark keeps the full 24×24 canvas, so shared .agent-mark sizing stays visually consistent in
    // tabs, the pane map, and Usage without per-location Pi overrides. (The two robots declare their own
    // wider boxes; .agent-mark sizes every mark by height.)
    expect(svg?.getAttribute('viewBox')).toBe('-1.200 -1.200 26.400 26.400');
    expect(svg?.querySelectorAll('path')).toHaveLength(2);
    expect(Array.from(svg?.querySelectorAll('path') ?? []).map((path) => path.getAttribute('fill')))
      .toEqual(['currentColor', 'currentColor']);
    expect(svg?.querySelector('path')?.getAttribute('fill-rule')).toBe('evenodd');
    const piCoordinates = Array.from(svg?.querySelectorAll('path') ?? []).flatMap((path) => (
      (path.getAttribute('d')?.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    ));
    // Pi keeps a deliberate 1px optical inset inside the shared 24×24 canvas: slightly smaller than a
    // full-bleed mark, centered, and consistent everywhere AgentMark is used.
    expect(Math.min(...piCoordinates)).toBe(1);
    expect(Math.max(...piCoordinates)).toBe(23);
  });

  it('bundles the CodeBuddy brand logo on its own artwork box', () => {
    const { container } = render(<AgentMark agent="codebuddy" />);
    const mark = container.querySelector('[data-agent-icon="codebuddy"]');
    expect(mark).not.toBeNull();
    expect(container.querySelector('[data-agent-icon="generic"]')).toBeNull();
    // The mark is the block-art robot the CLI prints on startup, on its own box (10% padded so it reads the
    // same weight as the other marks) so a badge sized by height shows it at full height.
    const svg = mark?.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('-2.000 -1.400 44.000 30.800');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    // One path in the tab's own text colour, and no defs ids: these logos are inlined into one shared
    // document, and neighbouring cells must not show a seam.
    const paths = Array.from(svg?.querySelectorAll('path') ?? []);
    expect(paths).toHaveLength(1);
    expect(paths.map((path) => path.getAttribute('fill'))).toEqual(['currentColor']);
    expect(svg?.querySelectorAll('[id]').length).toBe(0);
  });

  it('uses a neutral mark for unknown and missing ids', () => {
    const { container, rerender } = render(<AgentMark agent="third-party" />);
    expect(container.querySelector('[data-agent-icon="generic"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="third-party"]')).not.toBeNull();

    rerender(<AgentMark />);
    expect(container.querySelector('[data-agent-icon="generic"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="agent"]')).not.toBeNull();
  });

  it('uses the discovered label and bundled iconId instead of assuming the agent id', () => {
    const { container, rerender } = render(
      <AgentCatalogProvider loaded descriptors={[{
        id: 'internal-agent', label: 'Internal Agent', iconId: 'codex',
        capabilities: { inbox: true, conversation: false, interaction: false, subscriptionUsage: true },
      }]}>
        <AgentMark agent="internal-agent" />
      </AgentCatalogProvider>,
    );
    expect(container.querySelector('[data-agent-icon="codex"]')?.getAttribute('aria-label'))
      .toBe('Internal Agent');

    rerender(
      <AgentCatalogProvider loaded descriptors={[{
        id: 'claude', label: 'Unbranded', iconId: 'not-bundled',
        capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: false },
      }]}>
        <AgentMark agent="claude" />
      </AgentCatalogProvider>,
    );
    expect(container.querySelector('[data-agent-icon="generic"]')?.getAttribute('aria-label'))
      .toBe('Unbranded');
  });
});


describe('TerminalMark', () => {
  it('uses a wide solid window with hollow prompt, distinct from Codex and tool icons', () => {
    const {container} = render(<><TerminalMark /><AgentMark agent="codex" /><CommandIcon /></>);
    const terminal = container.querySelector('.terminal-mark')!;
    const svg = terminal.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 2.5 20 15');
    expect(svg.getAttribute('fill')).toBe('currentColor');
    expect(svg.getAttribute('preserveAspectRatio')).not.toBe('none');
    expect(svg.querySelectorAll('path')).toHaveLength(1);
    const glyph = svg.querySelector('path')!;
    expect(glyph.getAttribute('fill-rule')).toBe('evenodd');
    expect(glyph.getAttribute('clip-rule')).toBe('evenodd');
    // Official Heroicons 20/solid CommandLine: outer window + cut-out >_ in one entity.
    expect(glyph.getAttribute('d')).toBe('M3.25 3A2.25 2.25 0 0 0 1 5.25v9.5A2.25 2.25 0 0 0 3.25 17h13.5A2.25 2.25 0 0 0 19 14.75v-9.5A2.25 2.25 0 0 0 16.75 3H3.25Zm.943 8.752a.75.75 0 0 1 .055-1.06L6.128 9l-1.88-1.693a.75.75 0 1 1 1.004-1.114l2.5 2.25a.75.75 0 0 1 0 1.114l-2.5 2.25a.75.75 0 0 1-1.06-.055ZM9.75 10.25a.75.75 0 0 0 0 1.5h2.5a.75.75 0 0 0 0-1.5h-2.5Z');
    const codex = container.querySelector('.agent-mark svg')!;
    expect(glyph.getAttribute('d')).not.toBe(codex.querySelector('path')!.getAttribute('d'));
    expect(codex.querySelector('path')!.getAttribute('fill')).toBe('none');
    const tool = container.querySelector(':scope > svg')!;
    expect(tool.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(tool.getAttribute('stroke-width')).toBe('1.75');
    expect(tool.querySelector('rect')?.getAttribute('width')).toBe('18');
    expect(tool.querySelectorAll('path')).toHaveLength(2);
  });
});
