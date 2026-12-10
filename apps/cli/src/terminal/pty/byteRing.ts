import { Buffer } from 'node:buffer';

type TerminalByteRingChunkMetadata = Readonly<{
  seq: number;
  byteOffset: number;
  byteLength: number;
  timestampMs: number;
}>;

export type TerminalByteRingChunk = TerminalByteRingChunkMetadata & Readonly<{ bytes: Buffer }>;

export type TerminalByteRingGap = Readonly<{
  droppedBeforeByteOffset: number;
  nextAvailableByteOffset: number;
  reason: 'ring_overflow' | 'consumer_too_slow';
}>;

export type TerminalByteRingReadResult = Readonly<{
  chunks: readonly TerminalByteRingChunk[];
  nextByteOffset: number;
  availableByteOffset: number;
  droppedBeforeByteOffset: number;
  totalBytesWritten: number;
  gap?: TerminalByteRingGap;
}>;

export type TerminalByteRing = Readonly<{
  write: (bytes: Uint8Array | Buffer) => TerminalByteRingChunkMetadata | null;
  read: (input: Readonly<{ byteOffset: number; maxBytes: number; maxChunks: number }>) => TerminalByteRingReadResult;
  forEachChunkReverse: (visit: (bytes: Buffer) => boolean | void) => void;
  clear: () => void;
  bounds: () => Readonly<{
    availableByteOffset: number;
    totalBytesWritten: number;
    droppedBeforeByteOffset: number;
    chunkCount: number;
    retainedBytes: number;
  }>;
}>;

type StoredChunk = {
  seq: number;
  byteOffset: number;
  bytes: Buffer;
  timestampMs: number;
};

