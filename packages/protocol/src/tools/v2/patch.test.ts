import { describe, expect, it } from 'vitest';

import { deriveCanonicalPatchFileDiffs, normalizePatchInputRecord } from './patch.js';

describe('deriveCanonicalPatchFileDiffs', () => {
  it('preserves operations, content, and move lineage from a raw apply_patch payload', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/updated.ts',
      '@@',
      '-before update',
      '+after update',
      '*** Add File: src/added.ts',
      '+added content',
      '*** Delete File: src/deleted.ts',
      '-deleted content',
      '*** Update File: src/old-name.ts',
      '*** Move to: src/new-name.ts',
      '@@',
      '-before rename',
      '+after rename',
      '*** End Patch',
    ].join('\n');

    expect(deriveCanonicalPatchFileDiffs({ patch })).toEqual([
      {
        filePath: 'src/updated.ts',
        changeKind: 'modified',
        unifiedDiff: '@@\n-before update\n+after update',
        oldText: 'before update',
        newText: 'after update',
      },
      {
        filePath: 'src/added.ts',
        changeKind: 'added',
        unifiedDiff: '+added content',
        oldText: '',
        newText: 'added content',
      },
      {
        filePath: 'src/deleted.ts',
        changeKind: 'deleted',
        unifiedDiff: '-deleted content',
        oldText: 'deleted content',
        newText: '',
      },
      {
        filePath: 'src/new-name.ts',
        previousFilePath: 'src/old-name.ts',
        changeKind: 'renamed',
        unifiedDiff: '@@\n-before rename\n+after rename',
        oldText: 'before rename',
        newText: 'after rename',
      },
    ]);
  });

  it('keeps header-shaped text in a standard unified hunk', () => {
    const diff = '--- a/query.sql\n+++ b/query.sql\n@@ -1 +1 @@\n--- obsolete comment\n+++ new text';
    expect(deriveCanonicalPatchFileDiffs({ diff })).toEqual([{
      filePath: 'query.sql', changeKind: 'modified', unifiedDiff: diff,
      oldText: '-- obsolete comment', newText: '++ new text',
    }]);
  });

  it('keeps add and delete snapshots and genuine unified edits across repeated normalization', () => {
    const added = 'first added line\nsecond added line';
    const removed = 'first removed line\nsecond removed line';
    const diff = '@@ -1 +1 @@\n-before\n+after';
    const first = normalizePatchInputRecord({ changes: [
      { path: 'added.txt', kind: { type: 'add' }, diff: added },
      { path: 'removed.txt', kind: { type: 'delete' }, diff: removed },
      { path: 'updated.txt', kind: { type: 'update' }, diff },
    ] });
    const retained = { changes: {
      'added.txt': { type: 'add', add: { content: added }, unified_diff: added },
      'removed.txt': { type: 'delete', delete: { content: removed }, unifiedDiff: removed },
      'updated.txt': { type: 'update', unified_diff: diff },
      'unified-new.txt': { type: 'add', add: { content: 'new' }, unified_diff: '+new' },
    } };
    expect.soft(normalizePatchInputRecord(first)).toEqual(first);
    const expected = [
      { filePath: 'added.txt', changeKind: 'added', oldText: '', newText: added },
      { filePath: 'removed.txt', changeKind: 'deleted', oldText: removed, newText: '' },
      { filePath: 'updated.txt', changeKind: 'modified', oldText: 'before', newText: 'after', unifiedDiff: diff },
    ];
    expect.soft(deriveCanonicalPatchFileDiffs(first)).toEqual(expected);
    expect(deriveCanonicalPatchFileDiffs(normalizePatchInputRecord(retained))).toEqual([
      ...expected, { filePath: 'unified-new.txt', changeKind: 'added', oldText: '', newText: 'new', unifiedDiff: '+new' },
    ]);
  });

  it('preserves empty-file additions', () => {
    expect(deriveCanonicalPatchFileDiffs({
      changes: {
        'empty.txt': {
          type: 'add',
          add: { content: '' },
        },
      },
    })).toEqual([
      {
        filePath: 'empty.txt',
        changeKind: 'added',
        oldText: '',
        newText: '',
      },
    ]);
  });

  it('preserves empty-file additions expressed with top-level content shorthand', () => {
    expect(deriveCanonicalPatchFileDiffs({
      changes: {
        'empty-top-level.txt': {
          type: 'add',
          content: '',
        },
      },
    })).toEqual([
      {
        filePath: 'empty-top-level.txt',
        changeKind: 'added',
        oldText: '',
        newText: '',
      },
    ]);
  });

  it('preserves updates that truncate a file to empty content', () => {
    expect(deriveCanonicalPatchFileDiffs({
      changes: {
        'truncate.txt': {
          type: 'update',
          modify: {
            old_content: 'before',
            new_content: '',
          },
        },
      },
    })).toEqual([
      {
        filePath: 'truncate.txt',
        changeKind: 'modified',
        oldText: 'before',
        newText: '',
      },
    ]);
  });

  it('preserves truncating updates expressed with top-level content shorthand', () => {
    expect(deriveCanonicalPatchFileDiffs({
      changes: {
        'truncate-top-level.txt': {
          type: 'update',
          old_content: 'before',
          new_content: '',
        },
      },
    })).toEqual([
      {
        filePath: 'truncate-top-level.txt',
        changeKind: 'modified',
        oldText: 'before',
        newText: '',
      },
    ]);
  });

  it('ignores malformed raw blocks without inventing a file attribution', () => {
    expect(deriveCanonicalPatchFileDiffs({
      patch: [
        '*** Begin Patch',
        '*** Update File:',
        '@@',
        '-before',
        '+after',
        '*** End Patch',
      ].join('\n'),
    })).toEqual([]);
  });
});
