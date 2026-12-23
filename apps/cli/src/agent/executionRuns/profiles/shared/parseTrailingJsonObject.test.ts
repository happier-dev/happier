import { describe, expect, it } from 'vitest';

import { parseTrailingJsonObject } from './parseTrailingJsonObject';

describe('parseTrailingJsonObject', () => {
  it('parses the last JSON object from prose + json', () => {
    const parsed = parseTrailingJsonObject([
      'Here is some prose.',
      '',
      '{ "ok": true }',
    ].join('\n'));

    expect(parsed).toEqual({ ok: true });
  });

  it('parses a JSON object wrapped in markdown fences', () => {
    const parsed = parseTrailingJsonObject([
      'Some prose.',
      '```json',
      '{ "ok": true }',
      '```',
    ].join('\n'));

    expect(parsed).toEqual({ ok: true });
  });

  it('parses a JSON object that contains trailing commas', () => {
    const parsed = parseTrailingJsonObject([
      'Here is the payload:',
      '{',
      '  "summary": "Ok",',
      '  "deliverables": [{ "id": "d1", "title": "t1", }],',
      '}',
    ].join('\n'));

    expect(parsed).toEqual({
      summary: 'Ok',
      deliverables: [{ id: 'd1', title: 't1' }],
    });
  });

  it('parses trailing-comma JSON when strings contain escaped quotes and backslashes', () => {
    const parsed = parseTrailingJsonObject([
      'Here is the payload:',
      '{',
      '  "summary": "Say \\"hi\\"",',
      '  "path": "C:\\\\temp",',
      '}',
    ].join('\n'));

    expect(parsed).toEqual({
      summary: 'Say "hi"',
      path: 'C:\\temp',
    });
  });

  it('parses JSON when strings contain escaped quotes and braces', () => {
    const parsed = parseTrailingJsonObject([
      'Here is the payload:',
      '{',
      '  "summary": "Escaped quote: \\\" and brace: }",',
      '  "ok": true,',
      '}',
    ].join('\n'));

    expect(parsed).toEqual({
      summary: 'Escaped quote: " and brace: }',
      ok: true,
    });
  });

  it('parses a fenced answer whose strings quote code', () => {
    const answer = {
      summary: 'may_read says "Only the owner" but returns the opposite',
      findings: [{ evidence: '"Only the owner may read." versus prices[:-1]', patch: '@@ -1,3 +1,3 @@\n     """Only the owner may read {this}."""\n-    return a != b\n+    return a == b' }],
      path: 'C:\\temp\\',
    };
    expect(parseTrailingJsonObject(`Two defects.\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``)).toEqual(answer);
  });

  it('returns the last of several objects and never a fragment of a malformed one', () => {
    expect(parseTrailingJsonObject('Use {"a":"\\"{"} or {b: {}}.\n{"ok":true}\nDone.')).toEqual({ ok: true });
    expect(parseTrailingJsonObject('{"findings": [{"id":"one"}], oops}')).toBeNull();
  });
});
