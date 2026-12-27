import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { openSqliteDatabaseSync, resolveHomeDirFromEnvironment, type SqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

export const KILO_IO_CONCURRENCY = 16;

export class KiloStoreError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`Kilo native store: ${code}`); }
}
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/u.test(value);
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(value: string): Record<string, unknown> | null {
  try { const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); return record(parsed) ? parsed : null; }
  catch { return null; }
}

type KiloStoreLocation = Readonly<{ root: string; source: AgentExternalSessionSource; databasePath?: string }>;
export type KiloStore = KiloStoreLocation & Readonly<{ database?: SqliteDatabaseSync }>;

export async function regularFileExists(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new KiloStoreError('source_invalid');
    return true;
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return false;
    throw error;
  }
}

function kiloDatabaseConfig(env: NodeJS.ProcessEnv) {
  const data = join(env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME : join(resolveHomeDirFromEnvironment(env), '.local', 'share'), 'kilo');
  const override = env.KILO_DB && env.KILO_DB !== ':memory:'
    ? (isAbsolute(env.KILO_DB) ? env.KILO_DB : join(data, env.KILO_DB)) : null;
  return { data, override };
}

export function resolveKiloNativeImportDatabasePath(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv): string | null {
  if (source.kind !== 'kiloStorage' || source.databasePath != null || env.KILO_DB === ':memory:') return null;
  const { data, override } = kiloDatabaseConfig(env);
  if (source.storageRoot == null) return override ?? join(data, 'kilo.db');
  if (typeof source.storageRoot !== 'string' || !isAbsolute(source.storageRoot)) return null;
  return override && dirname(override) === source.storageRoot ? override : join(source.storageRoot, 'kilo.db');
}

export function describeOpenedKiloTranscriptSource(env: NodeJS.ProcessEnv): AgentExternalSessionSource | null {
  // Without an override, Kilo may select its database by installation channel.
  const { override: databasePath } = kiloDatabaseConfig(env);
  if (!databasePath) return null;
  return { kind: 'kiloStorage', storageRoot: dirname(databasePath), databasePath };
}

export async function resolveKiloStore(
  source: AgentExternalSessionSource, env: NodeJS.ProcessEnv, recordedNativeSource?: true, localHistory?: true,
): Promise<KiloStoreLocation> {
  if (source.kind !== 'kiloStorage') throw new KiloStoreError('source_invalid');
  if (recordedNativeSource) {
    const { databasePath, storageRoot } = source;
    if (typeof databasePath !== 'string' || !isAbsolute(databasePath) || storageRoot !== dirname(databasePath)) {
      throw new KiloStoreError('source_invalid');
    }
    if (!await regularFileExists(databasePath)) throw new KiloStoreError('candidate_not_found');
    const root = await realpath(storageRoot);
    return { root, databasePath: join(root, basename(databasePath)), source };
  }
  if (source.databasePath != null) throw new KiloStoreError('source_invalid');
  const { data, override } = kiloDatabaseConfig(env);
  const configured = source.storageRoot ?? (override ? dirname(override) : data);
  if (typeof configured !== 'string' || !isAbsolute(configured)) throw new KiloStoreError('source_invalid');
  const physical = await realpath(configured).catch((error: unknown) => {
    if (localHistory && record(error) && error.code === 'ENOENT') return null;
    throw new KiloStoreError('unavailable');
  });
  if (!physical) return { root: configured, source: { kind: 'kiloStorage', storageRoot: configured } };
  if (!(await stat(physical)).isDirectory()) throw new KiloStoreError('unsupported');
  // The stable CLI defaults to kilo.db. A previously resolved legacy storage
  // root still identifies the JSON store and keeps its released cursor binding.
  const overrideParent = override ? await realpath(dirname(override)).catch(() => null) : null;
  const databasePath = join(physical, override && overrideParent === physical ? basename(override) : 'kilo.db');
  if ((source.storageRoot != null || env.KILO_DB !== ':memory:') && await regularFileExists(databasePath)) {
    return { root: physical, databasePath, source: { kind: 'kiloStorage', storageRoot: physical } };
  }
  if (localHistory) return { root: physical, source: { kind: 'kiloStorage', storageRoot: physical } };
  const root = source.storageRoot == null
    ? await realpath(join(data, 'storage')).catch(() => { throw new KiloStoreError('unavailable'); })
    : physical;
  if (!(await stat(root)).isDirectory()) throw new KiloStoreError('unsupported');
  return { root, source: { kind: 'kiloStorage', storageRoot: root } };
}

