/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { lstat, opendir, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { isCanonicalAbsoluteObservationFilePath } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from './paths.js';

import type {
  AgentExternalSessionAccountingObservation,
  AgentExternalSessionsInvocation,
  AgentExternalSessionsReadAccountingRequest,
  AgentExternalSessionsReadAccountingResult,
  AgentExternalSessionsResult,
} from '../../externalSessions.js';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES,
  getAgentExternalSessionsInvocationFailure,
} from '../../externalSessions.js';

// Invocation-owned scalar codec state; never holds raw records or spend facts.
export type AgentAccountingJsonlState = Record<string, string>;
type RecordWitness = { start: number; end: number; hash: string };
type Frontier = { identity: string; size: number; mtime: number; offset: number; state: AgentAccountingJsonlState; lastRecord?: RecordWitness;
  view?: { physicalSize: number; decodedSize: number } };
/** The time of a log in which a page ended early. Seen again, it is read on. A log whose last line was cut off is finished. */
const UNFINISHED = 0;
const isUnfinished = ({ mtime, offset, size }: Frontier): boolean => mtime === UNFINISHED && offset < size;
const HISTORY_UNREAD = 'native_history_left_unread';
type Cursor = { v: 1; source: string; projection?: string; files: Record<string, Frontier>; incomplete: boolean; incompleteReason?: string };
type LogicalFilePath = (physicalPath: string) => string | null;
type AccountingJsonlFileFormat = Readonly<{
  /** The logical path is also the preferred physical path when both forms exist. */
  logicalFilePath: LogicalFilePath;
  /** Open a seekable JSONL view for a physical file whose path differs from its logical name. */
  withReadView<T>(physicalPath: string, invocation: AgentExternalSessionsInvocation, read: (path: string) => Promise<T>): Promise<T>;
  /** This format replaces plain JSONL with an archive at the same logical path. */
  retainsPlainFrontierInReadView?: boolean;
}>;
type ListedFile = { path: string; logical: string; key: string; info?: Stats };
/** The file a page stopped in and any census entries it still has to visit. */
const pausedReads = new Map<string, Readonly<{
  cursor: string;
  file: Readonly<{ key: string; info: Stats }>;
  files?: readonly ListedFile[];
}>>();
const plainJsonlPath: LogicalFilePath = path => path.endsWith('.jsonl') ? path : null;
export type AgentAccountingJsonlProjection = Readonly<{
  state: AgentAccountingJsonlState;
  observations: readonly AgentExternalSessionAccountingObservation[];
  incomplete?: boolean;
  incompleteReason?: string;
}>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hash(value: string): string { return createHash('sha256').update(value).digest('base64url'); }
function jsonBytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value)); }
function encode(cursor: Cursor): string { return Buffer.from(JSON.stringify(cursor)).toString('base64url'); }
function decode(raw: string): Cursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (!record(value) || value.v !== 1 || typeof value.source !== 'string' || !record(value.files) || typeof value.incomplete !== 'boolean') return null;
    const files: Record<string, Frontier> = {};
    for (const [key, entry] of Object.entries(value.files)) {
      if (!record(entry) || typeof entry.identity !== 'string' || !record(entry.state)) return null;
      if (!['size', 'mtime', 'offset'].every((field) => typeof entry[field] === 'number' && Number.isFinite(entry[field]) && Number(entry[field]) >= 0)) return null;
      if (!Object.values(entry.state).every((field) => typeof field === 'string') || Number(entry.offset) > Number(entry.size)) return null;
      let lastRecord: RecordWitness | undefined;
      if (entry.lastRecord !== undefined) {
        const witness = entry.lastRecord;
        if (!record(witness) || typeof witness.hash !== 'string' || !witness.hash
          || typeof witness.start !== 'number' || !Number.isSafeInteger(witness.start) || witness.start < 0
          || typeof witness.end !== 'number' || !Number.isSafeInteger(witness.end)
          || witness.end <= witness.start || witness.end > Number(entry.offset)) return null;
        lastRecord = { start: witness.start, end: witness.end, hash: witness.hash };
      }
      let view: Frontier['view'];
      if (entry.view !== undefined) {
        const { view: input } = entry;
        if (!record(input) || typeof input.physicalSize !== 'number' || !Number.isSafeInteger(input.physicalSize) || input.physicalSize < 0
          || typeof input.decodedSize !== 'number' || !Number.isSafeInteger(input.decodedSize) || input.decodedSize < Number(entry.size)) return null;
        view = { physicalSize: input.physicalSize, decodedSize: input.decodedSize };
      }
      files[key] = { identity: entry.identity, size: Number(entry.size), mtime: Number(entry.mtime), offset: Number(entry.offset), state: entry.state as AgentAccountingJsonlState,
        ...(lastRecord ? { lastRecord } : {}), ...(view ? { view } : {}) };
    }
    return { v: 1, source: value.source, ...(typeof value.projection === 'string' ? { projection: value.projection } : {}), files, incomplete: value.incomplete,
      ...(typeof value.incompleteReason === 'string' ? { incompleteReason: value.incompleteReason } : {}) };
  } catch { return null; }
}
export async function discoverAgentAccountingJsonlSource(roots: readonly string[], signal: AbortSignal,
  logicalFilePath: LogicalFilePath = plainJsonlPath): Promise<Readonly<{
  files: readonly string[]; topologyDirectories: readonly string[]; available: boolean;
}>> {
  const files = new Map<string, string>();
  const directories = new Set(roots);
  function addFile(path: string): void {
    const logical = logicalFilePath(path);
    if (logical !== null && (logical === path || !files.has(logical))) files.set(logical, path);
  }
  async function walk(path: string): Promise<void> {
    signal.throwIfAborted();
    // Agents remove their own folders at any time: one gone since it was listed holds nothing, and is no failure.
    const directory = await opendir(path).catch((error: unknown) => {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!directory) return;
    directories.add(path);
    for await (const entry of directory) {
      signal.throwIfAborted();
      const child = join(path, entry.name);
      // The observation refuses a name with a line break, and with it every other file of the source.
      if (!isCanonicalAbsoluteObservationFilePath(child)) continue;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) addFile(child);
    }
  }
  let available = false;
  for (const root of roots) {
    const info = await stat(root).catch((error: unknown) => {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    available = true;
    if (info.isDirectory()) await walk(root);
    else if (info.isFile()) addFile(root);
  }
  return { files: [...files.values()].sort(), topologyDirectories: [...directories].sort(), available };
}
function identity(info: Awaited<ReturnType<typeof stat>>): string {
  return `${info.dev}:${info.ino}:${info.birthtimeMs}`;
}

// Each string entry contributes its quoted key and value, a colon, and one comma.
function stateEntryBytes(key: string, value: string): number {
  return jsonBytes(key) + jsonBytes(value) + 2;
}

function stateContentBytes(state: AgentAccountingJsonlState): number {
  const size = jsonBytes(state);
  return size === 2 ? 0 : size - 1;
}

// Track the original value only on the first write to each key in this record.
function trackStateEdits(state: AgentAccountingJsonlState) {
  let undo: Map<string | symbol, string | undefined> | undefined;
  const remember = (key: string | symbol) => {
    undo ??= new Map();
    if (!undo.has(key)) undo.set(key, Object.hasOwn(state, key) ? Reflect.get(state, key) : undefined);
  };
  const proxy = new Proxy(state, {
    set(target, key, value: string) {
      remember(key);
      return Reflect.set(target, key, value);
    },
    deleteProperty(target, key) {
      remember(key);
      return Reflect.deleteProperty(target, key);
    },
  });
  return {
    proxy,
    contentBytes(before: number) {
      let bytes = before;
      if (undo) for (const [key, value] of undo) {
        if (typeof key !== 'string') continue;
        if (value !== undefined) bytes -= stateEntryBytes(key, value);
        if (Object.hasOwn(state, key)) bytes += stateEntryBytes(key, state[key]!);
      }
      return bytes;
    },
    rollback() {
      if (undo) for (const [key, value] of undo) {
        if (value === undefined) Reflect.deleteProperty(state, key);
        else if (Object.hasOwn(state, key)) Reflect.set(state, key, value);
        else Object.defineProperty(state, key, { value, enumerable: true, configurable: true, writable: true });
      }
    },
  };
}

const SHA256_B64URL_PLACEHOLDER = 'A'.repeat(43);
// Measure a witness property with its leading comma and without the two offset numbers.
const witnessPropertyBytes = jsonBytes({ lastRecord: { start: 0, end: 0, hash: SHA256_B64URL_PLACEHOLDER } }) - 3;

/** Reread every file from its start. One that no read has finished stays listed, because it can be gone since. */
function restartFrontiers(files: Record<string, Frontier>): Record<string, Frontier> {
  return Object.fromEntries(Object.entries(files).filter(([, frontier]) => isUnfinished(frontier)).map(([key, { identity, size, mtime }]) =>
    [key, { identity, size, mtime, offset: 0, state: {} }]));
}

async function* completeRecords(path: string, startOffset: number, size: number, signal: AbortSignal,
  onPartial?: () => void): AsyncGenerator<Readonly<{ value: unknown; malformed: boolean; offset: number; endOffset: number; rawLine?: Buffer }>> {
  if (startOffset === size) return;
  const stream = createReadStream(path, { start: startOffset, end: size - 1, signal });
  let carryChunks: Buffer[] = [];
  let carryBytes = 0;
  let offset = startOffset;
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      let start = 0;
      while (true) {
        const nl = buffer.indexOf(10, start);
        if (nl === -1) {
          if (start < buffer.length) {
            carryChunks.push(start === 0 ? buffer : buffer.subarray(start));
            carryBytes += buffer.length - start;
          }
          break;
        }
        let rawLine: Buffer;
        if (carryChunks.length > 0) {
          carryChunks.push(buffer.subarray(start, nl + 1));
          rawLine = Buffer.concat(carryChunks, carryBytes + (nl + 1 - start));
          carryChunks = [];
          carryBytes = 0;
        } else {
          rawLine = buffer.subarray(start, nl + 1);
        }
        const endOffset = offset + rawLine.length;
        const line = rawLine.subarray(0, rawLine.length - 1).toString('utf8').trim();
        if (line) {
          let value: unknown; let malformed = false;
          try { value = JSON.parse(line); } catch { malformed = true; }
          yield { value, malformed, offset, endOffset, rawLine };
        } else yield { value: null, malformed: false, offset, endOffset };
        offset = endOffset; start = nl + 1;
      }
    }
    if (carryBytes > 0) onPartial?.();
  } finally { stream.destroy(); }
}

