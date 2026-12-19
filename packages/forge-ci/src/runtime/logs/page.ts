import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '@happier-dev/plugin-sdk/actions';
import { fitActionResultTextV1 } from '@happier-dev/triage-sources/projection/actionResultText';
import type { ForgeCiActionResultByOperationV1, ForgeCiLogSelectionV1, ForgeCiLogV1 } from '@happier-dev/triage-protocol/ci/v1';
import { forgeCiJobKeyV1 } from '../identity.js';
import { decodeForgeCiLogBytesV1, sameForgeCiLogContentV1, type ForgeCiLogIndexV1 } from './index.js';
import { selectForgeCiLogLinesV1 } from './selection.js';
import { newlineCount, utf8ByteLength } from './utf8.js';

type AvailableLog = Extract<ForgeCiLogV1, { kind: 'available' }>;
type LogValue = Readonly<{ kind: 'value'; value: ForgeCiLogV1 }>;
type Fragment = Extract<AvailableLog, { fragments: unknown }>['fragments'][number];

/** In-process only. The provider's source-private codec binds this position to authority and query. */
export type ForgeCiLogPagePositionV1 = Readonly<{ lineIndex: number; utf16Offset: number }>;

const encoder = new TextEncoder();
function unavailable(code: string): ForgeCiActionResultByOperationV1['readJobLog'] {
  return { kind: 'unavailable', failure: { class: 'unsupportedContract', code } };
}
function splitsSurrogate(text: string, offset: number): boolean {
  return offset > 0 && offset < text.length && text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff
    && text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff;
}

