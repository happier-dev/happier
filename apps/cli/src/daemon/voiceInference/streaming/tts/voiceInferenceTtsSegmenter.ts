import { createHash } from 'node:crypto';
import { isSpeechSentenceBoundary, isSpeechClauseBoundary, speechSentenceEnd, speechTextEndAtOrBefore } from '@happier-dev/protocol/voice/speechText';

export type VoiceInferenceTtsTextSegment = Readonly<{
  segmentId: string;
  index: number;
  text: string;
  startOffset: number;
  endOffset: number;
  textHash: string;
  isLastSegment: boolean;
}>;

export type SegmentTextForDaemonTtsOptions = Readonly<{
  preferredFirstSegmentMaxChars?: number;
  maxSegmentChars?: number;
}>;

const DEFAULT_FIRST_SEGMENT_MAX_CHARS = 48;
const DEFAULT_MAX_SEGMENT_CHARS = 260;

function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function findSegmentBreak(value: string, start: number, preferredEnd: number, maxSegmentChars: number): number {
  const minEnd = start + Math.max(16, Math.floor((preferredEnd - start) * 0.35));
  for (let index = preferredEnd - 1; index >= minEnd; index -= 1) {
    if (isSpeechSentenceBoundary(value, index)) {
      const end = speechSentenceEnd(value, index);
      if (end <= preferredEnd) return end;
    }
  }
  for (let index = preferredEnd - 1; index >= minEnd; index -= 1) {
    if (isSpeechClauseBoundary(value, index)) {
      const end = speechSentenceEnd(value, index);
      if (end <= preferredEnd) return end;
    }
  }
  // Whitespace has already been normalized. A short prefix still makes a valid segment.
  for (let index = preferredEnd - 1; index > start; index -= 1) {
    if (value[index] === ' ') {
      return index;
    }
  }

  // A leading token can exceed the first segment's preferred budget and still fit whole.
  const tokenStart = value[start] === ' ' ? start + 1 : start;
  const tokenLimit = Math.min(value.length, tokenStart + maxSegmentChars);
  let end = preferredEnd;
  while (end < tokenLimit && value[end] !== ' ') end += 1;
  return end === value.length || value[end] === ' ' ? end : speechTextEndAtOrBefore(value, preferredEnd);
}

function findFirstSentenceBoundary(value: string, start: number, maxEnd: number): number | null {
  for (let index = start; index < Math.min(maxEnd, value.length); index += 1) {
    if (isSpeechSentenceBoundary(value, index)) {
      const end = speechSentenceEnd(value, index);
      return end <= maxEnd ? end : null;
    }
  }
  return null;
}

function trimRange(value: string, start: number, end: number): Readonly<{ start: number; end: number; text: string }> {
  let trimmedStart = start;
  let trimmedEnd = end;
  while (trimmedStart < trimmedEnd && /\s/u.test(value[trimmedStart] ?? '')) {
    trimmedStart += 1;
  }
  while (trimmedEnd > trimmedStart && /\s/u.test(value[trimmedEnd - 1] ?? '')) {
    trimmedEnd -= 1;
  }
  return {
    start: trimmedStart,
    end: trimmedEnd,
    text: value.slice(trimmedStart, trimmedEnd),
  };
}

export function segmentTextForDaemonTts(
  text: string,
  options?: SegmentTextForDaemonTtsOptions,
): readonly VoiceInferenceTtsTextSegment[] {
  const source = text.replace(/\s+/gu, ' ').trim();
  if (!source) {
    return [];
  }

  const firstMax = Math.max(24, Math.trunc(options?.preferredFirstSegmentMaxChars ?? DEFAULT_FIRST_SEGMENT_MAX_CHARS));
  const maxSegmentChars = Math.max(firstMax, Math.trunc(options?.maxSegmentChars ?? DEFAULT_MAX_SEGMENT_CHARS));
  const ranges: Array<Readonly<{ start: number; end: number; text: string }>> = [];
  let cursor = 0;

  while (cursor < source.length) {
    const remaining = source.length - cursor;
    const limit = ranges.length === 0 ? Math.min(firstMax, maxSegmentChars) : maxSegmentChars;
    const firstSentenceBoundary = findFirstSentenceBoundary(source, cursor, cursor + limit);
    if (firstSentenceBoundary !== null && firstSentenceBoundary < source.length) {
      const range = trimRange(source, cursor, firstSentenceBoundary);
      if (range.text) {
        ranges.push(range);
      }
      cursor = firstSentenceBoundary;
      continue;
    }
    if (remaining <= limit) {
      const range = trimRange(source, cursor, source.length);
      if (range.text) {
        ranges.push(range);
      }
      break;
    }

    const breakEnd = findSegmentBreak(source, cursor, cursor + limit, maxSegmentChars);
    const range = trimRange(source, cursor, breakEnd);
    if (range.text) {
      ranges.push(range);
    }
    cursor = Math.max(breakEnd, cursor + 1);
  }

  return ranges.map((range, index) => {
    const textHash = hashText(`${range.start}:${range.end}:${range.text}`);
    return {
      segmentId: `seg-${index}-${textHash}`,
      index,
      text: range.text,
      startOffset: range.start,
      endOffset: range.end,
      textHash,
      isLastSegment: index === ranges.length - 1,
    };
  });
}
