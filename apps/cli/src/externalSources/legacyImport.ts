import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

import { validatePreferences } from './configuration';
import {
  parseStoredCoreSnapshot,
  validateEvent,
  validateSources,
  type PetEvent,
  type SessionState,
  type SourceConfig,
} from './eventStore';
import { validateNotificationJournal } from './notifications';

export const LEGACY_S0_IMPORT_VERSION = 1 as const;

export type LegacyS0ImportFile = 'preferences' | 'sources' | 'sessions' | 'notifications' | 'inbox';
export type LegacyS0ImportErrorCode = 'invalid' | 'future-version' | 'unsafe' | 'io';

export interface LegacyS0StageRecord {
  present: boolean;
  digest: string | null;
  schemaVersion: number | 'legacy' | null;
  completedAt: number;
  imported: number;
  rejected: number;
  error?: LegacyS0ImportErrorCode;
}

export interface LegacyS0Diagnostic {
  file: LegacyS0ImportFile;
  code: LegacyS0ImportErrorCode;
}

export interface LegacyS0ImportStateV1 {
  version: typeof LEGACY_S0_IMPORT_VERSION;
  sourceRoot: string;
  updatedAt: number;
  stages: Partial<Record<LegacyS0ImportFile, LegacyS0StageRecord>>;
  data: {
    preferences: Record<string, unknown>;
    sources: SourceConfig[];
    sessions: SessionState[];
    events: PetEvent[];
    notificationKeys: string[];
  };
  diagnostics: LegacyS0Diagnostic[];
}

export interface LegacyS0ImportResult {
  ok: true;
  changed: boolean;
  stateFile: string;
  state: LegacyS0ImportStateV1;
  diagnostics: LegacyS0Diagnostic[];
}

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_SESSIONS_BYTES = 16 * 1024 * 1024;
const MAX_NOTIFICATION_JOURNAL_BYTES = 4 * 1024 * 1024;
const MAX_EVENT_BYTES = 65536;
const MAX_INBOX_FILES = 256;
const MAX_NOTIFICATION_KEYS = 10000;

class LegacyFileError extends Error {
  constructor(readonly code: LegacyS0ImportErrorCode) {
    super(`Legacy import file failed: ${code}`);
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function readBoundedRegularFile(
  root: string,
  relativePath: string,
  maxBytes: number,
): Promise<Buffer | undefined> {
  const file = path.join(root, ...relativePath.split('/'));
  let before;
  try {
    before = await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new LegacyFileError('io');
  }
  if (!before.isFile() || before.isSymbolicLink()) throw new LegacyFileError('unsafe');
  if (before.size > maxBytes) throw new LegacyFileError('invalid');

  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new LegacyFileError('unsafe');
    throw new LegacyFileError('io');
  }
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile()
      || opened.size > maxBytes
      || opened.dev !== before.dev
      || opened.ino !== before.ino
    ) {
      throw new LegacyFileError('unsafe');
    }
    const buffer = Buffer.alloc(opened.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw new LegacyFileError('invalid');
    return buffer.subarray(0, offset);
  } catch (error) {
    if (error instanceof LegacyFileError) throw error;
    throw new LegacyFileError('io');
  } finally {
    await handle.close();
  }
}

function isFutureConfigVersion(value: unknown): boolean {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.hasOwn(value, 'configVersion')
    && (value as { configVersion?: unknown }).configVersion !== 1,
  );
}

type ParsedFile<T> = Readonly<{
  present: boolean;
  digest: string | null;
  schemaVersion: number | 'legacy' | null;
  value?: T;
  error?: LegacyS0ImportErrorCode;
}>;

function parseJsonConfigFile<T>(
  file: 'preferences' | 'sources',
  bytes: Buffer,
  validate: (value: unknown) => T,
): ParsedFile<T> {
  const digest = sha256(bytes);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { present: true, digest, schemaVersion: null, error: 'invalid' };
  }
  if (isFutureConfigVersion(raw)) {
    return { present: true, digest, schemaVersion: null, error: 'future-version' };
  }
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : undefined;
  const legacy = !record || !Object.hasOwn(record, 'configVersion');
  try {
    const value = file === 'preferences'
      ? validate(raw)
      : validate(legacy ? raw : record!.sources);
    return { present: true, digest, schemaVersion: legacy ? 'legacy' : 1, value };
  } catch {
    return { present: true, digest, schemaVersion: legacy ? 'legacy' : 1, error: 'invalid' };
  }
}