export async function withKiloStore<T>(
  location: KiloStoreLocation,
  signal: AbortSignal,
  read: (store: KiloStore) => Promise<T>,
): Promise<T> {
  const path = location.databasePath;
  if (!path) return read(location);
  await Promise.all([regularFileExists(`${path}-wal`), regularFileExists(`${path}-shm`)]);
  signal.throwIfAborted();
  const database = openSqliteDatabaseSync(path, { readOnly: true });
  try {
    database.exec('PRAGMA trusted_schema = OFF; BEGIN');
    return await read({ ...location, database });
  } finally {
    database.close();
  }
}

// Every child read is physically confined, including ancestors of part files.
// No vendor module is imported: its Storage initialization migrates the store.
export async function confinedPath(store: KiloStore, path: string): Promise<string> {
  const physical = await realpath(path);
  const suffix = relative(store.root, physical);
  if (suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) throw new KiloStoreError('source_invalid');
  return physical;
}

function assertSingleSegment(name: string): void {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new KiloStoreError('source_invalid');
  }
}

/** Confine a direct child directory inside an already-confined parent directory using lstat (no realpath). */
export async function confinedChildDir(confinedParentDir: string, name: string): Promise<string> {
  assertSingleSegment(name);
  const target = join(confinedParentDir, name);
  const info = await lstat(target);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new KiloStoreError('source_invalid');
  return target;
}

/** Stat a direct leaf file inside an already-confined directory using lstat (no realpath). */
export async function statConfinedLeaf(
  confinedParentDir: string,
  fileName: string,
): Promise<Readonly<{ path: string; info: BigIntStats }>> {
  assertSingleSegment(fileName);
  const target = join(confinedParentDir, fileName);
  const info = await lstat(target, { bigint: true });
  if (info.isSymbolicLink() || !info.isFile()) throw new KiloStoreError('source_invalid');
  return { path: target, info };
}

/** Read and JSON-parse a direct leaf file inside an already-confined directory (lstat, no realpath). */
export async function readConfinedLeafDocument(
  confinedParentDir: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const { path } = await statConfinedLeaf(confinedParentDir, fileName);
  const bytes = await readFile(path, { encoding: 'utf8', signal });
  try { return JSON.parse(bytes) as unknown; } catch { return null; }
}

export async function readDocument(store: KiloStore, path: string, signal?: AbortSignal): Promise<unknown> {
  const physical = await confinedPath(store, path);
  const bytes = await readFile(physical, { encoding: 'utf8', signal });
  try { return JSON.parse(bytes) as unknown; } catch { return null; }
}
export async function children(store: KiloStore, path: string): Promise<string[]> {
  return (await readdir(await confinedPath(store, path))).sort();
}
export async function childrenInConfinedDir(confinedDir: string): Promise<string[]> {
  return (await readdir(confinedDir)).sort();
}

export type KiloSession = Readonly<{
  id: string; path: string; title?: string; cwd?: string; parentID?: string;
  createdAtMs: number; updatedAtMs: number; archived: boolean;
  version: string; revert?: Readonly<{ messageID: string; partID?: string }>;
}>;
const sessionFields = new Set(['id', 'slug', 'projectID', 'directory', 'parentID', 'summary', 'share', 'title', 'version', 'time', 'permission', 'revert']);

