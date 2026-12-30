import type { TransportHandler } from '@/agent/transport/TransportHandler';
import { isPureJsonObjectOrArrayStdoutFilter } from '@/agent/transport/utils/jsonStdoutFilter';
import { getHolderReplayRange, joinHolderReplayRanges, setHolderReplayRange, type HolderReplayRange } from '@happier-dev/agent-session-host/sessionHolderReplayPosition';

const preparsedAcpFrames = new WeakMap<Uint8Array, unknown>();

/**
 * Consume a freshly-parsed JSON object/array frame attached to a `Uint8Array` emitted
 * by `createAcpFilteredStdoutReadable`, so `createAcpNdJsonStream` avoids a redundant
 * UTF-8 decode + `JSON.parse` pass. Consumed at most once to avoid retaining payloads.
 */
export function takePreparsedAcpFrame(chunk: Uint8Array): unknown | undefined {
  const parsed = preparsedAcpFrames.get(chunk);
  if (parsed !== undefined) preparsedAcpFrames.delete(chunk);
  return parsed;
}

type MultilineJsonState = {
  chunks: string[];
  bytes: number;
  range?: HolderReplayRange;
  depth: number;
  inString: boolean;
  escaped: boolean;
  unbalanced: boolean;
};

function advanceJsonContainerScan(
  text: string,
  state: Pick<MultilineJsonState, 'depth' | 'inString' | 'escaped' | 'unbalanced'>,
): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (state.inString) {
      if (state.escaped) {
        state.escaped = false;
      } else if (code === 0x5c /* \ */) {
        state.escaped = true;
      } else if (code === 0x22 /* " */) {
        state.inString = false;
      }
      continue;
    }
    if (code === 0x22 /* " */) {
      state.inString = true;
    } else if (code === 0x7b /* { */ || code === 0x5b /* [ */) {
      state.depth += 1;
    } else if (code === 0x7d /* } */ || code === 0x5d /* ] */) {
      state.depth -= 1;
      if (state.depth < 0) state.unbalanced = true;
    }
  }
}

export type DroppedStdoutLine = {
  reason:
    | 'transport_filter_null'
    | 'multiline_overflow';
  line: string;
};

