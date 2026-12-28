import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { appendFile, copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

import type { AgentConnectedAccountSharedStateFileMergeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { logger } from '@/utils/logger';
import { isPrivateConnectedServiceHomeDatabase } from './connectedServiceHomeEntrySync';

const IMPORT_SESSION_FILE_CONCURRENCY = 8;

export type ConnectedServiceSessionFileImportDetail = Readonly<{
  sourcePath: string;
  destinationPath: string;
  relativePath: string;
  action: 'imported' | 'skipped_identical' | 'conflicted';
}>;

export type ConnectedServiceSessionFileImportRoot = Readonly<{
  sourceRoot: string;
  destinationRoot: string;
  /** Home-relative files or subtrees to discover; links are never followed. */
  includePaths?: Iterable<string>;
  sqliteSnapshotPaths?: ReadonlySet<string>;
  includeFile?: (relativePath: string) => boolean;
  mergeSharedStateFile?: AgentConnectedAccountSharedStateFileMergeV1;
}>;

export type ConnectedServiceSessionFileImportResult = Readonly<{
  imported: number;
  skippedIdentical: number;
  conflicted: number;
  /** Files of a database whose destination already has another one: two databases can't become one. */
  keptPrivate: readonly string[];
  details: readonly ConnectedServiceSessionFileImportDetail[];
}>;

/** Prepare verified SQLite state before a borrowed store can be detached. */
export async function withPreparedConnectedServiceSessionImports<T>(
  roots: readonly ConnectedServiceSessionFileImportRoot[] | null,
  work: (preparedRoots: readonly ConnectedServiceSessionFileImportRoot[] | null) => Promise<T>,
): Promise<T> {
  if (!roots?.some(root => root.sqliteSnapshotPaths?.size)) return await work(roots);
  const staging = await mkdtemp(join(tmpdir(), 'happier-session-import-'));
  try {
    const prepared: ConnectedServiceSessionFileImportRoot[] = [];
    for (const root of roots) {
      const snapshots = root.sqliteSnapshotPaths;
      if (!snapshots?.size) { prepared.push(root); continue; }
      const stageRoot = join(staging, String(prepared.length));
      const selected = [...(root.includePaths ?? [])];
      // Capture the scoped metadata first, as the native reader does before opening the database.
      await importConnectedServiceSessionFiles({ roots: [{
        sourceRoot: root.sourceRoot, destinationRoot: stageRoot,
        includePaths: selected.filter(path => !snapshots.has(path)),
      }] });
      const databases = await listImportableFiles(root.sourceRoot, snapshots);
      if (databases.length !== snapshots.size) throw new Error('verified_session_database_unavailable');
      for (const source of databases) {
        const path = normalizeRelativePath(relative(root.sourceRoot, source));
        if (!snapshots.has(path)) throw new Error('verified_session_database_unavailable');
        for (const suffix of ['-wal', '-shm', '-journal']) {
          const sidecar = await lstat(source + suffix).catch((error: unknown) => {
            if (isEnoentError(error)) return null;
            throw error;
          });
          if (sidecar && !sidecar.isFile()) throw new Error('verified_session_database_unavailable');
        }
        const destination = join(stageRoot, path);
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
        const database = openSqliteDatabaseSync(source, { readOnly: true });
        try { database.prepare('VACUUM INTO ?').run(destination); }
        finally { database.close(); }
      }
      prepared.push({ ...root, sourceRoot: stageRoot, sqliteSnapshotPaths: undefined });
    }
    return await work(prepared);
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {
      logger.warn('[CONNECTED ACCOUNTS] Could not remove temporary Session import');
    });
  }
}

export async function importConnectedServiceSessionFiles(params: Readonly<{
  roots: readonly ConnectedServiceSessionFileImportRoot[];
}>): Promise<ConnectedServiceSessionFileImportResult> {
  const details: ConnectedServiceSessionFileImportDetail[] = [];
  const keptPrivate: string[] = [];
  for (const root of params.roots) {
    const sourceRoot = resolve(root.sourceRoot);
    const destinationRoot = resolve(root.destinationRoot);
    // Compare PHYSICAL roots: a destination symlinked into the source store (e.g. a shared-mode
    // staged home whose `projects` links to the shared store) is the same root even though the
    // lexical paths differ. Importing a store onto itself would hash every file twice for nothing
    // and, if a live session appends between the two reads, mint a conflict copy of a file onto
    // itself inside the shared store. The physical paths are used only for this guard; emitted
    // details keep the caller-provided (lexically resolved) paths.
    const [physicalSourceRoot, physicalDestinationRoot] = await Promise.all([
      resolvePhysicalRoot(sourceRoot),
      resolvePhysicalRoot(destinationRoot),
    ]);
    if (physicalSourceRoot === physicalDestinationRoot) continue;
    const eligible: Array<Readonly<{ sourcePath: string; destinationPath: string; relativePath: string }>> = [];
    for (const sourcePath of await listImportableFiles(sourceRoot, root.includePaths)) {
      const relativePath = normalizeRelativePath(relative(sourceRoot, sourcePath));
      if (!isSafeRelativePath(relativePath)) continue;
      if (root.includeFile && !root.includeFile(relativePath)) continue;
      eligible.push({
        sourcePath,
        destinationPath: join(destinationRoot, ...relativePath.split('/')),
        relativePath,
      });
    }
    const importedDetails = await mapWithConcurrency(eligible, IMPORT_SESSION_FILE_CONCURRENCY, async (entry) => {
      if (await belongsToAnotherDatabase(entry.sourcePath, entry.destinationPath)) {
        keptPrivate.push(entry.sourcePath);
        return null;
      }
      return await importSessionFile({
        sourcePath: entry.sourcePath,
        destinationPath: entry.destinationPath,
        relativePath: entry.relativePath,
        mergeSharedStateFile: root.mergeSharedStateFile,
      });
    });
    for (const detail of importedDetails) {
      if (detail) {
        details.push(detail);
      }
    }
  }
  return {
    imported: details.filter((detail) => detail.action === 'imported').length,
    skippedIdentical: details.filter((detail) => detail.action === 'skipped_identical').length,
    conflicted: details.filter((detail) => detail.action === 'conflicted').length,
    keptPrivate,
    details,
  };
}

/** Covers a database's write-ahead log too: beside another database it would damage that one. */
async function belongsToAnotherDatabase(sourcePath: string, destinationPath: string): Promise<boolean> {
  const sidecar = /-(?:wal|shm|journal)$/;
  const source = sourcePath.replace(sidecar, '');
  try {
    if (!await isPrivateConnectedServiceHomeDatabase(source)) return false;
    await lstat(destinationPath.replace(sidecar, ''));
    return !await filesHaveSameHash(destinationPath.replace(sidecar, ''), await hashFile(source));
  } catch (error) {
    if (isEnoentError(error)) return false;
    throw error;
  }
}

async function listImportableFiles(root: string, includePaths?: Iterable<string>): Promise<readonly string[]> {
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    if (isEnoentError(error)) return [];
    throw error;
  }
  if (!rootStat.isDirectory()) return [];
  const files: string[] = [];
  const queue: string[] = [];
  const selected = includePaths === undefined ? null
    : new Set([...includePaths].map(normalizeRelativePath).filter(isSafeRelativePath));
  // A selected subtree already includes its selected descendants. Discover it once,
  // and never enumerate unrelated home trees just to reject their files afterwards.
  const roots = selected ? [...selected].filter(path => {
    for (let slash = path.lastIndexOf('/'); slash >= 0; slash = path.lastIndexOf('/', slash - 1)) {
      if (selected.has(path.slice(0, slash))) return false;
    }
    return true;
  }) : null;
  if (!roots) queue.push(root);
  for (const selectedPath of roots ?? []) {
    const segments = selectedPath.split('/');
    let path = root;
    // Selecting a deep file must retain enumeration's refusal to follow a
    // symlinked root or ancestor into another store.
    for (let index = 0; index < segments.length; index++) {
      path = join(path, segments[index]!);
      let entryStat;
      try {
        entryStat = await lstat(path);
      } catch (error) {
        if (isEnoentError(error)) break;
        throw error;
      }
      if (index < segments.length - 1) {
        if (!entryStat.isDirectory()) break;
      } else if (entryStat.isDirectory()) {
        queue.push(path);
      } else if (entryStat.isFile()) {
        files.push(path);
      }
    }
  }
  for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
    const dir = queue[queueIndex];
    if (!dir) break;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  }
  files.sort((a, b) => a.localeCompare(b));
  return files;
}

