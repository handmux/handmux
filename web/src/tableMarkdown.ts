// Generate GFM from the sanitized, displayed table on demand. Never copy the original HTML,
// hidden content or a source table chosen by its position in a still-streaming response.
function inline(node: Node, literal = false): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    return literal ? text : text.replace(/&/g, '&amp;').replace(/[\\`*_~[\]<>]/g, '\\$&');
  }
  if (!(node instanceof Element)) return '';
  if (node instanceof HTMLElement && node.dataset.mdMath) return node.dataset.mdSource ?? '';
  if (node.tagName === 'BR') return '<br>';
  const code = node.tagName === 'CODE';
  const text = Array.from(node.childNodes, child => inline(child, literal || code)).join('');
  if (!text || literal) return text;
  switch (node.tagName) {
    case 'STRONG': case 'B': return `**${text}**`;
    case 'EM': case 'I': return `*${text}*`;
    case 'DEL': case 'S': return `~~${text}~~`;
    case 'CODE': {
      // An odd backslash run before a pipe cannot survive both GFM cell splitting and
      // literal code spans. Use a generated code tag with escaped text in that case.
      if (text.includes('\\|')) {
        const safe = text.replace(/[\\|`*_~[\]<>&]/g, char => `&#${char.charCodeAt(0)};`);
        return `<code>${safe}</code>`;
      }
      let length = 1;
      for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
      const fence = '`'.repeat(length);
      const pad = /^`|`$/.test(text) ? ' ' : '';
      return fence + pad + text + pad + fence;
    }
    case 'A': {
      const href = node.getAttribute('href');
      if (!href || href === '#' || node.hasAttribute('data-handmux-output-link')) return text;
      return `[${text}](${href.replace(/[()\\]/g, '\\$&').replace(/[\s<>]/g, encodeURIComponent)})`;
    }
    default: return text;
  }
}

function row(cells: string[]): string {
  return '| ' + cells.join(' | ') + ' |';
}

export function tableMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.rows);
  if (!rows.length) return '';
  const lines = rows.map(tr => row(Array.from(tr.cells, cell =>
    inline(cell).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim())));
  lines.splice(1, 0, row(Array.from(rows[0]!.cells, cell => {
    switch (cell.getAttribute('align')) {
      case 'left': return ':---';
      case 'center': return ':---:';
      case 'right': return '---:';
      default: return '---';
    }
  })));
  return lines.join('\n');
}
