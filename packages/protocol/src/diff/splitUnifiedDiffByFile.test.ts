import { describe, expect, it } from 'vitest';
import { parseUnifiedDiffHunks } from './hunks.js';
import { splitUnifiedDiffByFile } from './splitUnifiedDiffByFile.js';

describe('splitUnifiedDiffByFile exact evidence', () => {
  it.each([
    { git: false, removed: '-- before', added: 'after' },
    { git: false, removed: '-- before', added: '++ after' },
    { git: true, removed: '-- before', added: 'after' },
    { git: true, removed: '-- before', added: '++ after' },
  ])('preserves both lines and splits at the next file ($git, $added)', ({ git, removed, added }) => {
    const file = (name: string, before: string, after: string) =>
      (git ? `diff --git a/${name} b/${name}\n` : '')
      + `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-${before}\n+${after}\n`;
    const first = file('first.sql', removed, added);
    const second = file('second.sql', 'old', 'new');
    const blocks = splitUnifiedDiffByFile(first + second, { preserveText: true });
    expect(blocks).toEqual([first, second]);
    expect(parseUnifiedDiffHunks(blocks[0]!)[0]?.lines).toEqual([
      { kind: 'remove', text: removed },
      { kind: 'add', text: added },
    ]);
  });

  it.each(['', '\r'])('starts the next file after a blank context line without its space marker (%j)', ending => {
    const eol = `${ending}\n`;
    const first = `--- a/first.txt${eol}+++ b/first.txt${eol}@@ -1,2 +1,2 @@${eol}-old${eol}+new${eol}${eol}`;
    const second = `--- a/second.txt${eol}+++ b/second.txt${eol}@@ -1 +1 @@${eol}-old${eol}+new${eol}`;
    expect(splitUnifiedDiffByFile(first + second, { preserveText: true })).toEqual([first, second]);
  });

  it('preserves line endings and trailing content whitespace when requested', () => {
    const first = 'diff --git a/first.txt b/first.txt\n--- a/first.txt\n+++ b/first.txt\n@@ -1 +1 @@\n-old\r\n+new  \r\n';
    const second = 'diff --git a/second.txt b/second.txt\n--- a/second.txt\n+++ b/second.txt\n@@ -1 +1 @@\n-old\n+new\t \n';
    expect(splitUnifiedDiffByFile(first + second, { preserveText: true })).toEqual([first, second]);
    expect(splitUnifiedDiffByFile(first + second)).toEqual([
      first.replace(/\r\n/g, '\n').trimEnd(), second.trimEnd(),
    ]);
  });
});