export function createAcpFilteredStdoutReadable(params: Readonly<{
  readable: ReadableStream<Uint8Array>;
  transport: TransportHandler;
  onDroppedLine?: (entry: DroppedStdoutLine) => void;
  onDone?: () => void;
  acceptDiscardedRange?: (range: HolderReplayRange) => void;
  /**
   * Maximum bytes to buffer while reassembling a multi-line JSON object/array.
   * This is defensive against providers that emit huge payloads without proper ndJSON framing.
   */
  maxMultilineBytes?: number;
}>): ReadableStream<Uint8Array> {
  const maxMultilineBytes =
    typeof params.maxMultilineBytes === 'number' && Number.isFinite(params.maxMultilineBytes) && params.maxMultilineBytes > 0
      ? Math.trunc(params.maxMultilineBytes)
      : 1_000_000;

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const isPureJsonFilter = isPureJsonObjectOrArrayStdoutFilter(params.transport.filterStdoutLine);

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = params.readable.getReader();
      let pendingFragments: Uint8Array[] = [];
      let pendingRange: HolderReplayRange | undefined;
      let multiline: MultilineJsonState | null = null;
      let seenDecodedBytes = false;

      const drop = (reason: DroppedStdoutLine['reason'], line: string) => {
        params.onDroppedLine?.({ reason, line });
      };

      const enqueueLine = (
        line: string,
        range?: HolderReplayRange,
        parsedObject?: unknown,
        rawLineBytesWithNewline?: Uint8Array,
        alreadyNonEmpty?: boolean,
      ): void => {
        if (!alreadyNonEmpty && !line.trim()) {
          if (range) params.acceptDiscardedRange?.(range);
          return;
        }
        let filtered: string | null | undefined;
        let preparsed = parsedObject;
        if (parsedObject !== undefined && (isPureJsonFilter || !params.transport.filterStdoutLine)) {
          filtered = line;
        } else {
          filtered = params.transport.filterStdoutLine?.(line);
          if (filtered === null) {
            drop('transport_filter_null', line);
            if (range) params.acceptDiscardedRange?.(range);
            return;
          }
          if (filtered !== undefined && filtered !== line) {
            // A custom transport rewrote the line; downstream must parse the rewritten text.
            preparsed = undefined;
          }
        }
        const canReuseRawBytes = rawLineBytesWithNewline !== undefined
          && (filtered === undefined || filtered === line)
          && !line.includes('\uFFFD');
        const bytes = canReuseRawBytes
          ? rawLineBytesWithNewline
          : encoder.encode((filtered ?? line) + '\n');
        if (preparsed !== undefined) {
          preparsedAcpFrames.set(bytes, preparsed);
        }
        controller.enqueue(range ? setHolderReplayRange(bytes, range) : bytes);
      };

      const tryFlushMultiline = (candidate: string, range?: HolderReplayRange): boolean => {
        const trimmed = candidate.trim();
        if (!trimmed) return false;
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
        try {
          const parsed = JSON.parse(trimmed);
          if (typeof parsed !== 'object' || parsed === null) return false;
          enqueueLine(JSON.stringify(parsed), range, parsed, undefined, true);
          return true;
        } catch {
          return false;
        }
      };

      const appendFragment = (fragment: Uint8Array, range: HolderReplayRange | undefined) => {
        pendingFragments.push(fragment);
        pendingRange = joinHolderReplayRanges(pendingRange, range);
      };
      const finishLine = (): Readonly<{ text: string; rawBytes: Uint8Array; range?: HolderReplayRange }> => {
        const len = pendingFragments.length;
        const range = pendingRange;
        pendingRange = undefined;
        if (len === 0) {
          return { text: '', rawBytes: new Uint8Array(0), range };
        }
        const bytes = len === 1 ? pendingFragments[0]! : Buffer.concat(pendingFragments);
        pendingFragments = [];
        seenDecodedBytes = true;
        return { text: decoder.decode(bytes, { stream: true }), rawBytes: bytes, range };
      };

      const handleLine = (line: string, range: HolderReplayRange | undefined, rawLineBytesWithNewline?: Uint8Array) => {
        if (multiline) {
          const nextBytes: number = multiline.bytes + line.length + 1;
          if (nextBytes > maxMultilineBytes) {
            drop('multiline_overflow', multiline.chunks.join('\n'));
            if (multiline.range) params.acceptDiscardedRange?.(multiline.range);
            multiline = null;
            // Re-process current line normally (it may be a new JSON object or log output).
            enqueueLine(line, range, undefined, rawLineBytesWithNewline);
            return;
          }
          multiline.chunks.push(line);
          multiline.bytes = nextBytes;
          multiline.range = joinHolderReplayRanges(multiline.range, range);
          advanceJsonContainerScan(line, multiline);
          if (multiline.depth <= 0 || multiline.unbalanced) {
            const { chunks, range: closedRange } = multiline;
            multiline = null;
            const candidate = chunks.join('\n');
            // A closed frame that is not JSON is diagnostic output, as on a single line.
            if (!tryFlushMultiline(candidate, closedRange)) enqueueLine(candidate, closedRange);
          }
          return;
        }

        const trimmed = line.trim();
        if (trimmed.length === 0) {
          if (range) params.acceptDiscardedRange?.(range);
          return;
        }
        const firstCode = trimmed.charCodeAt(0);
        const startsObject = firstCode === 0x7b /* { */;
        const startsArray = !startsObject && firstCode === 0x5b /* [ */;
        if (startsObject || startsArray) {
          const lastCode = trimmed.charCodeAt(trimmed.length - 1);
          const couldBeComplete = (startsObject && lastCode === 0x7d /* } */) || (startsArray && lastCode === 0x5d /* ] */);
          if (couldBeComplete) {
            try {
              const parsed = JSON.parse(trimmed);
              if (typeof parsed === 'object' && parsed !== null) {
                enqueueLine(line, range, parsed, rawLineBytesWithNewline, true);
                return;
              }
            } catch {
              // The container scan distinguishes an open frame from a complete diagnostic.
            }
          }
          const nextState: MultilineJsonState = {
            chunks: [line],
            bytes: line.length,
            range,
            depth: 0,
            inString: false,
            escaped: false,
            unbalanced: false,
          };
          advanceJsonContainerScan(line, nextState);
          if (nextState.depth > 0 && !nextState.unbalanced) {
            multiline = nextState;
            return;
          }
        }

        enqueueLine(line, range, undefined, rawLineBytesWithNewline, true);
      };

      const readPendingMultiline = (): MultilineJsonState | null => multiline;

      let completed = false;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;

          // LF is one byte. Keep incomplete records in bytes until we know the
          // raw extent of the line, including a UTF-8 scalar split across frames.
          const range = getHolderReplayRange(value);
          const bytes = Buffer.isBuffer(value)
            ? value
            : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          let start = 0;
          const sliceRange = (end: number): HolderReplayRange | undefined => range && {
            holderInstanceId: range.holderInstanceId,
            start: { sequence: range.start.sequence, byteOffset: range.start.byteOffset + start },
            end: { sequence: range.end.sequence, byteOffset: range.start.byteOffset + end },
          };

          for (let newline = bytes.indexOf(10); newline !== -1; newline = bytes.indexOf(10, start)) {
            if (pendingFragments.length === 0) {
              const lineRange = sliceRange(newline + 1);
              const rawLineBytesWithNewline = bytes.subarray(start, newline + 1);
              // Single-chunk fast path: decode the line directly without pendingFragments/Buffer.concat/slice(0, -1).
              const canFastUtf8 =
                newline > start
                && bytes[newline - 1]! < 0x80
                && (seenDecodedBytes || bytes[start]! !== 0xef);
              let text: string;
              if (canFastUtf8) {
                seenDecodedBytes = true;
                text = bytes.toString('utf8', start, newline);
              } else {
                seenDecodedBytes = true;
                text = decoder.decode(rawLineBytesWithNewline, { stream: true }).slice(0, -1);
              }
              handleLine(text, lineRange, rawLineBytesWithNewline);
            } else {
              appendFragment(bytes.subarray(start, newline + 1), sliceRange(newline + 1));
              const line = finishLine();
              handleLine(line.text.slice(0, -1), line.range, line.rawBytes);
            }
            start = newline + 1;
          }
          if (start < bytes.length) {
            appendFragment(bytes.subarray(start, bytes.length), sliceRange(bytes.length));
          }
        }

        const last = finishLine();
        const tail = last.text + decoder.decode();
        // The ACP stream accepts one final complete frame without a trailing LF.
        const pendingMultiline = readPendingMultiline();
        if (pendingMultiline) {
          const joined = pendingMultiline.chunks.join('\n');
          const candidate = tail.length > 0 ? `${joined}\n${tail}` : joined;
          const range = joinHolderReplayRanges(pendingMultiline.range, last.range);
          if (!tryFlushMultiline(candidate, range)) {
            // Let the canonical ACP stream distinguish protocol failure from diagnostics.
            enqueueLine(candidate, range);
          }
        } else if (tail.length > 0 || last.range) {
          enqueueLine(tail, last.range);
        }
        completed = true;
      } catch (error) {
        controller.error(error);
      } finally {
        reader.releaseLock();
        try {
          params.onDone?.();
        } catch {
          // ignore
        }
        if (completed) controller.close();
      }
    },
  });
}
