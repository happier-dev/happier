import { describe, expect, it, vi } from 'vitest';
import type { ForgeCiJobV1, ForgeCiLogV1, ForgeCiRunV1, ForgeCiStepV1 } from '@happier-dev/triage-protocol/ci/v1';
import { buildForgeCiFailureSummaryV1 } from '../failureSummary.js';
import { buildForgeCiLogIndexV1 } from './index.js';
import { mergeForgeCiLogPagesV1, projectForgeCiLogPageV1, type ForgeCiLogPagePositionV1 } from './page.js';

const run: ForgeCiRunV1 = {
  ref: { v: 1, repository: { kind: 'github', deployment: 'https://github.com', repository: 'org/repo' }, runId: '99' },
  state: { phase: 'completed', outcome: 'failure', nativeLabel: 'failure', outcomeBucket: 'failed' },
  headSha: 'abc123',
  webUrl: 'https://github.com/org/repo/actions/runs/99',
};
const selection = { kind: 'run', run: run.ref } as const;
const jobRef = { selection, jobId: 'job-perf' } as const;
type AvailableLog = Extract<ForgeCiLogV1, { kind: 'available' }>;

function makeLog(text: string): AvailableLog {
  return { kind: 'available', job: jobRef, logId: 'immutable-perf', text, startLine: 1, startByte: 0, complete: true, continuation: null };
}

const measureUtf8JsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const mintContinuation = (position: ForgeCiLogPagePositionV1) => JSON.stringify(position);
const encodeUtf8 = (text: string) => new TextEncoder().encode(text);