function parseSessionValue(value: unknown, path: string): KiloSession {
  if (!record(value) || !isId(value.id) || typeof value.version !== 'string' || !record(value.time)
    || Object.keys(value).some(key => !sessionFields.has(key))
    || typeof value.time.created !== 'number' || !Number.isFinite(value.time.created)
    || typeof value.time.updated !== 'number' || !Number.isFinite(value.time.updated)) throw new KiloStoreError('unsupported');
  if (basename(path) !== `${value.id}.json`) throw new KiloStoreError('source_invalid');
  if (value.revert !== undefined && (!record(value.revert) || !isId(value.revert.messageID)
    || (value.revert.partID !== undefined && !isId(value.revert.partID)))) throw new KiloStoreError('unsupported');
  const revert = record(value.revert) && isId(value.revert.messageID)
    ? { messageID: value.revert.messageID, ...(isId(value.revert.partID) ? { partID: value.revert.partID } : {}) } : undefined;
  return { id: value.id, path, version: value.version, createdAtMs: value.time.created, updatedAtMs: value.time.updated,
    archived: typeof value.time.archived === 'number', ...(typeof value.title === 'string' ? { title: value.title } : {}),
    ...(typeof value.directory === 'string' ? { cwd: value.directory } : {}),
    ...(isId(value.parentID) ? { parentID: value.parentID } : {}), ...(revert ? { revert } : {}) };
}

const SQLITE_SESSION_COLUMNS = 'id, project_id, title, directory, parent_id, version, time_created, time_updated, time_archived, revert';

function sqliteSessionPath(root: string, row: unknown): string {
  if (!record(row) || !isId(row.id) || !isId(row.project_id)) throw new KiloStoreError('unsupported');
  return join(root, 'session', row.project_id, `${row.id}.json`);
}