export function createTerminalByteRing(params: Readonly<{
  maxBytes: number;
  maxChunks: number;
  now?: () => number;
}>): TerminalByteRing {
  const maxBytes = Math.max(1, Math.trunc(params.maxBytes));
  const maxChunks = Math.max(1, Math.trunc(params.maxChunks));
  const now = params.now ?? (() => Date.now());

  let slots: Array<StoredChunk | undefined> = [];
  let head = 0;
  let count = 0;
  let retainedBytes = 0;
  let nextSeq = 0;
  let nextByteOffset = 0;
  let droppedBeforeByteOffset = 0;

  const at = (logicalIndex: number): StoredChunk => {
    const idx = head + logicalIndex;
    return slots[idx >= slots.length ? idx - slots.length : idx]!;
  };

  const pushChunk = (stored: StoredChunk): void => {
    if (count === slots.length) {
      const nextCapacity = Math.min(maxChunks + 1, Math.max(16, slots.length * 2));
      const nextSlots = new Array<StoredChunk | undefined>(nextCapacity);
      for (let i = 0; i < count; i += 1) {
        nextSlots[i] = at(i);
      }
      slots = nextSlots;
      head = 0;
    }
    const tail = head + count;
    slots[tail >= slots.length ? tail - slots.length : tail] = stored;
    count += 1;
  };

  const dropOldest = () => {
    if (count === 0) return false;
    const removed = slots[head]!;
    slots[head] = undefined;
    head += 1;
    if (head === slots.length) head = 0;
    count -= 1;
    retainedBytes -= removed.bytes.length;
    droppedBeforeByteOffset = Math.max(droppedBeforeByteOffset, removed.byteOffset + removed.bytes.length);
    return true;
  };

  const trim = () => {
    while (count > maxChunks || retainedBytes > maxBytes) {
      if (!dropOldest()) break;
    }
  };

  const write = (input: Uint8Array | Buffer): TerminalByteRingChunkMetadata | null => {
    if (!input.length) return null;

    const writeOffset = nextByteOffset;
    nextByteOffset += input.length;

    const dropFromChunk = Math.max(0, input.length - maxBytes);
    const bytes = Buffer.from(dropFromChunk > 0 ? input.subarray(dropFromChunk) : input);
    const byteOffset = writeOffset + dropFromChunk;
    if (dropFromChunk > 0) {
      droppedBeforeByteOffset = Math.max(droppedBeforeByteOffset, byteOffset);
    }

    const timestampMs = now();
    const stored: StoredChunk = {
      seq: nextSeq,
      byteOffset,
      bytes,
      timestampMs,
    };
    nextSeq += 1;
    pushChunk(stored);
    retainedBytes += stored.bytes.length;
    // Elapsed time does not consume memory. Keep reload history until the
    // existing byte/chunk budget requires an observable retention gap.
    trim();

    return {
      seq: stored.seq,
      byteOffset: stored.byteOffset,
      byteLength: stored.bytes.length,
      timestampMs: stored.timestampMs,
    };
  };

  const findFirstChunkIndex = (effectiveByteOffset: number): number => {
    if (count === 0) return 0;
    // Steady-state live viewers read at or near the tail: check the latest chunk in O(1).
    const last = at(count - 1);
    if (effectiveByteOffset >= last.byteOffset) {
      return last.byteOffset + last.bytes.length > effectiveByteOffset ? count - 1 : count;
    }
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const chunk = at(mid);
      if (chunk.byteOffset + chunk.bytes.length <= effectiveByteOffset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  };

  const read = (input: Readonly<{ byteOffset: number; maxBytes: number; maxChunks: number }>): TerminalByteRingReadResult => {
    const requestedByteOffset = Math.max(0, Math.trunc(input.byteOffset));
    const boundedRequestedByteOffset = Math.min(requestedByteOffset, nextByteOffset);
    const effectiveByteOffset = Math.max(boundedRequestedByteOffset, droppedBeforeByteOffset);
    const boundedMaxBytes = Math.max(1, Math.trunc(input.maxBytes));
    const boundedMaxChunks = Math.max(1, Math.trunc(input.maxChunks));

    const out: TerminalByteRingChunk[] = [];
    let returnedBytes = 0;
    let readToOffset = effectiveByteOffset;

    if (count > 0 && effectiveByteOffset < nextByteOffset) {
      const startIndex = findFirstChunkIndex(effectiveByteOffset);
      for (let i = startIndex; i < count; i += 1) {
        const chunk = at(i);
        const chunkEnd = chunk.byteOffset + chunk.bytes.length;
        if (chunkEnd <= effectiveByteOffset) continue;
        if (out.length >= boundedMaxChunks) break;

        const startInChunk = Math.max(0, effectiveByteOffset - chunk.byteOffset);
        const remainingBudget = boundedMaxBytes - returnedBytes;
        if (remainingBudget <= 0) break;
        const slice = chunk.bytes.subarray(startInChunk, startInChunk + remainingBudget);
        if (!slice.length) continue;

        const byteOffset = chunk.byteOffset + startInChunk;
        out.push({
          seq: chunk.seq,
          byteOffset,
          byteLength: slice.length,
          timestampMs: chunk.timestampMs,
          bytes: Buffer.from(slice),
        });
        returnedBytes += slice.length;
        readToOffset = byteOffset + slice.length;
        if (returnedBytes >= boundedMaxBytes) break;
      }
    }

    const result: TerminalByteRingReadResult = {
      chunks: out,
      nextByteOffset: out.length ? readToOffset : effectiveByteOffset,
      availableByteOffset: nextByteOffset,
      droppedBeforeByteOffset,
      totalBytesWritten: nextByteOffset,
      ...(requestedByteOffset < droppedBeforeByteOffset
        ? {
            gap: {
              droppedBeforeByteOffset,
              nextAvailableByteOffset: droppedBeforeByteOffset,
              reason: 'ring_overflow' as const,
            },
          }
        : {}),
    };
    return result;
  };

  return {
    write,
    read,
    forEachChunkReverse: (visit) => {
      for (let i = count - 1; i >= 0; i -= 1) {
        if (visit(at(i).bytes) === false) break;
      }
    },
    clear: () => {
      slots = [];
      head = 0;
      count = 0;
      retainedBytes = 0;
      droppedBeforeByteOffset = nextByteOffset;
    },
    bounds: () => {
      return {
        availableByteOffset: nextByteOffset,
        totalBytesWritten: nextByteOffset,
        droppedBeforeByteOffset,
        chunkCount: count,
        retainedBytes,
      };
    },
  };
}
