import { describe, expect, it } from 'vitest';

import { parseMarkdownBlock } from './parseMarkdownBlock';

describe('parseMarkdownBlock (lists)', () => {
  it('preserves nested unordered-list indentation depth', () => {
    const markdown = [
      '- Parent',
      '  - Child',
      '    - Grandchild',
      '- Sibling',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    expect(blocks).toMatchObject([
      {
        type: 'list',
        items: [
          { depth: 0, spans: [{ text: 'Parent' }] },
          { depth: 1, spans: [{ text: 'Child' }] },
          { depth: 2, spans: [{ text: 'Grandchild' }] },
          { depth: 0, spans: [{ text: 'Sibling' }] },
        ],
      },
    ]);
  });

  it('preserves nested numbered-list indentation depth', () => {
    const markdown = [
      '1. Parent',
      '  1. Child',
      '    1. Grandchild',
      '2. Sibling',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    expect(blocks).toMatchObject([
      {
        type: 'numbered-list',
        items: [
          { depth: 0, number: 1, spans: [{ text: 'Parent' }] },
          { depth: 1, number: 1, spans: [{ text: 'Child' }] },
          { depth: 2, number: 1, spans: [{ text: 'Grandchild' }] },
          { depth: 0, number: 2, spans: [{ text: 'Sibling' }] },
        ],
      },
    ]);
  });
  it('joins an indented continuation line onto the list item it wraps', () => {
    const markdown = [
      '- **Workspace-aware handoff** — choose a finite copy,',
      '  or no workspace move. **Keep updated** preserves files;',
      '  **Mirror exactly** asks first.',
      '- Second item',
      '',
      '1. Numbered item that wraps',
      '   onto a second line',
      '2. Next',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    expect(blocks).toHaveLength(2);
    const [list, numbered] = blocks as Array<{ items: Array<{ spans: Array<{ text: string }> }> }>;
    expect(list.items).toHaveLength(2);
    expect(list.items[0]!.spans.map((span) => span.text).join('')).toBe(
      'Workspace-aware handoff — choose a finite copy, or no workspace move. Keep updated preserves files; Mirror exactly asks first.',
    );
    expect(numbered.items.map((item) => item.spans.map((span) => span.text).join(''))).toEqual([
      'Numbered item that wraps onto a second line',
      'Next',
    ]);
  });

  it('keeps an indented code fence after a list item as its own block', () => {
    const blocks = parseMarkdownBlock(['- Run it', '  ```sh', '  pnpm test', '  ```'].join('\n'));
    expect(blocks.map((block) => block.type)).toEqual(['list', 'code-block']);
  });
});