/**
 * Resolves a root to its physical path. When the path does not exist yet (a destination root is
 * commonly created lazily), the deepest existing ancestor is realpath'd and the missing remainder
 * re-joined, so symlinked ancestors still resolve. Falls back to the lexical resolve on any
 * non-ENOENT failure.
 */
async function resolvePhysicalRoot(path: string): Promise<string> {
  const lexical = resolve(path);
  let current = lexical;
  const pendingSegments: string[] = [];
  while (true) {
    try {
      const physical = await realpath(current);
      if (pendingSegments.length === 0) return physical;
      pendingSegments.reverse();
      return join(physical, ...pendingSegments);
    } catch (error) {
      if (!isEnoentError(error)) return lexical;
      const parent = dirname(current);
      if (parent === current) return lexical;
      pendingSegments.push(basename(current));
      current = parent;
    }
  }
}

function normalizeRelativePath(path: string): string {
  return path.split(sep).join('/');
}

function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.startsWith('\\')) return false;
  return path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..');
}

function isEnoentError(error: unknown): error is NodeJS.ErrnoException {
  if (!error || typeof error !== 'object') return false;
  return (error as { code?: unknown }).code === 'ENOENT';
}

function isEexistError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}

async function importSessionFile(params: Readonly<{
  sourcePath: string;
  destinationPath: string;
  relativePath: string;
  mergeSharedStateFile?: AgentConnectedAccountSharedStateFileMergeV1;
}>): Promise<ConnectedServiceSessionFileImportDetail | null> {
  let incomingContents: Buffer;
  try {
    incomingContents = await readFile(params.sourcePath);
  } catch (error) {
    if (isEnoentError(error)) {
      return null;
    }
    throw error;
  }
  const sourceHash = createHash('sha256').update(incomingContents).digest('hex');
  let currentContents: Buffer | null = null;
  if (params.mergeSharedStateFile) {
    try {
      currentContents = await readFile(params.destinationPath);
    } catch (error) {
      if (!isEnoentError(error)) throw error;
    }
    // Provider policy is a pure text codec. Only this importer has filesystem authority, and
    // unrecognized paths still use the incumbent binary-safe, conflict-preserving import below.
    const merge = params.mergeSharedStateFile({
      entryPath: params.relativePath,
      currentContents: currentContents?.toString('utf8') ?? null,
      incomingContents: incomingContents.toString('utf8'),
    });
    if (merge) {
      if (merge.appendText.length > 0) {
        await mkdir(dirname(params.destinationPath), { recursive: true });
        await appendFile(params.destinationPath, merge.appendText, { encoding: 'utf8', mode: 0o600 });
      }
      return {
        sourcePath: params.sourcePath,
        destinationPath: params.destinationPath,
        relativePath: params.relativePath,
        action: merge.appendText.length > 0 ? 'imported' : 'skipped_identical',
      };
    }
  }
  while (true) {
    const destination = await resolveWritableDestinationPath(params.destinationPath, sourceHash);
    if (!destination.alreadyImported) {
      try {
        // Another process may take the chosen name while the copy is prepared: look again.
        if (!await publishFileIfAbsent(params.sourcePath, destination.path)) continue;
      } catch (error) {
        if (isEnoentError(error)) {
          return null;
        }
        throw error;
      }
    }
    return {
      sourcePath: params.sourcePath,
      destinationPath: destination.path,
      relativePath: params.relativePath,
      action: destination.alreadyImported ? 'skipped_identical'
        : destination.path === params.destinationPath ? 'imported' : 'conflicted',
    };
  }
}

