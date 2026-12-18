import { describe, expect, it } from 'vitest';

import { segmentTextForDaemonTts } from './voiceInferenceTtsSegmenter';

describe('segmentTextForDaemonTts', () => {
  it('limits the first synthesis to 48 characters while keeping the 260-character follow-up budget', () => {
    const text = 'word '.repeat(80).trim();
    const segments = segmentTextForDaemonTts(text);
    expect(segments[0]?.text.length).toBe(44);
    expect(segments[1]?.text.length).toBe(254);
    expect(segments.map(({ text }) => text).join(' ')).toBe(text);
  });

  it.each([
    ['Open', 'recordings/2026/december/session-archive/final-review-full-transcript.wav'],
    ['', 'https://example.com/recordings/final-review-full-transcript?format=audio'],
  ])('keeps a token longer than the default first-segment budget intact after %j', (prefix, token) => {
    const text = [prefix, token, 'then continue.'].filter(Boolean).join(' ');
    expect(segmentTextForDaemonTts(text).map(({ text }) => text)).toEqual(
      prefix ? [prefix, `${token} then continue.`] : [token, 'then continue.'],
    );
  });

  it('keeps Unicode code points intact when a configured segment budget is odd', () => {
    const text = '😀'.repeat(40);
    const segments = segmentTextForDaemonTts(text, { preferredFirstSegmentMaxChars: 25, maxSegmentChars: 25 });
    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(segments.every((segment) => segment.text.length <= 25
      && !/[\ud800-\udbff]$|^[\udc00-\udfff]/u.test(segment.text))).toBe(true);
  });
  it('keeps files, URL schemes, queries, times and abbreviations intact', () => {
    const text = 'Open index.ts at https://example.com/a?b=yes at 10:30, e.g. with Dr. Smith. Then continue.';
    expect(segmentTextForDaemonTts(text, { preferredFirstSegmentMaxChars: 160 }).map((segment) => segment.text)).toEqual([
      'Open index.ts at https://example.com/a?b=yes at 10:30, e.g. with Dr. Smith.',
      'Then continue.',
    ]);
  });
  it('creates stable ordered sentence segments without losing text', () => {
    const segments = segmentTextForDaemonTts('Hello daemon. This is segment two. Final segment!');

    expect(segments.map((segment) => segment.index)).toEqual([0, 1, 2]);
    expect(segments.map((segment) => segment.text)).toEqual([
      'Hello daemon.',
      'This is segment two.',
      'Final segment!',
    ]);
    expect(segments.at(-1)?.isLastSegment).toBe(true);
    expect(segments.map((segment) => segment.segmentId)).toEqual(
      segmentTextForDaemonTts('Hello daemon. This is segment two. Final segment!').map((segment) => segment.segmentId),
    );
    expect(segments.map((segment) => segment.text).join(' ')).toBe(
      'Hello daemon. This is segment two. Final segment!',
    );
  });

  it('keeps abbreviations and decimal values inside the same segment', () => {
    const segments = segmentTextForDaemonTts('Dr. Smith measured 3.14 volts. It worked.');

    expect(segments.map((segment) => segment.text)).toEqual([
      'Dr. Smith measured 3.14 volts.',
      'It worked.',
    ]);
  });

  it('splits long text at phrase boundaries to keep the first segment short for TTFA', () => {
    const segments = segmentTextForDaemonTts(
      'Alpha beta gamma, delta epsilon zeta, eta theta iota, kappa lambda mu.',
      { preferredFirstSegmentMaxChars: 28, maxSegmentChars: 36 },
    );

    expect(segments[0]?.text).toBe('Alpha beta gamma,');
    expect(Math.max(...segments.map((segment) => segment.text.length))).toBeLessThanOrEqual(36);
    expect(segments.map((segment) => segment.text).join(' ')).toBe(
      'Alpha beta gamma, delta epsilon zeta, eta theta iota, kappa lambda mu.',
    );
  });
});