/** Fits the canonical read result, preserving original bytes rather than reconstituting display text. */
export function projectForgeCiLogPageV1(input: Readonly<{
  index: ForgeCiLogIndexV1;
  selection: ForgeCiLogSelectionV1;
  position?: ForgeCiLogPagePositionV1;
  maxSerializedBytes?: number;
  measureSerializedBytes?(result: LogValue): number;
  mintContinuation(position: ForgeCiLogPagePositionV1): string | null;
}>): ForgeCiActionResultByOperationV1['readJobLog'] {
  const selected = selectForgeCiLogLinesV1(input.index, input.selection);
  if (selected.kind !== 'value') return selected;
  const requested = input.position ?? { lineIndex: 0, utf16Offset: 0 };
  if (!Number.isSafeInteger(requested.lineIndex) || !Number.isSafeInteger(requested.utf16Offset)
    || requested.lineIndex < 0 || requested.lineIndex > selected.lines.length || requested.utf16Offset < 0
    || requested.lineIndex === selected.lines.length && requested.utf16Offset !== 0) return unavailable('invalid_log_page_position');
  const startingLine = selected.lines[requested.lineIndex];
  if (startingLine && (requested.utf16Offset > startingLine.originalText.length || splitsSurrogate(startingLine.originalText, requested.utf16Offset))) {
    return unavailable('invalid_log_page_position');
  }
  const segments: Array<{ offset: number; length: number; lineIndex: number; rawOffset: number }> = [];
  const runs: Array<{ offset: number; text: string; startLine: number; startByte: number }> = [];
  let activeRun: { offset: number; chunks: string[]; startLine: number; startByte: number; endByte: number; nextLine: number } | undefined;
  let length = 0;
  for (let i = requested.lineIndex; i < selected.lines.length; i += 1) {
    const line = selected.lines[i]!;
    const rawOffset = i === requested.lineIndex ? requested.utf16Offset : 0;
    const text = rawOffset === 0 ? line.originalText : line.originalText.slice(rawOffset);
    if (text.length === 0) continue;
    const startByte = rawOffset === 0
      ? line.originalStartByte
      : line.originalStartByte + utf8ByteLength(line.originalText.slice(0, rawOffset));
    const endByte = startByte + utf8ByteLength(text);
    const nextLine = line.number + newlineCount(text);
    segments.push({ offset: length, length: text.length, lineIndex: i, rawOffset });
    if (activeRun && activeRun.endByte === startByte && activeRun.nextLine === line.number) {
      activeRun.chunks.push(text);
      activeRun.endByte = endByte;
      activeRun.nextLine = nextLine;
    } else {
      if (activeRun) {
        runs.push({ offset: activeRun.offset, text: activeRun.chunks.join(''), startLine: activeRun.startLine, startByte: activeRun.startByte });
      }
      activeRun = { offset: length, chunks: [text], startLine: line.number, startByte, endByte, nextLine };
    }
    length += text.length;
  }
  if (activeRun) {
    runs.push({ offset: activeRun.offset, text: activeRun.chunks.join(''), startLine: activeRun.startLine, startByte: activeRun.startByte });
  }
  const remaining = runs.length === 0 ? '' : runs.length === 1 ? runs[0]!.text : runs.map(run => run.text).join('');
  const resumeLine = startingLine ?? selected.lines.at(-1);
  const resumePrefix = startingLine ? startingLine.originalText.slice(0, requested.utf16Offset) : resumeLine?.originalText ?? '';
  const resumeStartLine = resumeLine ? resumeLine.number + newlineCount(resumePrefix) : input.index.log.startLine;
  const resumeStartByte = resumeLine ? resumeLine.originalStartByte + utf8ByteLength(resumePrefix) : input.index.log.startByte;
  const positionFor = (included: number): ForgeCiLogPagePositionV1 => {
    let low = 0;
    let high = segments.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const segment = segments[mid]!;
      if (included < segment.offset + segment.length) high = mid;
      else low = mid + 1;
    }
    const segment = segments[low];
    if (segment) {
      return { lineIndex: segment.lineIndex, utf16Offset: segment.rawOffset + Math.max(0, included - segment.offset) };
    }
    return { lineIndex: selected.lines.length, utf16Offset: 0 };
  };
  const project = (prefix: string, _truncated: boolean): LogValue => {
    const fragments: Fragment[] = [];
    for (const run of runs) {
      if (run.offset >= prefix.length) break;
      const remainingInPrefix = prefix.length - run.offset;
      const text = remainingInPrefix >= run.text.length ? run.text : run.text.slice(0, remainingInPrefix);
      fragments.push({ text, startLine: run.startLine, startByte: run.startByte });
    }
    const hasMore = prefix.length < remaining.length;
    const continuation = hasMore ? input.mintContinuation(positionFor(prefix.length)) : input.index.continuation;
    if (hasMore && (continuation === null || continuation.length === 0)) throw new RangeError('log_page_cursor_unavailable');
    // `complete` carries native EOF. The receiving index separately proves original prefix/no gaps.
    const sourceEof = input.selection.kind === 'all' ? input.index.log.complete
      : input.index.complete && selected.lines.length === input.index.lines.length;
    const first = fragments[0];
    const base = { kind: 'available' as const, job: input.index.job, logId: input.index.logId,
      startLine: first?.startLine ?? resumeStartLine,
      startByte: first?.startByte ?? resumeStartByte,
      complete: sourceEof && !hasMore && continuation === null, continuation };
    return { kind: 'value', value: first ? { ...base, fragments } : { ...base, text: '' } };
  };
  try {
    const value = fitActionResultTextV1(remaining, project, {
      maxSerializedBytes: input.maxSerializedBytes ?? EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
      measureSerializedBytes: input.measureSerializedBytes ?? measureExternalActionResultResponseEnvelopeUtf8BytesV1,
    });
    if (remaining.length > 0 && value.value.kind === 'available' && 'text' in value.value && value.value.text.length === 0) return unavailable('insufficient_log_page_budget');
    return value;
  } catch (error) {
    if (error instanceof RangeError && error.message === 'log_page_cursor_unavailable') return unavailable(error.message);
    if (error instanceof RangeError && (error.message === 'action_result_base_exceeds_serialized_boundary' || error.message === 'invalid_serialized_boundary')) return unavailable('insufficient_log_page_budget');
    throw error;
  }
}

function fragmentsOf(log: AvailableLog): readonly Fragment[] {
  return 'fragments' in log ? log.fragments : [{ text: log.text, startLine: log.startLine, startByte: log.startByte }];
}