async function readPreferences(root: string): Promise<ParsedFile<Record<string, unknown>>> {
  try {
    const bytes = await readBoundedRegularFile(root, 'desktop-preferences.json', MAX_CONFIG_BYTES);
    if (!bytes) return { present: false, digest: null, schemaVersion: null };
    return parseJsonConfigFile('preferences', bytes, validatePreferences);
  } catch (error) {
    if (error instanceof LegacyFileError) {
      return { present: true, digest: null, schemaVersion: null, error: error.code };
    }
    throw error;
  }
}

async function readSources(root: string): Promise<ParsedFile<SourceConfig[]>> {
  try {
    const bytes = await readBoundedRegularFile(root, 'sources.json', MAX_CONFIG_BYTES);
    if (!bytes) return { present: false, digest: null, schemaVersion: null };
    return parseJsonConfigFile('sources', bytes, validateSources);
  } catch (error) {
    if (error instanceof LegacyFileError) {
      return { present: true, digest: null, schemaVersion: null, error: error.code };
    }
    throw error;
  }
}

async function readSessions(root: string): Promise<ParsedFile<Readonly<{
  sessions: SessionState[];
  pending: PetEvent[];
}>>> {
  try {
    const bytes = await readBoundedRegularFile(root, 'sessions.json', MAX_SESSIONS_BYTES);
    if (!bytes) return { present: false, digest: null, schemaVersion: null };
    const digest = sha256(bytes);
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString('utf8'));
    } catch {
      return { present: true, digest, schemaVersion: null, error: 'invalid' };
    }
    const version = !Array.isArray(raw) && raw && typeof raw === 'object'
      ? (raw as { version?: unknown }).version
      : undefined;
    if (typeof version === 'number' && version > 1) {
      return { present: true, digest, schemaVersion: version, error: 'future-version' };
    }
    try {
      const snapshot = parseStoredCoreSnapshot(raw);
      return {
        present: true,
        digest,
        schemaVersion: Array.isArray(raw) ? 'legacy' : 1,
        value: { sessions: snapshot.sessions, pending: snapshot.pending },
      };
    } catch {
      return { present: true, digest, schemaVersion: Array.isArray(raw) ? 'legacy' : 1, error: 'invalid' };
    }
  } catch (error) {
    if (error instanceof LegacyFileError) {
      return { present: true, digest: null, schemaVersion: null, error: error.code };
    }
    throw error;
  }
}

async function readNotifications(root: string): Promise<ParsedFile<string[]>> {
  try {
    const bytes = await readBoundedRegularFile(
      root,
      'notifications.json',
      MAX_NOTIFICATION_JOURNAL_BYTES,
    );
    if (!bytes) return { present: false, digest: null, schemaVersion: null };
    const digest = sha256(bytes);
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString('utf8'));
    } catch {
      return { present: true, digest, schemaVersion: null, error: 'invalid' };
    }
    const version = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { version?: unknown }).version
      : undefined;
    if (typeof version === 'number' && version > 1) {
      return { present: true, digest, schemaVersion: version, error: 'future-version' };
    }
    try {
      return {
        present: true,
        digest,
        schemaVersion: 1,
        value: validateNotificationJournal(raw, MAX_NOTIFICATION_KEYS),
      };
    } catch {
      return { present: true, digest, schemaVersion: 1, error: 'invalid' };
    }
  } catch (error) {
    if (error instanceof LegacyFileError) {
      return { present: true, digest: null, schemaVersion: null, error: error.code };
    }
    throw error;
  }
}

async function readInbox(root: string): Promise<Readonly<{
  present: boolean;
  digest: string | null;
  events: PetEvent[];
  rejected: number;
  error?: LegacyS0ImportErrorCode;
}>> {
  const inbox = path.join(root, 'inbox');
  let directory;
  try {
    directory = await lstat(inbox);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { present: false, digest: null, events: [], rejected: 0 };
    }
    return { present: true, digest: null, events: [], rejected: 0, error: 'io' };
  }
  if (!directory.isDirectory() || directory.isSymbolicLink()) {
    return { present: true, digest: null, events: [], rejected: 0, error: 'unsafe' };
  }
  let names: string[];
  try {
    names = (await readdir(inbox)).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return { present: true, digest: null, events: [], rejected: 0, error: 'io' };
  }
  const selected = names.slice(0, MAX_INBOX_FILES);
  const events: PetEvent[] = [];
  const digestHash = createHash('sha256');
  let rejected = 0;
  for (const name of selected) {
    let bytes: Buffer | undefined;
    try {
      bytes = await readBoundedRegularFile(root, `inbox/${name}`, MAX_EVENT_BYTES);
    } catch {
      rejected++;
      digestHash.update(name).update('\0invalid\0');
      continue;
    }
    if (!bytes) continue;
    digestHash.update(name).update('\0').update(sha256(bytes)).update('\0');
    try {
      events.push(validateEvent(JSON.parse(bytes.toString('utf8'))));
    } catch {
      rejected++;
    }
  }
  return {
    present: true,
    digest: digestHash.digest('hex'),
    events,
    rejected,
  };
}