async function filesHaveSameHash(path: string, expectedHash: string): Promise<boolean> {
  try {
    const actualHash = await hashFile(path);
    return actualHash === expectedHash;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') return false;
    throw error;
  }
}

async function resolveWritableDestinationPath(destinationPath: string, sourceHash: string): Promise<Readonly<{
  path: string;
  alreadyImported: boolean;
}>> {
  if (await filesHaveSameHash(destinationPath, sourceHash)) return { path: destinationPath, alreadyImported: true };
  try {
    await lstat(destinationPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') return { path: destinationPath, alreadyImported: false };
    throw error;
  }

  const dir = dirname(destinationPath);
  const ext = extname(destinationPath);
  const stem = basename(destinationPath, ext);
  const hashPrefix = sourceHash.slice(0, 12);
  for (let attempt = 0; ; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt}`;
    const candidate = join(dir, `${stem}.happier-import-${hashPrefix}${suffix}${ext}`);
    if (await filesHaveSameHash(candidate, sourceHash)) return { path: candidate, alreadyImported: true };
    try {
      await lstat(candidate);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === 'ENOENT') return { path: candidate, alreadyImported: false };
      throw error;
    }
  }
}

/** Publishes a complete copy under a free name. False when the name is taken; its file stays as it is. */
async function publishFileIfAbsent(sourcePath: string, destinationPath: string): Promise<boolean> {
  await mkdir(dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.happier-import-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await copyFile(sourcePath, tempPath);
    try {
      await link(tempPath, destinationPath);
    } catch (error) {
      if (isEexistError(error)) return false;
      // Some file systems have no hard links; an exclusive copy replaces nothing either.
      await copyFile(tempPath, destinationPath, constants.COPYFILE_EXCL);
    }
    return true;
  } catch (error) {
    if (isEexistError(error)) return false;
    throw error;
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
}

async function hashFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}