/** Combines observations of one immutable native log; this is neither a stream nor a cursor store. */
export function mergeForgeCiLogPagesV1(input: Readonly<{ previous?: AvailableLog; page: AvailableLog }>): ForgeCiActionResultByOperationV1['readJobLog'] {
  const { previous, page } = input;
  if (!previous) return { kind: 'value', value: page };
  if (previous.logId !== page.logId || forgeCiJobKeyV1(previous.job) !== forgeCiJobKeyV1(page.job)) return unavailable('log_page_identity_mismatch');
  if (sameForgeCiLogContentV1(previous, page)) {
    const complete = previous.complete || page.complete;
    const continuation = previous.complete && previous.continuation === null ? null : page.continuation;
    return { kind: 'value', value: complete === previous.complete && continuation === previous.continuation
      ? previous : { ...previous, complete, continuation } };
  }
  const previousFragments = fragmentsOf(previous);
  const combined = [...previousFragments, ...fragmentsOf(page)].sort((a, b) => a.startByte - b.startByte || a.startLine - b.startLine);
  const fragments: Fragment[] = [];
  let lastEndByte = 0;
  let lastEndLine = 0;
  let lastBytes: Uint8Array | undefined;
  for (const fragment of combined) {
    const last = fragments.at(-1);
    if (!last || fragment.startByte > lastEndByte) {
      fragments.push(fragment);
      lastEndByte = fragment.startByte + utf8ByteLength(fragment.text);
      lastEndLine = fragment.startLine + newlineCount(fragment.text);
      lastBytes = undefined;
      continue;
    }
    if (fragment.startByte === lastEndByte) {
      if (lastEndLine !== fragment.startLine) return unavailable('log_page_position_mismatch');
      if (fragment.text.length === 0) continue;
      fragments.push(fragment);
      lastEndByte = fragment.startByte + utf8ByteLength(fragment.text);
      lastEndLine = fragment.startLine + newlineCount(fragment.text);
      lastBytes = undefined;
      continue;
    }
    lastBytes ??= encoder.encode(last.text);
    const bytes = encoder.encode(fragment.text);
    const relative = fragment.startByte - last.startByte;
    const expectedLine = last.startLine + newlineCount(decodeForgeCiLogBytesV1([lastBytes.subarray(0, relative)]));
    if (expectedLine !== fragment.startLine) return unavailable('log_page_position_mismatch');
    const overlap = Math.min(lastEndByte - fragment.startByte, bytes.byteLength);
    for (let i = 0; i < overlap; i += 1) if (lastBytes[relative + i] !== bytes[i]) return unavailable('log_page_content_mismatch');
    if (bytes.byteLength <= overlap) continue;
    const tailBytes = bytes.subarray(overlap);
    const text = decodeForgeCiLogBytesV1([tailBytes]);
    const clipped: Fragment = { text, startByte: fragment.startByte + overlap,
      startLine: fragment.startLine + newlineCount(decodeForgeCiLogBytesV1([bytes.subarray(0, overlap)])) };
    fragments.push(clipped);
    lastEndByte = clipped.startByte + tailBytes.byteLength;
    lastEndLine = clipped.startLine + newlineCount(text);
    lastBytes = tailBytes;
  }
  const same = fragments.length === previousFragments.length && fragments.every((fragment, i) => {
    const old = previousFragments[i]!;
    return fragment.startByte === old.startByte && fragment.startLine === old.startLine && fragment.text === old.text;
  });
  const complete = previous.complete || page.complete;
  // Re-observing an already retained page cannot reopen a completed immutable walk.
  const continuation = same && previous.complete && previous.continuation === null ? null : page.continuation;
  if (same && complete === previous.complete && continuation === previous.continuation) return { kind: 'value', value: previous };
  const first = fragments[0];
  return { kind: 'value', value: first ? { kind: 'available', job: previous.job, logId: previous.logId,
    startLine: first.startLine, startByte: first.startByte, complete, continuation, fragments }
    : { kind: 'available', job: previous.job, logId: previous.logId, startLine: previous.startLine, startByte: previous.startByte, complete, continuation, text: '' } };
}
