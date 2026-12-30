import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  AgentExternalSessionsContribution, AgentExternalSessionsInvocation, AgentExternalSessionsResult,
  AgentExternalSessionsPageTranscriptRequest, AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import { createAgentExternalSessionsProducerOverflowFailure, createExternalSessionFileObservation, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { readJsonlFileBackwardPage, readJsonlFileForward } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { discoverCursorNativeFiles, readCursorMetadata, resolveCursorNativeSource, type CursorNativeFile, type CursorNativeSource } from './source.js';
import { cursorFileWitness, decodeCursorNativeRecord, decodeTranscriptCursor, encodeCursor, type CursorFileWitness, type CursorTranscriptCursor } from './transcript.js';
import { discoverCursorCandidates, listCursorNativeCandidates, readCursorCandidateDisplay, readCursorCandidateLog, resolveCursorCandidateHint } from './candidates.js';
import { CURSOR_CLI_LINK_DATA, CURSOR_CLI_NATIVE_IMPORT_EXCLUSION, CURSOR_CLI_SOURCE, cursorCliStoreWatchFiles, discoverCursorCliStores } from './cliStore.js';
import { findCursorCliStore, isCursorCliStoreCursor, pageCursorCliStoreTranscript, readAfterCursorCliStoreTranscript } from './cliStoreTranscript.js';
import { cursorAppWatchFiles, describeCursorAppAccountingSource, listCursorAppCandidates, pageCursorAppTranscript, readAfterCursorAppTranscript, readCursorAppLocalHeaders, resolveCursorAppLinkIdentity, resolveCursorAppStore } from './appStore.js';
import { CURSOR_CLOUD_SOURCE_KIND } from '../connectedAccount.js';
import { listCursorCloudCandidates, pageCursorCloudTranscript, readAfterCursorCloudTranscript, resolveCursorCloudIdentity } from './cloud.js';

const ok = <T>(value: T): AgentExternalSessionsResult<T> => ({ ok: true, value });
async function run<T>(request: AgentExternalSessionsInvocation, work: () => Promise<AgentExternalSessionsResult<T>>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request);
  if (stopped) return stopped;
  try { return await work(); }
  catch {
    const cancelled = getAgentExternalSessionsInvocationFailure(request);
    if (cancelled) return cancelled;
    return { ok: false, code: 'agent_unavailable', retryable: true };
  }
}
async function findFile(root: CursorNativeSource, id: string, signal: AbortSignal) {
  const matches = (await discoverCursorNativeFiles(root, signal)).files.filter(file => file.id === id);
  // An ambiguous native identity cannot select an arbitrary project transcript.
  return matches.length === 1 ? matches[0]! : null;
}

async function resolveFileFromCursor(
  root: CursorNativeSource,
  cursor: CursorTranscriptCursor,
  signal: AbortSignal,
): Promise<CursorNativeFile | null> {
  if (cursor.filePath) {
    const projectsRoot = join(root.homeDir, 'projects');
    if (
      isCanonicalAbsolutePathInsideRoot(projectsRoot, cursor.filePath)
      && basename(cursor.filePath) === `${cursor.id}.jsonl`
    ) {
      const info = await lstat(cursor.filePath).catch(() => null);
      if (info?.isFile() && !info.isSymbolicLink() && await canonicalizePath(cursor.filePath) === cursor.filePath) {
        let metadataPath: string | undefined;
        if (cursor.metadataPath) {
          const chatsRoot = join(root.homeDir, 'chats');
          if (isCanonicalAbsolutePathInsideRoot(chatsRoot, cursor.metadataPath)) {
            const metaInfo = await lstat(cursor.metadataPath).catch(() => null);
            if (metaInfo?.isFile() && !metaInfo.isSymbolicLink() && await canonicalizePath(cursor.metadataPath) === cursor.metadataPath) {
              metadataPath = cursor.metadataPath;
            }
          }
        }
        return { id: cursor.id, path: cursor.filePath, ...(metadataPath ? { metadataPath } : {}) };
      }
    }
  }
  return await findFile(root, cursor.id, signal);
}

function samePrefix(a: CursorFileWitness, b: CursorFileWitness) { return a.identity === b.identity && a.size === b.size && a.prefix === b.prefix; }

// readAfter and initial pageTranscript hand over the file (and prefix witness)
// already resolved, so one read neither re-walks nor re-hashes them.
type CursorVerifiedRead = Readonly<{ file: CursorNativeFile; prefix?: CursorFileWitness }>;