export function parseKiloSqliteJson(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

function parseSqliteSession(root: string, row: unknown): KiloSession {
  if (!record(row)) throw new KiloStoreError('unsupported');
  return parseSessionValue({
    id: row.id, version: row.version, title: row.title, directory: row.directory, parentID: row.parent_id,
    time: { created: row.time_created, updated: row.time_updated, archived: row.time_archived },
    revert: row.revert == null ? undefined : parseKiloSqliteJson(row.revert),
  }, sqliteSessionPath(root, row));
}

export function listKiloDatabaseSessions(store: KiloStore): KiloSession[] {
  return store.database?.prepare(`SELECT ${SQLITE_SESSION_COLUMNS} FROM session`).all()
    .map(row => parseSqliteSession(store.root, row)) ?? [];
}

function findSqliteSession(database: SqliteDatabaseSync, root: string, id: string): KiloSession {
  const row = database.prepare(`SELECT ${SQLITE_SESSION_COLUMNS} FROM session WHERE id = ?`).get(id);
  if (row === undefined) throw new KiloStoreError('candidate_not_found');
  return parseSqliteSession(root, row);
}

export function supportsKiloTranscript(store: KiloStore, session: KiloSession): boolean {
  // SQLite normalizes migrated and new records to the current table layout;
  // session.version is the writer version, including for migrated records.
  return store.database !== undefined || session.version === '1.0.25';
}

export async function readSession(store: KiloStore, path: string, signal?: AbortSignal): Promise<KiloSession> {
  if (store.database) {
    signal?.throwIfAborted();
    const session = findSqliteSession(store.database, store.root, basename(path, '.json'));
    if (session.path !== path) throw new KiloStoreError('source_invalid');
    return session;
  }
  const dir = await confinedPath(store, dirname(path));
  const value = await readConfinedLeafDocument(dir, basename(path), signal);
  return parseSessionValue(value, path);
}

export async function readSessionInConfinedDir(confinedProjectDir: string, fileName: string, signal?: AbortSignal): Promise<KiloSession> {
  const value = await readConfinedLeafDocument(confinedProjectDir, fileName, signal);
  return parseSessionValue(value, join(confinedProjectDir, fileName));
}

export async function sessionPaths(store: KiloStore, signal: AbortSignal): Promise<string[]> {
  if (store.database) {
    signal.throwIfAborted();
    return store.database.prepare('SELECT id, project_id FROM session ORDER BY project_id, id')
      .all().map(row => sqliteSessionPath(store.root, row));
  }
  const rootPath = join(store.root, 'session');
  let sessionRoot: string;
  let projects: string[];
  try {
    sessionRoot = await confinedPath(store, rootPath);
    projects = (await readdir(sessionRoot)).sort();
  } catch (error) { if (record(error) && error.code === 'ENOENT') throw new KiloStoreError('unsupported'); throw error; }
  const validProjects = projects.filter(project => isId(project));
  const perProject = await mapWithConcurrency(validProjects, KILO_IO_CONCURRENCY, async (project) => {
    const projectDir = await confinedChildDir(sessionRoot, project);
    const files = await readdir(projectDir);
    const matched: string[] = [];
    for (const file of files) {
      if (file.endsWith('.json') && isId(file.slice(0, -5))) matched.push(join(rootPath, project, file));
    }
    return matched;
  }, { signal: signal });
  return perProject.flat().sort();
}

export async function findSession(store: KiloStore, id: string, signal: AbortSignal): Promise<KiloSession> {
  if (!isId(id)) throw new KiloStoreError('invalid_request');
  if (store.database) {
    signal.throwIfAborted();
    return findSqliteSession(store.database, store.root, id);
  }
  const rootPath = join(store.root, 'session');
  let sessionRoot: string;
  let projectEntries: Array<{ name: string; isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean; isFIFO(): boolean; isSocket(): boolean; isCharacterDevice(): boolean; isBlockDevice(): boolean }>;
  try {
    sessionRoot = await confinedPath(store, rootPath);
    projectEntries = await readdir(sessionRoot, { withFileTypes: true });
  } catch (error) { if (record(error) && error.code === 'ENOENT') throw new KiloStoreError('unsupported'); throw error; }
  const validProjects: Array<{ name: string; confirmedDir: boolean }> = [];
  for (const entry of projectEntries) {
    if (!isId(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new KiloStoreError('source_invalid');
    if (entry.isDirectory()) {
      validProjects.push({ name: entry.name, confirmedDir: true });
    } else if (!entry.isFile() && !entry.isFIFO() && !entry.isSocket() && !entry.isCharacterDevice() && !entry.isBlockDevice()) {
      validProjects.push({ name: entry.name, confirmedDir: false });
    }
  }
  validProjects.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const fileName = `${id}.json`;
  const probes = await mapWithConcurrency(validProjects, KILO_IO_CONCURRENCY, async (project) => {
    const projectDir = project.confirmedDir
      ? join(sessionRoot, project.name)
      : await confinedChildDir(sessionRoot, project.name);
    const candidate = join(projectDir, fileName);
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink() || !info.isFile()) throw new KiloStoreError('source_invalid');
      return { projectDir, fileName, fullPath: join(rootPath, project.name, fileName) };
    } catch (error) {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  }, { signal: signal });
  const hit = probes.find(item => item !== null);
  if (!hit) throw new KiloStoreError('candidate_not_found');
  const session = await readSessionInConfinedDir(hit.projectDir, hit.fileName, signal);
  if (session.id !== id) throw new KiloStoreError('source_invalid');
  return { ...session, path: hit.fullPath };
}

export async function observationFiles(store: KiloStore, signal: AbortSignal): Promise<string[]> {
  if (store.databasePath) return [store.databasePath, `${store.databasePath}-wal`];
  const families = ['session', 'message', 'part'] as const;
  const familyOutcomes = await Promise.allSettled(families.map(async (family) => {
    const familyFiles: string[] = [];
    async function walkDir(confinedDir: string, logicalDir: string): Promise<void> {
      signal.throwIfAborted();
      const entries = await readdir(confinedDir, { withFileTypes: true });
      const subdirs: Array<{ confined: string; logical: string }> = [];
      for (const entry of entries) {
        signal.throwIfAborted();
        const childLogical = join(logicalDir, entry.name);
        if (entry.isSymbolicLink()) throw new KiloStoreError('source_invalid');
        if (entry.isDirectory()) {
          subdirs.push({ confined: join(confinedDir, entry.name), logical: childLogical });
        } else if (entry.isFile() && entry.name.endsWith('.json')) {
          familyFiles.push(childLogical);
        }
      }
      if (subdirs.length > 0) {
        await mapWithConcurrency(subdirs, KILO_IO_CONCURRENCY, sub => walkDir(sub.confined, sub.logical), { signal: signal });
      }
    }
    const logical = join(store.root, family);
    try {
      const physical = await confinedPath(store, logical);
      await walkDir(physical, logical);
    } catch (error) { if (!record(error) || error.code !== 'ENOENT') throw error; }
    return familyFiles;
  }));
  const files: string[] = [];
  for (const outcome of familyOutcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
    for (const file of outcome.value) files.push(file);
  }
  return files.sort();
}