async function matchesRecordWitness(path: string, witness: RecordWitness, signal: AbortSignal): Promise<boolean> {
  const stream = createReadStream(path, { start: witness.start, end: witness.end - 1, signal });
  const digest = createHash('sha256');
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      digest.update(buffer); bytes += buffer.length;
    }
    return bytes === witness.end - witness.start && digest.digest('base64url') === witness.hash;
  } finally { stream.destroy(); }
}

/** Source-owned frontier over complete appended JSONL records. Raw records are
 * released after projection; only normalized accounting and codec state survive.
 * An explicit budget includes the whole result. By default only observations
 * count, so paging can advance even after the opaque frontier outgrows a page. */
export async function readAgentAccountingJsonlSource(params: Readonly<{
  roots: readonly string[];
  sourceKey: string;
  /** What `projectRecord` declares about each record. When it changes, the source is reread once and its records are corrected. */
  projection?: string;
  cursor?: string;
  invocation: AgentExternalSessionsInvocation & Pick<AgentExternalSessionsReadAccountingRequest, 'changedFiles'>;
  fileFormat?: AccountingJsonlFileFormat;
  projectRecord: (record: unknown, state: AgentAccountingJsonlState, filePath: string, recordOffsetBytes: number,
    context: Readonly<{ readFileState(filePath: string): Promise<Readonly<{ state: AgentAccountingJsonlState; complete: boolean }> | null> }>)
    => AgentAccountingJsonlProjection | Promise<AgentAccountingJsonlProjection>;
}>): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>> {
  const stopped = getAgentExternalSessionsInvocationFailure(params.invocation);
  if (stopped) return stopped;
  const source = hash(params.sourceKey);
  let previous = params.cursor ? decode(params.cursor) : null;
  const ok = (value: AgentExternalSessionsReadAccountingResult): AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult> => ({ ok: true, value });
  if (params.cursor && (!previous || previous.source !== source)) return ok({ outcome: 'gap_or_cursor_expired' });
  // An older reader gave this reason for every log that went, also after it had read it to its end.
  const hadOldMark = previous?.incompleteReason === 'native_source_history_unavailable';
  if (previous && hadOldMark) previous = { ...previous, incomplete: false, incompleteReason: undefined };
  const reprojects = previous !== null && previous.projection !== params.projection;
  if (previous && reprojects) {
    const historyLost = previous.incompleteReason === HISTORY_UNREAD;
    previous = { v: 1, source, files: restartFrontiers(previous.files), incomplete: historyLost,
      ...(historyLost ? { incompleteReason: HISTORY_UNREAD } : {}) };
  }
  const cursor: Cursor = { v: 1, source, files: {}, incomplete: false, ...previous,
    ...(params.projection === undefined ? {} : { projection: params.projection }) };
  cursor.files = { ...cursor.files };
  const observations: AgentExternalSessionAccountingObservation[] = [];
  let changed = !previous || reprojects || hadOldMark;
  const budget = params.invocation.maxSerializedBytes;
  const recordIssue = () => cursor.incomplete ? cursor.incompleteReason ?? 'unrecognized_accounting_record'
    : Object.values(cursor.files).some(isUnfinished) ? HISTORY_UNREAD : undefined;
  const advanced = (nextCursor: string, rows: readonly AgentExternalSessionAccountingObservation[], reason: string | undefined) =>
    ok({ outcome: 'advanced', observations: rows, nextCursor,
      coverage: reason === undefined ? { complete: true } : { complete: false, reason } });
  const result = (pagePending = false) => advanced(encode(cursor), observations, pagePending ? 'reading' : recordIssue());
  const fits = (value: unknown) => budget === undefined || jsonBytes(value) <= budget;
  try {
    const { fileFormat } = params;
    const logicalFilePath = fileFormat?.logicalFilePath ?? plainJsonlPath;
    let files: readonly ListedFile[] | undefined;
    const lastPause = pausedReads.get(source);
    pausedReads.delete(source);
    const paused = previous && !reprojects && lastPause?.cursor === params.cursor ? lastPause : undefined;
    if (previous && !reprojects && params.invocation.changedFiles?.length) {
      const hints = [...new Set(params.invocation.changedFiles)].sort();
      const realpathIfPresent = (path: string) => realpath(path).catch((error: unknown) => {
        if (record(error) && error.code === 'ENOENT') return null;
        throw error;
      });
      const lstatIfPresent = (path: string) => lstat(path).catch((error: unknown) => {
        if (record(error) && error.code === 'ENOENT') return null;
        throw error;
      });
      const resolveRoots = () => Promise.all(params.roots.map(async root => ({ root, physical: await realpathIfPresent(root) })));
      let roots: ReturnType<typeof resolveRoots> | undefined;
      const observed = await Promise.all(hints.map(async hint => {
        const logical = logicalFilePath(hint);
        if (logical === null) {
          // Another kind of file, there or gone again, holds no records. A folder may.
          const info = await lstatIfPresent(hint);
          return !info || info.isFile() ? undefined : null;
        }
        const key = hash(logical);
        const newName = !Object.hasOwn(previous.files, key);
        if (newName && !params.roots.some(root => isCanonicalAbsolutePathInsideRoot(root, hint))) return null;
        const plainSibling = hint === logical ? null : await lstatIfPresent(logical);
        const path = plainSibling?.isFile() ? logical : hint;
        const info = path === logical && plainSibling ? plainSibling : await lstatIfPresent(path);
        if (!info?.isFile()) return null;
        if (newName) {
          // A new name must be discoverable by the same census, which walks
          // admitted roots and does not descend into symlinked directories.
          const canonical = await realpathIfPresent(path);
          if (!canonical || !(await (roots ??= resolveRoots())).some(({ root, physical }) =>
            physical !== null && isCanonicalAbsolutePathInsideRoot(root, path)
              && canonicalAbsolutePathsEqual(join(physical, relative(root, path)), canonical))) return null;
        }
        return { path, logical, key, info };
      }));
      // A removed log and a directory change need a census.
      if (observed.every(entry => entry !== null)) {
        const logs = observed.filter(entry => entry !== undefined);
        files = fileFormat ? [...new Map(logs.map(file => [file.key, file])).values()] : logs;
      }
    }
    const admittedFileKeys = new Set(files?.map(({ key }) => key));
    const listSource = async (): Promise<readonly ListedFile[] | null> => {
      const inventory = await discoverAgentAccountingJsonlSource(params.roots, params.invocation.signal, logicalFilePath);
      if (!inventory.available) return null;
      const listed = inventory.files.map(path => {
        const logical = logicalFilePath(path) ?? path;
        return { path, logical, key: hash(logical) };
      });
      admittedFileKeys.clear();
      for (const { key } of listed) admittedFileKeys.add(key);
      for (const key of Object.keys(cursor.files)) {
        if (admittedFileKeys.has(key)) continue;
        // Agents delete their own old logs. What was read of them stays counted, and the other logs keep their place.
        changed = true;
        if (!isUnfinished(cursor.files[key]!)) delete cursor.files[key];
      }
      return listed;
    };
    const fromCensus = files === undefined;
    // Files can appear, grow or go while a long read is paused, so its last page lists the source once more.
    let continuesListing = false;
    if (!files && paused?.files) {
      files = paused.files;
      for (const { key } of files) admittedFileKeys.add(key);
      continuesListing = true;
    }
    files ??= await listSource() ?? undefined;
    if (!files) return ok({ outcome: 'source_unavailable' });
    const stateReads = new Map<string, Promise<Readonly<{ state: AgentAccountingJsonlState; complete: boolean }> | null>>();
    const readingStates = new Set<string>();
    const context = { async readFileState(path: string): Promise<Readonly<{ state: AgentAccountingJsonlState; complete: boolean }> | null> {
      const canonical = await realpath(path).catch(() => null);
      if (!canonical || readingStates.has(canonical)) return null;
      const key = hash(canonical);
      if (!admittedFileKeys.has(key) && !Object.hasOwn(cursor.files, key)) return null;
      const retained = cursor.files[key];
      const info = await stat(canonical);
      if (retained && retained.identity === identity(info) && retained.size === info.size && retained.mtime === info.mtimeMs && retained.offset === info.size) {
        return { state: retained.state, complete: true };
      }
      const existing = stateReads.get(canonical); if (existing) return existing;
      const read = (async () => {
        readingStates.add(canonical);
        let state: AgentAccountingJsonlState = {}; let complete = true;
        try {
          for await (const item of completeRecords(canonical, 0, info.size, params.invocation.signal, () => { complete = false; })) {
            const stopped = getAgentExternalSessionsInvocationFailure(params.invocation); if (stopped) { complete = false; break; }
            if (item.malformed) { complete = false; continue; }
            if (item.value === null) continue;
            const projection = await params.projectRecord(item.value, state, canonical, item.offset, context);
            state = projection.state;
          }
          const after = await stat(canonical);
          complete &&= identity(after) === identity(info) && after.size === info.size && after.mtimeMs === info.mtimeMs;
          return { state, complete };
        } finally { readingStates.delete(canonical); }
      })();
      stateReads.set(canonical, read); return read;
    } };
    // Count the contents of the files object and observations array, excluding their brackets.
    let fileBytes = budget === undefined ? 0 : jsonBytes(cursor.files) - 2;
    let cursorEnvelopeBytes = budget === undefined ? 0 : jsonBytes({ ...cursor, files: {} });
    const readingEnvelopeBytes = budget === undefined ? 0 : jsonBytes(advanced('', [], 'reading'));
    const measureAdvancedEnvelope = () => Math.max(readingEnvelopeBytes, jsonBytes(advanced('', [], recordIssue())));
    let advancedEnvelopeBytes = budget === undefined ? 0 : measureAdvancedEnvelope();
    let observationBytes = 0;
    const materializeLastRecord = (target: Frontier, pending: Readonly<{ start: number; end: number; rawLine: Buffer }> | undefined) => {
      if (pending) {
        target.lastRecord = {
          start: pending.start,
          end: pending.end,
          hash: createHash('sha256').update(pending.rawLine).digest('base64url'),
        };
      }
    };
    for (let index = 0; ; index++) {
      const interrupted = getAgentExternalSessionsInvocationFailure(params.invocation); if (interrupted) return interrupted;
      if (index === files.length) {
        if (!continuesListing) break;
        continuesListing = false;
        files = await listSource() ?? undefined;
        if (!files) return ok({ outcome: 'source_unavailable' });
        index = -1;
        continue;
      }
      const listed = files;
      const { path, logical, key, info: observedInfo } = listed[index]!;
      const info = observedInfo ?? await stat(path).catch((error: unknown) => {
        // Gone since it was listed: the last listing settles what that means for its history.
        if (continuesListing && record(error) && error.code === 'ENOENT') return null;
        throw error;
      });
      if (!info) continue;
      const known = cursor.files[key];
      const format = path === logical ? undefined : fileFormat;
      const archivedPlain = known && !known.view && format?.retainsPlainFrontierInReadView === true;
      const isSameFile = known && (archivedPlain || known.identity === identity(info) && Boolean(known.view) === Boolean(format));
      // A log that the previous page left early is read on.
      if (isSameFile && !isUnfinished(known) && !archivedPlain && info.mtimeMs === known.mtime && info.size === (known.view?.physicalSize ?? known.size)
        && (!known.view || known.size === known.view.decodedSize)) continue;
      const readFile = async (readPath: string): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult> | undefined> => {
        const size = format ? (await stat(readPath)).size : info.size;
        // The preceding page already read these bytes. A file change, a decoded
        // view, or restart still needs the durable witness before seeking onward.
        const resumedUnchanged = !format && paused?.file.key === key
          && info.size === paused.file.info.size && info.mtimeMs === paused.file.info.mtimeMs
          && info.ctimeMs === paused.file.info.ctimeMs;
        const goesOn = isSameFile && size >= known.offset && (resumedUnchanged || known.offset === 0
          || known.lastRecord !== undefined && await matchesRecordWitness(readPath, known.lastRecord, params.invocation.signal));
        const prior = goesOn ? known : undefined;
        // Otherwise this log was shortened, rewritten or replaced, and it alone is read again. What was read of it stays
        // counted; only what no read had reached can be gone.
        if (known && !prior && isUnfinished(known)) {
          cursor.incomplete = true;
          cursor.incompleteReason = HISTORY_UNREAD;
          if (budget !== undefined) {
            cursorEnvelopeBytes = jsonBytes({ ...cursor, files: {} });
            advancedEnvelopeBytes = measureAdvancedEnvelope();
          }
        }
        changed = true;
        const frontier: Frontier = { identity: identity(info), size, mtime: info.mtimeMs, offset: prior?.offset ?? 0, state: { ...prior?.state },
          ...(prior?.lastRecord ? { lastRecord: prior.lastRecord } : {}),
          ...(format ? { view: { physicalSize: info.size, decodedSize: size } } : {}) };
        let contentBytes = 0;
        let frontierFixedBytes = 0;
        let frontierBytes = 0;
        if (budget !== undefined) {
          contentBytes = stateContentBytes(frontier.state);
          const { state: _state, offset: _offset, lastRecord: _lastRecord, ...fixed } = frontier;
          // The empty state leaves two bytes. Offset and witness digits vary per record.
          frontierFixedBytes = jsonBytes({ ...fixed, state: {}, offset: 0 }) - 1;
          frontierBytes = frontierFixedBytes + String(frontier.offset).length
            + (contentBytes ? contentBytes - 1 : 0)
            + (frontier.lastRecord ? jsonBytes({ lastRecord: frontier.lastRecord }) - 1 : 0);
          if (!known) fileBytes += jsonBytes(key) + 1 + (fileBytes === 0 ? 0 : 1);
          fileBytes += frontierBytes - (known ? jsonBytes(known) : 0);
        }
        cursor.files[key] = frontier;
        if (frontier.offset === size) return;
        let pendingLastLine: Readonly<{ start: number; end: number; rawLine: Buffer }> | undefined;
        const pause = (lastLine: typeof pendingLastLine) => {
          materializeLastRecord(frontier, lastLine);
          // A budget pause is ready work, unlike a last line that is still being written.
          frontier.mtime = UNFINISHED;
          const page = result(true);
          if (page.ok && page.value.outcome === 'advanced') {
            pausedReads.set(source, {
              cursor: page.value.nextCursor,
              file: { key, info },
              ...(fromCensus ? { files: listed.slice(index) } : {}),
            });
          }
          return page;
        };
        for await (const item of completeRecords(readPath, frontier.offset, size, params.invocation.signal)) {
          const interruptedRead = getAgentExternalSessionsInvocationFailure(params.invocation); if (interruptedRead) return interruptedRead;
          const mutation = item.malformed || item.value === null ? undefined : trackStateEdits(frontier.state);
          const oldOffset = frontier.offset; const oldIncomplete = cursor.incomplete; const oldReason = cursor.incompleteReason;
          const oldWitness = frontier.lastRecord;
          const prevPendingLastLine = pendingLastLine;
          let projection: AgentAccountingJsonlProjection = { state: frontier.state, observations: [] };
          if (item.malformed) projection = { state: frontier.state, observations: [], incomplete: true };
          else if (mutation) {
            projection = await params.projectRecord(item.value, mutation.proxy, logical, item.offset, context);
          }
          const nextState = projection.state === mutation?.proxy ? frontier.state : projection.state;
          const addedBytes = projection.observations.length > 0
            ? jsonBytes(projection.observations) - 2 + (observations.length === 0 ? 0 : 1)
            : 0;
          if (budget === undefined && addedBytes > 0 && observations.length > 0
            && observationBytes + addedBytes + 2 > DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES) {
            mutation?.rollback();
            return pause(pendingLastLine);
          }
          frontier.offset = item.endOffset;
          if (item.rawLine) {
            pendingLastLine = { start: item.offset, end: item.endOffset, rawLine: item.rawLine };
            frontier.lastRecord = { start: item.offset, end: item.endOffset, hash: SHA256_B64URL_PLACEHOLDER };
          }
          cursor.incomplete ||= projection.incomplete === true;
          if (projection.incompleteReason) cursor.incompleteReason = projection.incompleteReason;
          observationBytes += addedBytes;
          observations.push(...projection.observations);
          if (budget === undefined) { frontier.state = nextState; continue; }

          const incompleteChanged = cursor.incomplete !== oldIncomplete || cursor.incompleteReason !== oldReason;
          if (incompleteChanged) {
            cursorEnvelopeBytes = jsonBytes({ ...cursor, files: {} });
            advancedEnvelopeBytes = measureAdvancedEnvelope();
          }
          const nextContentBytes = nextState === frontier.state
            ? mutation?.contentBytes(contentBytes) ?? contentBytes
            : stateContentBytes(nextState);
          const witness = frontier.lastRecord;
          const nextFrontierBytes = frontierFixedBytes + String(frontier.offset).length
            + (nextContentBytes ? nextContentBytes - 1 : 0)
            + (witness ? witnessPropertyBytes + String(witness.start).length + String(witness.end).length : 0);
          // Base64url is unpadded and its alphabet needs no JSON escaping.
          const cursorBytes = cursorEnvelopeBytes + fileBytes + nextFrontierBytes - frontierBytes;
          const pageBytes = advancedEnvelopeBytes + Math.ceil(cursorBytes * 4 / 3) + observationBytes;
          if (pageBytes <= budget) {
            frontier.state = nextState;
            contentBytes = nextContentBytes;
            fileBytes += nextFrontierBytes - frontierBytes;
            frontierBytes = nextFrontierBytes;
            continue;
          }

          observations.splice(observations.length - projection.observations.length);
          mutation?.rollback();
          frontier.offset = oldOffset; cursor.incomplete = oldIncomplete;
          frontier.lastRecord = oldWitness;
          cursor.incompleteReason = oldReason;
          const page = pause(prevPendingLastLine);
          return fits(page) && (observations.length > 0 || oldOffset > (prior?.offset ?? 0))
            ? page : createAgentExternalSessionsProducerOverflowFailure('Accounting record or source frontier exceeds the admitted result budget.');
        }
        materializeLastRecord(frontier, pendingLastLine);
      };
      const page = format ? await format.withReadView(path, params.invocation, readFile) : await readFile(path);
      if (page) return page;
    }
    const interrupted = getAgentExternalSessionsInvocationFailure(params.invocation); if (interrupted) return interrupted;
    if (!changed) return ok({ outcome: 'unchanged' });
    const page = result();
    return fits(page) ? page : createAgentExternalSessionsProducerOverflowFailure('Accounting source frontier exceeds the admitted result budget.');
  } catch (error) {
    const interrupted = getAgentExternalSessionsInvocationFailure(params.invocation); if (interrupted) return interrupted;
    return ok({ outcome: error instanceof Error && error.message === 'accounting_source_unavailable' ? 'source_unavailable' : 'read_failed' });
  }
}
