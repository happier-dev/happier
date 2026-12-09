import { crc32c, type JsonlForwardLine } from '@happier-dev/plugin-sdk/sessions/file-stores';

// fx v0.0.19 session_manager/log.zig seals both the journal and its index
// with the Castagnoli CRC over the UTF-8 bytes preceding this field.
export function isFxRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readFxCheckedJournalRecord(line: JsonlForwardLine): Record<string, unknown> | null {
  const { rawLine, value } = line;
  const suffix = /,"crc":"([a-f0-9]{8})"\}$/u.exec(rawLine);
  const bytes = Buffer.byteLength(rawLine);
  if (!isFxRecord(value) || !suffix || line.endOffsetBytes - line.startOffsetBytes !== bytes
    || crc32c(Buffer.from(rawLine.slice(0, suffix.index), 'utf8')) !== Number.parseInt(suffix[1]!, 16)) return null;
  return value;
}

export type FxJournalFrame = Readonly<Record<string, unknown> & { seq: number; ts: number; kind: string }>;

export function readFxJournalFrame(line: JsonlForwardLine): FxJournalFrame | null {
  const frame = readFxCheckedJournalRecord(line);
  if (!frame || frame.v !== 1 || typeof frame.seq !== 'number' || !Number.isSafeInteger(frame.seq) || frame.seq < 1
    || typeof frame.ts !== 'number' || !Number.isSafeInteger(frame.ts) || frame.ts < 0 || typeof frame.kind !== 'string') return null;
  return { ...frame, seq: frame.seq, ts: frame.ts, kind: frame.kind };
}

export function readFxJournalHeader(frame: FxJournalFrame | null, id: string) {
  if (!frame || frame.seq !== 1 || frame.kind !== 'session_created' || frame.id !== id || typeof frame.workspace !== 'string'
    || (frame.role !== 'root' && frame.role !== 'child')) return null;
  return { id, cwd: frame.workspace, createdAtMs: frame.ts, child: frame.role === 'child' };
}