async function page(root: CursorNativeSource, request: AgentExternalSessionsPageTranscriptRequest, verified?: CursorVerifiedRead): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  const previous = request.cursor ? decodeTranscriptCursor(request.cursor) : null;
  if (request.cursor && (!previous || previous.homeDir !== root.homeDir || previous.id !== request.remoteSessionId)) return { ok: false, code: 'invalid_request' };
  const file = verified?.file
    ?? (previous ? await resolveFileFromCursor(root, previous, request.signal) : await findFile(root, request.remoteSessionId, request.signal));
  if (!file) return { ok: false, code: 'candidate_not_found' };
  const metadata = await readCursorMetadata(file);
  if (!metadata.supported) return { ok: false, code: 'unsupported' };
  let witness = verified?.prefix ?? await cursorFileWitness(file.path, previous?.witness.size, request.signal, previous?.witness);
  if (previous && !samePrefix(previous.witness, witness)) return { ok: false, code: 'source_invalid' };
  const info = await lstat(file.path);
  if (request.direction === 'newer' && info.size !== witness.size) witness = await cursorFileWitness(file.path, undefined, request.signal);
  const canonicalFilePath = previous?.filePath === file.path ? file.path : await canonicalizePath(file.path);
  const canonicalMetadataPath = file.metadataPath
    ? (previous?.metadataPath === file.metadataPath ? file.metadataPath : await canonicalizePath(file.metadataPath))
    : undefined;
  const cursor = (position: number, captured = witness) => encodeCursor({
    v: 1,
    kind: 'cursorTranscript',
    homeDir: root.homeDir,
    id: file.id,
    position,
    witness: captured,
    filePath: canonicalFilePath,
    ...(canonicalMetadataPath ? { metadataPath: canonicalMetadataPath } : {}),
  });
  const raw = request.direction === 'older'
    ? await readJsonlFileBackwardPage({ filePath: file.path, endOffsetBytes: previous?.position ?? witness.size,
      maxBytes: request.maxSerializedBytes, maxItems: request.maxItems, maxOversizeLineBytes: witness.size, includeMalformedRecords: true })
    : await readJsonlFileForward({ filePath: file.path, offsetBytes: previous?.position ?? 0,
      maxBytes: request.maxSerializedBytes, maxItems: request.maxItems, maxOversizeLineBytes: info.size, includeMalformedRecords: true });
  request.signal.throwIfAborted();
  if (!samePrefix(witness, await cursorFileWitness(file.path, witness.size, request.signal, witness))) return { ok: false, code: 'source_invalid' };
  const projected = raw.items.map(line => decodeCursorNativeRecord(line.value, line.startOffsetBytes, metadata.createdAtMs ?? info.mtimeMs));
  const items = projected.map(record => record.item);
  const older = 'nextEndOffsetBytes' in raw;
  const nextPosition = older ? raw.nextEndOffsetBytes : raw.nextOffsetBytes;
  const hasMore = older ? !raw.reachedStart : !raw.reachedEnd;
  const tailPosition = older ? raw.tailOffsetBytes ?? witness.size : nextPosition;
  const incompleteTail = older && tailPosition < witness.size;
  const unsupportedCount = projected.filter(record => record.partial).length + (incompleteTail ? 1 : 0);
  const tailWitness = tailPosition === witness.size ? witness : await cursorFileWitness(file.path, tailPosition, request.signal);
  const result = ok({ items, nextCursor: hasMore ? cursor(nextPosition) : null,
    tailCursor: cursor(tailPosition, tailWitness), hasMore,
    ...(raw.diagnostics?.length || unsupportedCount ? { diagnostics: [
      ...(raw.diagnostics ?? []),
      ...(unsupportedCount ? [{ code: 'unsupported_native_record', severity: 'required' as const, count: unsupportedCount, positions: [] }] : []),
    ] } : {}),
  });
  if (!isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes)) {
    if (request.maxItems > 1) return page(root, { ...request, maxItems: Math.max(1, Math.floor(request.maxItems / 2)) }, verified);
    return createAgentExternalSessionsProducerOverflowFailure('Cursor transcript record exceeds the caller result budget.');
  }
  return result;
}

type ReadAfterTranscriptValue = Awaited<ReturnType<AgentExternalSessionsContribution['readAfterTranscript']>> extends AgentExternalSessionsResult<infer V> ? V : never;