describe('forge-ci log UTF-8 read elimination and hot-path byte parity', () => {
  it('merges sequential non-overlapping log pages with zero TextEncoder/TextDecoder allocations and exact UTF-8 byte parity', () => {
    const pageCount = 40;
    const pages: AvailableLog[] = [];
    let byteOffset = 0;
    let lineOffset = 1;
    for (let p = 0; p < pageCount; p += 1) {
      const text = `2026-01-01T00:00:01Z page ${p} line a 😀 🚀\r\n2026-01-01T00:00:01Z page ${p} line b é€漢字\n`;
      const byteLength = encodeUtf8(text).byteLength;
      pages.push({
        kind: 'available',
        job: jobRef,
        logId: 'immutable-perf',
        startLine: lineOffset,
        startByte: byteOffset,
        complete: p === pageCount - 1,
        continuation: p === pageCount - 1 ? null : `cursor-${p + 1}`,
        fragments: [{ text, startLine: lineOffset, startByte: byteOffset }],
      });
      byteOffset += byteLength;
      lineOffset += 2;
    }

    const fullText = pages.map(page => ('fragments' in page ? page.fragments[0]!.text : page.text)).join('');
    const expectedFullUtf8 = encodeUtf8(fullText);

    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
    let merged: AvailableLog | undefined;
    try {
      for (let p = 0; p < pageCount; p += 1) {
        const nextResult = mergeForgeCiLogPagesV1({ previous: merged, page: pages[p]! });
        expect(nextResult.kind).toBe('value');
        if (nextResult.kind !== 'value' || nextResult.value.kind !== 'available') return;
        merged = nextResult.value;
      }

      expect(encodeSpy.mock.calls.length).toBe(0);
      expect(decodeSpy.mock.calls.length).toBe(0);
    } finally {
      encodeSpy.mockRestore();
      decodeSpy.mockRestore();
    }

    // Verify exact byte-for-byte output parity with a single-string reference log.
    const mergedText = 'fragments' in merged! ? merged.fragments.map(fragment => fragment.text).join('') : merged!.text;
    expect(mergedText).toBe(fullText);
    expect(encodeUtf8(mergedText)).toEqual(expectedFullUtf8);

    const expectedIndex = buildForgeCiLogIndexV1({ log: makeLog(fullText) });
    const mergedIndex = buildForgeCiLogIndexV1({ log: merged! });
    expect(mergedIndex.complete).toBe(true);
    expect(mergedIndex.plainText).toBe(expectedIndex.plainText);
    expect(mergedIndex.lines.map(line => [line.number, line.originalStartByte, line.startByte, line.endByte, line.lineEnding, line.rawText]))
      .toEqual(expectedIndex.lines.map(line => [line.number, line.originalStartByte, line.startByte, line.endByte, line.lineEnding, line.rawText]));

    // Verify contiguous empty EOF completion, identical overlap clipping, and mismatch rejection still hold.
    const eofEmpty: AvailableLog = {
      kind: 'available',
      job: jobRef,
      logId: 'immutable-perf',
      startLine: lineOffset,
      startByte: byteOffset,
      complete: true,
      continuation: null,
      text: '',
    };
    expect(mergeForgeCiLogPagesV1({ previous: merged, page: eofEmpty })).toEqual({ kind: 'value', value: merged });

    const pageZero = pages[0]!;
    const pageZeroText = 'fragments' in pageZero ? pageZero.fragments[0]!.text : pageZero.text;
    const secondLineStart = pageZeroText.indexOf('\n') + 1;
    const partialOverlap = mergeForgeCiLogPagesV1({
      previous: merged,
      page: {
        ...pageZero,
        startLine: 2,
        startByte: encodeUtf8(pageZeroText.slice(0, secondLineStart)).byteLength,
        fragments: [{ text: pageZeroText.slice(secondLineStart), startLine: 2, startByte: encodeUtf8(pageZeroText.slice(0, secondLineStart)).byteLength }],
      },
    });
    expect(partialOverlap).toEqual({ kind: 'value', value: merged });

    const overlappingMismatch = mergeForgeCiLogPagesV1({
      previous: merged,
      page: { ...pageZero, fragments: [{ text: 'CORRUPTED', startLine: 1, startByte: 0 }] },
    });
    expect(overlappingMismatch).toMatchObject({ kind: 'unavailable', failure: { code: 'log_page_content_mismatch' } });

    const positionMismatch = mergeForgeCiLogPagesV1({
      previous: merged,
      page: { ...pageZero, startLine: 99, startByte: byteOffset, fragments: [{ text: 'tail\n', startLine: 99, startByte: byteOffset }] },
    });
    expect(positionMismatch).toMatchObject({ kind: 'unavailable', failure: { code: 'log_page_position_mismatch' } });
  });

  it('indexes and projects budgeted log pages with zero TextEncoder allocations and exact UTF-8 byte parity', () => {
    const lines = [
      '\ufeff2026-01-01T00:00:01Z \u001b[31mheader 😀 é € 漢字\u001b[0m\r\n',
      ...Array.from({ length: 497 }, (_, i) => {
        const suffix = i % 7 === 0 ? '😀é€漢字' : i % 11 === 0 ? 'lone-\ud800-and-\udfff' : 'ascii';
        return `2026-01-01T00:00:01Z line-${i} payload-${suffix}${i % 2 === 0 ? '\r\n' : '\n'}`;
      }),
      `2026-01-01T00:00:01Z ${'😀é€-chunk-'.repeat(220)}\r\n`,
      'trailing-without-newline-😀-lone-\ud800-\udfff-end',
    ];
    const fullText = lines.join('');
    const expectedFullUtf8 = encodeUtf8(fullText);
    const expectedTotalBytes = expectedFullUtf8.byteLength;

    // Ground-truth line layout computed directly from WHATWG TextEncoder before spying.
    const expectedLineLayout: Array<{
      originalStartByte: number;
      startByte: number;
      endByte: number;
      lineEnding: '' | '\n' | '\r\n';
      rawText: string;
      originalText: string;
    }> = [];
    let expectedOffset = 0;
    for (const original of lines) {
      const terminated = original.endsWith('\n');
      const lineEnding: '' | '\n' | '\r\n' = terminated ? (original.endsWith('\r\n') ? '\r\n' : '\n') : '';
      let rawText = lineEnding.length > 0 ? original.slice(0, original.length - lineEnding.length) : original;
      let startByte = expectedOffset;
      if (expectedOffset === 0 && rawText.startsWith('\ufeff')) {
        rawText = rawText.slice(1);
        startByte += 3;
      }
      const endByte = startByte + encodeUtf8(rawText).byteLength;
      expectedLineLayout.push({ originalStartByte: expectedOffset, startByte, endByte, lineEnding, rawText, originalText: original });
      expectedOffset += encodeUtf8(original).byteLength;
    }
    expect(expectedOffset).toBe(expectedTotalBytes);

    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    let index: ReturnType<typeof buildForgeCiLogIndexV1>;
    const projectedPages: AvailableLog[] = [];
    try {
      index = buildForgeCiLogIndexV1({ log: makeLog(fullText) });
      expect(encodeSpy.mock.calls.length).toBe(0);

      let position: ForgeCiLogPagePositionV1 | undefined;
      do {
        const result = projectForgeCiLogPageV1({
          index,
          selection: { kind: 'all' },
          ...(position === undefined ? {} : { position }),
          maxSerializedBytes: 4_096,
          measureSerializedBytes: measureUtf8JsonBytes,
          mintContinuation,
        });
        expect(result.kind).toBe('value');
        if (result.kind !== 'value' || result.value.kind !== 'available') return;
        expect(measureUtf8JsonBytes(result)).toBeLessThanOrEqual(4_096);
        projectedPages.push(result.value);
        position = result.value.continuation === null
          ? undefined
          : JSON.parse(result.value.continuation) as ForgeCiLogPagePositionV1;
      } while (position !== undefined);

      expect(projectedPages.length).toBeGreaterThan(5);
      expect(encodeSpy.mock.calls.length).toBe(0);
    } finally {
      encodeSpy.mockRestore();
    }

    // Exact per-line parity with WHATWG TextEncoder across BOM, CRLF, multi-byte UTF-8, surrogate pairs, and lone surrogates.
    expect(index.lines.length).toBe(expectedLineLayout.length);
    for (let i = 0; i < expectedLineLayout.length; i += 1) {
      expect(index.lines[i]).toMatchObject(expectedLineLayout[i]!);
    }
    expect(index.lines.at(-1)!.endByte).toBe(expectedTotalBytes);

    // Re-merging all projected pages reconstructs the identical UTF-8 bytes and complete log index.
    let merged: AvailableLog | undefined;
    for (const page of projectedPages) {
      const combined = mergeForgeCiLogPagesV1({ previous: merged, page });
      expect(combined.kind).toBe('value');
      if (combined.kind !== 'value' || combined.value.kind !== 'available') return;
      merged = combined.value;
    }
    const reconstructedText = 'fragments' in merged! ? merged.fragments.map(fragment => fragment.text).join('') : merged!.text;
    expect(reconstructedText).toBe(fullText);
    expect(encodeUtf8(reconstructedText)).toEqual(expectedFullUtf8);

    const roundTripped = buildForgeCiLogIndexV1({ log: merged! });
    expect(roundTripped.complete).toBe(true);
    expect(roundTripped.plainText).toBe(index.plainText);
    expect(roundTripped.lines.length).toBe(index.lines.length);
  });

  it('projects disjoint step-selected log runs and builds budgeted failure summaries without redundant TextEncoder allocations', () => {
    const t = Date.parse('2026-01-01T00:00:01Z');
    const stepState = run.state;
    const steps: ForgeCiStepV1[] = [
      { id: 's1', name: 'build', state: stepState, startedAtMs: t, completedAtMs: t + 1000 },
      { id: 's2', name: 'skip', state: stepState, startedAtMs: t + 2000, completedAtMs: t + 3000 },
      { id: 's3', name: 'test', state: stepState, startedAtMs: t + 4000, completedAtMs: t + 5000 },
    ];
    const buildLines = Array.from({ length: 40 }, (_, i) => `2026-01-01T00:00:01Z build-line-${i}${i % 5 === 0 ? ' 😀é€' : ''}\r\n`);
    const skipLines = Array.from({ length: 40 }, (_, i) => `2026-01-01T00:00:03Z skip-line-${i}\n`);
    const testLines = Array.from({ length: 40 }, (_, i) => `2026-01-01T00:00:05Z test-line-${i}${i % 4 === 0 ? ' 🚀漢字' : ''}${i === 39 ? '' : '\n'}`);
    const logText = [...buildLines, ...skipLines, ...testLines].join('');
    const index = buildForgeCiLogIndexV1({ log: makeLog(logText), steps });
    const job: ForgeCiJobV1 = { ref: jobRef, name: 'ci-job', state: run.state, steps: { kind: 'available', values: steps } };

    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    let truncatedSummaryValue: unknown;
    try {
      const stepPage = projectForgeCiLogPageV1({
        index,
        selection: { kind: 'steps', stepIds: ['s1', 's3'] },
        maxSerializedBytes: 100_000,
        measureSerializedBytes: measureUtf8JsonBytes,
        mintContinuation,
      });
      expect(stepPage.kind).toBe('value');
      if (stepPage.kind !== 'value' || stepPage.value.kind !== 'available' || !('fragments' in stepPage.value)) return;
      expect(stepPage.value.fragments).toEqual([
        { text: buildLines.join(''), startLine: 1, startByte: 0 },
        { text: testLines.join(''), startLine: 81, startByte: index.lines[80]!.originalStartByte },
      ]);
      expect(encodeSpy.mock.calls.length).toBe(0);

      encodeSpy.mockClear();
      const fullSummary = buildForgeCiFailureSummaryV1({
        run,
        selection,
        jobs: [job],
        logs: [index],
        excerpt: { contextLines: 0, tailLines: 0, failedOnly: false, stepIds: ['s1', 's3'] },
        maxSerializedBytes: 100_000,
      });
      expect(fullSummary.kind).toBe('value');
      if (fullSummary.kind !== 'value') return;
      expect(fullSummary.value.excerpts).toEqual([
        {
          job: jobRef,
          startLine: 1,
          endLine: 40,
          startByte: index.lines[0]!.startByte,
          endByte: index.lines[39]!.endByte,
          text: index.lines.slice(0, 40).map(line => line.plainText).join('\n'),
        },
        {
          job: jobRef,
          startLine: 81,
          endLine: 120,
          startByte: index.lines[80]!.startByte,
          endByte: index.lines[119]!.endByte,
          text: index.lines.slice(80, 120).map(line => line.plainText).join('\n'),
        },
      ]);
      expect(encodeSpy.mock.calls.length).toBeLessThanOrEqual(1);

      encodeSpy.mockClear();
      const truncatedSummary = buildForgeCiFailureSummaryV1({
        run,
        selection,
        jobs: [job],
        logs: [index],
        excerpt: { contextLines: 0, tailLines: 0, failedOnly: false, stepIds: ['s1', 's3'] },
        maxSerializedBytes: 2_000,
      });
      expect(truncatedSummary.kind).toBe('value');
      if (truncatedSummary.kind !== 'value') return;
      truncatedSummaryValue = truncatedSummary.value;
      expect(truncatedSummary.value.excerpts.length).toBeGreaterThanOrEqual(1);
      expect(truncatedSummary.value.omitted).toContain('evidence_truncated_to_caller_budget');
      expect(measureUtf8JsonBytes(truncatedSummary.value)).toBeLessThanOrEqual(2_000);
      // Only the one-time carrier framing measurement in plugin-sdk may invoke TextEncoder;
      // summary binary-search probes must not allocate via TextEncoder.encode.
      expect(encodeSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      encodeSpy.mockRestore();
    }

    expect(encodeUtf8(JSON.stringify(truncatedSummaryValue)).byteLength).toBe(measureUtf8JsonBytes(truncatedSummaryValue));
  });
});