function emptyState(sourceRoot: string, now: number): LegacyS0ImportStateV1 {
  return {
    version: LEGACY_S0_IMPORT_VERSION,
    sourceRoot,
    updatedAt: now,
    stages: {},
    data: {
      preferences: {},
      sources: [],
      sessions: [],
      events: [],
      notificationKeys: [],
    },
    diagnostics: [],
  };
}

async function readExistingState(
  stateFile: string,
  sourceRoot: string,
): Promise<LegacyS0ImportStateV1 | undefined> {
  let bytes: Buffer | undefined;
  try {
    bytes = await readBoundedRegularFile(path.dirname(stateFile), path.basename(stateFile), MAX_SESSIONS_BYTES);
  } catch (error) {
    if (error instanceof LegacyFileError && error.code === 'unsafe') {
      throw new Error('Legacy import state path is unsafe');
    }
    throw new Error('Legacy import state could not be read');
  }
  if (!bytes) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Legacy import state is invalid');
  }
  if (
    !raw
    || typeof raw !== 'object'
    || Array.isArray(raw)
    || (raw as { version?: unknown }).version !== LEGACY_S0_IMPORT_VERSION
    || (raw as { sourceRoot?: unknown }).sourceRoot !== sourceRoot
  ) {
    throw new Error('Legacy import state is incompatible');
  }
  return raw as LegacyS0ImportStateV1;
}