function cursorStorageForSource(source: { kind: string }) {
  if (source.kind === 'cursorHome') return 'files';
  if (source.kind === 'cursorApp') return 'database';
  return null;
}

async function indexCursorNativeHistory(root: CursorNativeSource, signal: AbortSignal) {
  type Entry = Awaited<ReturnType<typeof discoverCursorCandidates>>[number];
  const index = new Map<string, Entry | null>();
  for (const entry of await discoverCursorCandidates(root, signal, true)) {
    const key = cursorHistoryKey(entry.store?.id ?? entry.file!.id, entry.store !== undefined);
    index.set(key, index.has(key) ? null : entry);
  }
  return index;
}

function cursorHistoryKey(id: string, cli: boolean) {
  return `${cli ? CURSOR_CLI_SOURCE : 'native'}:${id}`;
}

export const cursorExternalSessionsContribution: AgentExternalSessionsContribution = {
  resolveSource(request) { return run(request, async () => {
    if (request.source.kind === CURSOR_CLOUD_SOURCE_KIND) return ok({ source: request.source });
    // The Cursor app (`cursorApp`) is its own source with its own store and watch resource.
    if (request.source.kind === 'cursorApp') {
      const app = await resolveCursorAppStore(request.source);
      if (!app) return { ok: false, code: 'source_invalid' };
      return ok(request.includeAccountingSource === false ? { source: app.source } : { source: app.source, accountingSource: describeCursorAppAccountingSource(app) });
    }
    const root = await resolveCursorNativeSource(request.source);
    if (!root) return { ok: false, code: 'source_invalid' };
    if (request.includeAccountingSource === false) return ok({ source: root.source });
    const inventory = await discoverCursorNativeFiles(root, request.signal);
    const stores = await discoverCursorCliStores(root.homeDir, request.signal);
    return ok({ source: root.source, accountingSource: {
      rootPath: root.homeDir, resourceKey: `cursor:transcripts:${createHash('sha256').update(root.homeDir).digest('base64url')}`,
      changeObservation: 'watch_file_changes' as const, watchFileChanges: {
        // CLI stores commit through their WAL; the database and WAL files are watched, never polled.
        files: [...inventory.files.map(file => file.path), ...inventory.metadataFiles, ...stores.conversations.flatMap(cursorCliStoreWatchFiles)],
        topologyDirectories: [...new Set([...inventory.directories, ...stores.directories])],
      },
    } });
  }); },
  localHistory: {
    storage: 'files',
    storageForSource: cursorStorageForSource,
    describeLogs(request) {
      return run(request, async () => {
        if (request.source.kind === 'cursorApp') {
          const store = await resolveCursorAppStore(request.source);
          if (!store) return { ok: false, code: 'source_invalid' };
          const rows = await readCursorAppLocalHeaders(store, request.candidates.map(item => item.remoteSessionId));
          return ok({ logs: request.candidates.map(({ remoteSessionId }) => ({
            remoteSessionId, exists: rows.has(remoteSessionId), paths: null, sizeBytes: null,
            subagentTranscripts: null, mtimeMs: rows.get(remoteSessionId)?.recency ?? null,
          })) });
        }
        const root = await resolveCursorNativeSource(request.source);
        if (!root) return { ok: false, code: 'source_invalid' };
        const index = request.candidates.some(candidate => !candidate.paths?.length)
          ? await indexCursorNativeHistory(root, request.signal) : undefined;
        const logs = [];
        for (const { remoteSessionId, linkData, paths } of request.candidates) {
          request.signal.throwIfAborted();
          const cli = linkData?.cursorSource === CURSOR_CLI_SOURCE;
          const entries = paths?.length
            ? await Promise.all(paths.map(path => resolveCursorCandidateHint(root, remoteSessionId, cli, path)))
            : [index?.get(cursorHistoryKey(remoteSessionId, cli))];
          const facts = (await Promise.all(entries.map(entry =>
            entry ? readCursorCandidateLog(entry, request.includeCompanions !== false) : null))).filter(log => log !== null);
          logs.push({ remoteSessionId, exists: facts.length > 0,
            sizeBytes: facts.length ? facts.reduce((sum, log) => sum + log.sizeBytes, 0) : null,
            subagentTranscripts: null,
            // SQLite conversations still appear in history, but the Trash cannot move a database and its WAL.
            paths: !cli && facts.length ? facts.flatMap(log => log.segments.map(segment => segment.path)) : null,
            mtimeMs: facts.length ? Math.max(...facts.map(log => log.mtimeMs)) : null });
        }
        return ok({ logs });
      });
    },
  },
  hydrateCandidates(request) {
    return run(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return ok({ candidates: request.candidates });
      const candidates = [];
      if (request.source.kind === 'cursorApp') {
        const store = await resolveCursorAppStore(request.source);
        if (!store) return { ok: false, code: 'source_invalid' };
        const rows = await readCursorAppLocalHeaders(store, request.candidates.map(item => item.remoteSessionId), true);
        for (const candidate of request.candidates) {
          const display = rows.get(candidate.remoteSessionId);
          candidates.push({ ...candidate, ...(display?.title ? { title: display.title } : {}), ...(display?.cwd ? { cwd: display.cwd } : {}) });
        }
      } else {
        const root = await resolveCursorNativeSource(request.source);
        if (!root) return { ok: false, code: 'source_invalid' };
        for (const candidate of request.candidates) {
          request.signal.throwIfAborted();
          const cli = candidate.linkData?.cursorSource === CURSOR_CLI_SOURCE;
          const path = candidate.logFacts?.primaryPath;
          const entry = path ? await resolveCursorCandidateHint(root, candidate.remoteSessionId, cli, path, candidate.logFacts?.relatedPaths?.[0]) : null;
          const display = entry ? await readCursorCandidateDisplay(entry) : undefined;
          candidates.push({ ...candidate, ...(display?.title ? { title: display.title } : {}), ...(display?.cwd ? { cwd: display.cwd } : {}) });
        }
      }
      return ok({ candidates });
    });
  },
  listCandidates(request) {
    if (request.source.kind === CURSOR_CLOUD_SOURCE_KIND) {
      return request.logFacts ? Promise.resolve(ok({ candidates: [], nextCursor: null })) : listCursorCloudCandidates(request);
    }
    return run(request, async () => {
      if (request.source.kind === 'cursorApp') {
        const app = await resolveCursorAppStore(request.source);
        return app ? listCursorAppCandidates(app, request) : { ok: false, code: 'source_invalid' };
      }
      const root = await resolveCursorNativeSource(request.source);
      if (!root) return { ok: false, code: 'source_invalid' };
      return listCursorNativeCandidates(root, request);
    });
  },
  resolveLinkIdentity(request) {
    if (request.source.kind === CURSOR_CLOUD_SOURCE_KIND) return resolveCursorCloudIdentity(request);
    return run(request, async () => {
      if (request.source.kind === 'cursorApp') {
        const app = await resolveCursorAppStore(request.source);
        return app ? resolveCursorAppLinkIdentity(app, request.remoteSessionId) : { ok: false, code: 'source_invalid' };
      }
      const root = await resolveCursorNativeSource(request.source);
      if (!root) return { ok: false, code: 'source_invalid' };
      const file = await findFile(root, request.remoteSessionId, request.signal);
      if (!file) {
        const store = await findCursorCliStore(root.homeDir, request.remoteSessionId, request.signal);
        return store ? ok({ source: root.source, remoteSessionId: store.id, linkData: CURSOR_CLI_LINK_DATA })
          : { ok: false, code: 'candidate_not_found' };
      }
      if (!(await readCursorMetadata(file)).supported) return { ok: false, code: 'unsupported' };
      return ok({ source: root.source, remoteSessionId: file.id, linkData: {} });
    });
  },
  resolveLinkedIdentity(request) { return cursorExternalSessionsContribution.resolveLinkIdentity(request); },
  resolveNativeImportSource(request) { return run(request, async () => {
    // A selected CLI database keeps its store identity even if a JSONL shares its ID.
    const exclusion = CURSOR_CLI_NATIVE_IMPORT_EXCLUSION;
    if (request.source.kind !== 'cursorHome' || request.linkData[exclusion.key] === exclusion.value) {
      return { ok: false, code: 'unsupported' };
    }
    const root = await resolveCursorNativeSource(request.source);
    if (!root) return { ok: false, code: 'source_invalid' };
    const file = await findFile(root, request.remoteSessionId, request.signal);
    if (!file) return { ok: false, code: 'candidate_not_found' };
    if (!(await readCursorMetadata(file)).supported) return { ok: false, code: 'unsupported' };
    return ok({ path: file.path, remoteSessionId: file.id });
  }); },
  pageTranscript(request) {
    if (request.source.kind === CURSOR_CLOUD_SOURCE_KIND) return pageCursorCloudTranscript(request);
    return run(request, async () => {
      if (request.source.kind === 'cursorApp') {
        const app = await resolveCursorAppStore(request.source);
        return app ? pageCursorAppTranscript(app, request) : { ok: false, code: 'source_invalid' };
      }
      const root = await resolveCursorNativeSource(request.source);
      if (!root) return { ok: false, code: 'source_invalid' };
      // A cursor names its store; a first page uses the JSONL transcript when one exists, else the CLI store.
      if (isCursorCliStoreCursor(request.cursor)) return pageCursorCliStoreTranscript(root.homeDir, request);
      if (request.cursor) return page(root, request);
      const file = await findFile(root, request.remoteSessionId, request.signal);
      if (file) return page(root, request, { file });
      return pageCursorCliStoreTranscript(root.homeDir, request);
    });
  },
  readAfterTranscript(request) {
    if (request.source.kind === CURSOR_CLOUD_SOURCE_KIND) return readAfterCursorCloudTranscript(request);
    return run<ReadAfterTranscriptValue>(request, async () => {
      if (request.source.kind === 'cursorApp') {
        const app = await resolveCursorAppStore(request.source);
        return app ? readAfterCursorAppTranscript(app, request) : ok({ outcome: 'source_unavailable' as const });
      }
      const root = await resolveCursorNativeSource(request.source);
      if (!root) return ok({ outcome: 'source_unavailable' as const });
      if (isCursorCliStoreCursor(request.cursor)) return readAfterCursorCliStoreTranscript(root.homeDir, request);
      const previous = decodeTranscriptCursor(request.cursor);
      if (!previous || previous.homeDir !== root.homeDir || previous.id !== request.remoteSessionId) return ok({ outcome: 'gap_or_cursor_expired' as const });
      const file = await resolveFileFromCursor(root, previous, request.signal);
      if (!file) return ok({ outcome: 'source_unavailable' as const });
      const info = await lstat(file.path);
      if (info.size < previous.witness.size) return ok({ outcome: 'source_replaced' as const });
      const witness = await cursorFileWitness(file.path, previous.witness.size, request.signal, previous.witness);
      if (!samePrefix(previous.witness, witness)) return ok({ outcome: 'source_replaced' as const });
      if (info.size === previous.position) return ok({ outcome: 'already_current' as const });
      // The prefix is verified above; the existing decoder pages only appended
      // bytes, and returns a new witness bound to the consumed newline frontier.
      const forward = await page(root, { ...request, direction: 'newer' }, { file, prefix: witness });
      if (!forward.ok) return forward.code === 'source_invalid' ? ok({ outcome: 'source_replaced' as const }) : forward;
      if (!forward.value.tailCursor) return ok({ outcome: 'read_failed' as const });
      if (decodeTranscriptCursor(forward.value.tailCursor)?.position === previous.position && !forward.value.items.length) return ok({ outcome: 'already_current' as const });
      return ok({ outcome: 'advanced' as const, items: forward.value.items, nextCursor: forward.value.tailCursor,
        boundary: file.id, hasMore: forward.value.hasMore ?? false, diagnostics: forward.value.diagnostics });
    });
  },
};

