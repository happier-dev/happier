import { describe, expect, it } from 'vitest';

import { parseMarkdownBlock } from './parseMarkdownBlock';
import { serializeMarkdownTable } from './serializeMarkdownTable';

describe('parseMarkdownBlock (tables)', () => {
  it('preserves intentionally empty cells inside pipe-delimited rows', () => {
    const markdown = [
      '| A | | C |',
      '| --- | --- | --- |',
      '| 1 | | 3 |',
      '',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    const table = blocks.find((b) => b.type === 'table');
    expect(table).toBeTruthy();
    expect(table).toMatchObject({
      type: 'table',
      headers: ['A', '', 'C'],
      rows: [['1', '', '3']],
    });
  });

  it('treats escaped pipes as cell content while preserving preceding backslashes', () => {
    const markdown = [
      '| Pattern \\| name | Meaning |',
      '| --- | --- |',
      '| a \\| b | either |',
      '| `a \\\\| b` | backslash and pipe |',
      '',
    ].join('\n');

    expect(parseMarkdownBlock(markdown).find((block) => block.type === 'table')).toMatchObject({
      type: 'table',
      headers: ['Pattern | name', 'Meaning'],
      rows: [['a | b', 'either'], ['`a \\| b`', 'backslash and pipe']],
    });
  });

  it('pads short rows to match the header column count', () => {
    const markdown = [
      '| A | B | C |',
      '| --- | --- | --- |',
      '| 1 | 2 |',
      '',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    const table = blocks.find((b) => b.type === 'table');
    expect(table).toBeTruthy();
    expect(table).toMatchObject({
      type: 'table',
      headers: ['A', 'B', 'C'],
      rows: [['1', '2', '']],
    });
  });

  it('reads body cells with optional edge pipes and pads short entries', () => {
    const markdown = '| Item | Count | Notes |\n| --- | --- | --- |\nalpha \\| beta | 3 |\n| gamma | 4\ndelta | 5';
    expect(parseMarkdownBlock(markdown)).toEqual([
      expect.objectContaining({ type: 'table', rows: [['alpha | beta', '3', ''], ['gamma', '4', ''], ['delta', '5', '']] }),
    ]);
  });

  it('captures GitHub table column alignment from the separator row', () => {
    const markdown = [
      '| Left | Center | Right | Default |',
      '| :--- | :---: | ---: | --- |',
      '| Alpha | Bravo | Charlie | Delta |',
      '',
    ].join('\n');

    const blocks = parseMarkdownBlock(markdown);
    const table = blocks.find((b) => b.type === 'table');
    expect(table).toBeTruthy();
    expect(table).toMatchObject({
      type: 'table',
      alignments: ['left', 'center', 'right', 'default'],
    });
  });

  it('round-trips copied table cells and alignment at the rendered header width', () => {
    const original = parseMarkdownBlock([
      '| Pattern \\| name | Empty | Right | Default |',
      '| :--- | :---: | ---: | --- |',
      '| `a \\\\| b` | | C:\\work | value | hidden |',
      '| short |',
    ].join('\n')).find((block) => block.type === 'table');
    expect(original).toBeDefined();
    if (!original) throw new Error('Expected a parsed table');

    const copied = serializeMarkdownTable(original);

    expect(parseMarkdownBlock(copied)).toEqual([{
      type: 'table',
      headers: ['Pattern | name', 'Empty', 'Right', 'Default'],
      rows: [['`a \\| b`', '', 'C:\\work', 'value'], ['short', '', '', '']],
      alignments: ['left', 'center', 'right', 'default'],
    }]);
  });
});