function mergeSessions(
  previous: readonly SessionState[],
  incoming: readonly SessionState[],
): SessionState[] {
  const byId = new Map(previous.map((session) => [session.id, session]));
  for (const session of incoming) {
    const existing = byId.get(session.id);
    if (
      !existing
      || session.updatedAt > existing.updatedAt
      || (session.updatedAt === existing.updatedAt && session.sequence >= existing.sequence)
    ) {
      byId.set(session.id, session);
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, 1000);
}

function mergeEvents(previous: readonly PetEvent[], incoming: readonly PetEvent[]): PetEvent[] {
  const byId = new Map(previous.map((event) => [event.eventId, event]));
  for (const event of incoming) {
    if (!byId.has(event.eventId)) byId.set(event.eventId, event);
  }
  return [...byId.values()]
    .sort((a, b) => Number(a.occurredAt) - Number(b.occurredAt) || a.eventId.localeCompare(b.eventId))
    .slice(-1000);
}

function mergeNotificationKeys(previous: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(previous);
  const merged = [...previous];
  for (const key of incoming) {
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(key);
  }
  return merged.slice(-MAX_NOTIFICATION_KEYS);
}

function stageFor(
  previous: LegacyS0StageRecord | undefined,
  input: Readonly<{
    present: boolean;
    digest: string | null;
    schemaVersion: number | 'legacy' | null;
    imported: number;
    rejected: number;
    error?: LegacyS0ImportErrorCode;
  }>,
  now: number,
): LegacyS0StageRecord {
  const unchanged = previous
    && previous.present === input.present
    && previous.digest === input.digest
    && previous.schemaVersion === input.schemaVersion
    && previous.error === input.error
    && previous.imported === input.imported
    && previous.rejected === input.rejected;
  return {
    present: input.present,
    digest: input.digest,
    schemaVersion: input.schemaVersion,
    completedAt: unchanged ? previous.completedAt : now,
    imported: input.imported,
    rejected: input.rejected,
    ...(input.error ? { error: input.error } : {}),
  };
}

function diagnosticFor(file: LegacyS0ImportFile, error: LegacyS0ImportErrorCode | undefined): LegacyS0Diagnostic[] {
  return error ? [{ file, code: error }] : [];
}

async function writeStateAtomic(stateFile: string, state: LegacyS0ImportStateV1): Promise<void> {
  const directory = path.dirname(stateFile);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const existing = await lstat(stateFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error('Legacy import state path is unsafe');
  }
  const temporary = path.join(directory, `.legacy-s0-import-${randomUUID()}.tmp`);
  try {
    const bytes = Buffer.from(JSON.stringify(state));
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, stateFile);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * Read a SourcePet (s0) data root without modifying any source file and write an
 * idempotent, versioned import snapshot to a separate destination file. Assets,
 * original configuration, session state and read markers stay in place.
 */
export async function importLegacyS0Data(input: Readonly<{
  sourceRoot: string;
  stateFile: string;
  now?: () => number;
}>): Promise<LegacyS0ImportResult> {
  if (!path.isAbsolute(input.sourceRoot) || !path.isAbsolute(input.stateFile)) {
    throw new Error('Legacy source and state paths must be absolute');
  }
  const sourceRoot = await realpath(input.sourceRoot).catch(() => null);
  if (!sourceRoot) throw new Error('Legacy source root was not found');
  const rootStats = await lstat(sourceRoot);
  if (!rootStats.isDirectory()) throw new Error('Legacy source root must be a directory');

  const stateFile = path.resolve(input.stateFile);
  const suppliedSourceRoot = path.resolve(input.sourceRoot);
  const insideSource = (root: string): boolean => {
    const relative = path.relative(root, stateFile);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  if (insideSource(sourceRoot) || insideSource(suppliedSourceRoot)) {
    throw new Error('Legacy state file must be outside the read-only source root');
  }

  const now = (input.now ?? Date.now)();
  const previous = await readExistingState(stateFile, sourceRoot);

  const preferences = await readPreferences(sourceRoot);
  const sources = await readSources(sourceRoot);
  const sessions = await readSessions(sourceRoot);
  const notifications = await readNotifications(sourceRoot);
  const inbox = await readInbox(sourceRoot);

  const base = previous ?? emptyState(sourceRoot, now);
  const next: LegacyS0ImportStateV1 = {
    version: LEGACY_S0_IMPORT_VERSION,
    sourceRoot,
    updatedAt: base.updatedAt,
    stages: { ...base.stages },
    data: {
      preferences: { ...base.data.preferences },
      sources: [...base.data.sources],
      sessions: [...base.data.sessions],
      events: [...base.data.events],
      notificationKeys: [...base.data.notificationKeys],
    },
    diagnostics: [],
  };

  const diagnostics: LegacyS0Diagnostic[] = [];
  diagnostics.push(...diagnosticFor('preferences', preferences.error));
  diagnostics.push(...diagnosticFor('sources', sources.error));
  diagnostics.push(...diagnosticFor('sessions', sessions.error));
  diagnostics.push(...diagnosticFor('notifications', notifications.error));
  diagnostics.push(...diagnosticFor('inbox', inbox.error));

  if (!preferences.error && preferences.value !== undefined) {
    next.data.preferences = preferences.value;
  }
  if (!sources.error && sources.value !== undefined) {
    next.data.sources = sources.value;
  }
  if (!sessions.error && sessions.value !== undefined) {
    next.data.sessions = mergeSessions(next.data.sessions, sessions.value.sessions);
  }
  if (!notifications.error && notifications.value !== undefined) {
    next.data.notificationKeys = mergeNotificationKeys(
      next.data.notificationKeys,
      notifications.value,
    );
  }
  if (!inbox.error) {
    next.data.events = mergeEvents(next.data.events, [
      ...(sessions.value?.pending ?? []),
      ...inbox.events,
    ]);
  } else if (sessions.value?.pending) {
    next.data.events = mergeEvents(next.data.events, sessions.value.pending);
  }

  next.stages.preferences = stageFor(base.stages.preferences, {
    present: preferences.present,
    digest: preferences.digest,
    schemaVersion: preferences.schemaVersion,
    imported: preferences.value ? 1 : 0,
    rejected: preferences.error ? 1 : 0,
    error: preferences.error,
  }, now);
  next.stages.sources = stageFor(base.stages.sources, {
    present: sources.present,
    digest: sources.digest,
    schemaVersion: sources.schemaVersion,
    imported: sources.value?.length ?? 0,
    rejected: sources.error ? 1 : 0,
    error: sources.error,
  }, now);
  next.stages.sessions = stageFor(base.stages.sessions, {
    present: sessions.present,
    digest: sessions.digest,
    schemaVersion: sessions.schemaVersion,
    imported: sessions.value?.sessions.length ?? 0,
    rejected: sessions.error ? 1 : 0,
    error: sessions.error,
  }, now);
  next.stages.notifications = stageFor(base.stages.notifications, {
    present: notifications.present,
    digest: notifications.digest,
    schemaVersion: notifications.schemaVersion,
    imported: notifications.value?.length ?? 0,
    rejected: notifications.error ? 1 : 0,
    error: notifications.error,
  }, now);
  next.stages.inbox = stageFor(base.stages.inbox, {
    present: inbox.present,
    digest: inbox.digest,
    schemaVersion: 1,
    imported: inbox.events.length,
    rejected: inbox.rejected,
    error: inbox.error,
  }, now);
  next.diagnostics = diagnostics;

  const changed = !previous || JSON.stringify(previous) !== JSON.stringify(next);
  if (changed) {
    next.updatedAt = now;
    await writeStateAtomic(stateFile, next);
  }
  return {
    ok: true,
    changed,
    stateFile,
    state: changed ? next : previous!,
    diagnostics,
  };
}