// SQLite commits can arrive through a WAL created after observation starts.
async function describeCursorSqliteWatch([database, wal]: readonly string[]) {
  if (!database || !wal) return null;
  let files = [database, wal];
  try {
    await lstat(wal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    files = [database];
  }
  return { files, topologyDirectories: [dirname(database)] };
}

export const cursorExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => source.kind === 'cursorApp'
    ? [source.kind, String(source.dataDir)]
    : [source.kind, String(source.homeDir), remoteSessionId],
  async resolveFiles({ source, remoteSessionId, linkData }, signal) {
    if (source.kind === CURSOR_CLOUD_SOURCE_KIND) return null;
    if (source.kind === 'cursorApp') {
      const app = await resolveCursorAppStore(source);
      return app ? describeCursorSqliteWatch(cursorAppWatchFiles(app)) : null;
    }
    const root = await resolveCursorNativeSource(source);
    if (!root) return null;
    if (linkData.cursorSource === CURSOR_CLI_SOURCE) {
      const store = await findCursorCliStore(root.homeDir, remoteSessionId, signal);
      return store ? describeCursorSqliteWatch(cursorCliStoreWatchFiles(store)) : null;
    }
    const file = await findFile(root, remoteSessionId, signal);
    return file ? { files: [file.path] } : null;
  },
});
