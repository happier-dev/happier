import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import type {
  AgentExternalSessionCandidate, AgentExternalSessionSource,
  AgentExternalSessionsContribution, AgentExternalSessionsFailureCode, AgentExternalSessionsInvocation,
  AgentExternalSessionsResult, AgentExternalSessionsTranscriptPage, AgentExternalSessionTranscriptItem,
} from '@happier-dev/plugin-sdk/sessions/external';
import { createAgentExternalSessionsProducerOverflowFailure, createExternalSessionCandidateMetadataMatcher, getAgentExternalSessionsInvocationFailure,
  isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl, discoverAgentAccountingJsonlSource,
  ExternalSessionContentSearchYield, searchExternalSessionContent } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { geminiChatSessionFileNameMatchesSessionId, listGeminiChatSessionFiles,
  readGeminiChatSessionFileSessionId, readGeminiProjectsMap } from '../../../connectedServices/chatSessionFiles.js';
import { resolveGeminiSource } from './source.js';
import { geminiGenerationFromStat, geminiItemText, readGeminiTranscript, readGeminiTranscriptDelta,
  readGeminiTranscriptMetadata, UnsupportedGeminiTranscript, type GeminiTranscriptFileMeta } from './transcript.js';

const CONCURRENCY_LIMIT = 16;

const ok = <T>(value: T): AgentExternalSessionsResult<T> => ({ ok: true, value });
const fail = (code: AgentExternalSessionsFailureCode): AgentExternalSessionsResult<never> => ({ ok: false, code });
class GeminiCandidateNotFound extends Error {}
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(cursor: string): Record<string, unknown> | null {
  try { const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString()); return isRecord(value) ? value : null; }
  catch { return null; }
}
function bounded<T>(value: T, request: AgentExternalSessionsInvocation): AgentExternalSessionsResult<T> {
  const result = ok(value);
  return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes)
    ? result : createAgentExternalSessionsProducerOverflowFailure('Gemini native result exceeds the caller byte budget.');
}
function failure(error: unknown, request: AgentExternalSessionsInvocation): AgentExternalSessionsResult<never> {
  return getAgentExternalSessionsInvocationFailure(request) ?? fail(error instanceof UnsupportedGeminiTranscript ? 'unsupported'
    : error instanceof GeminiCandidateNotFound ? 'candidate_not_found' : 'source_unreachable');
}

// 128-bit prefix-extendable rolling fingerprint over canonical JSON items.
// Allows O(delta) cursor extension on incremental .jsonl appends AND exact
// full-prefix verification on fallback without O(P*N) SHA-256 shrink loops.
const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME_A = 0x100000001b3n;
const FNV_PRIME_B = 0x9e3779b185ebca87n;
const SEED_A = 0xcbf29ce484222325n;
const SEED_B = 0x84222325cbf29ce4n;

function parseItemsState(seed?: string): [bigint, bigint] {
  if (!seed || !seed.startsWith('r1:')) return [SEED_A, SEED_B];
  const sep = seed.indexOf(':', 3);
  if (sep < 0) return [SEED_A, SEED_B];
  return [BigInt('0x' + seed.slice(3, sep)), BigInt('0x' + seed.slice(sep + 1))];
}
function formatItemsState(a: bigint, b: bigint): string {
  return `r1:${a.toString(16)}:${b.toString(16)}`;
}
function mixItem(a: bigint, b: bigint, item: AgentExternalSessionTranscriptItem): [bigint, bigint] {
  const s = JSON.stringify(item);
  a = ((a ^ 0x1en) * FNV_PRIME_A) & MASK64;
  b = ((b ^ BigInt(s.length)) * FNV_PRIME_B) & MASK64;
  for (let i = 0; i < s.length; i += 1) {
    const c = BigInt(s.charCodeAt(i));
    a = ((a ^ c) * FNV_PRIME_A) & MASK64;
    b = ((b ^ (c + BigInt(i))) * FNV_PRIME_B) & MASK64;
  }
  return [a, b];
}
function computeItemsDigest(items: readonly AgentExternalSessionTranscriptItem[], count: number, seed?: string): string {
  let [a, b] = parseItemsState(seed);
  for (let i = 0; i < count; i += 1) {
    [a, b] = mixItem(a, b, items[i]!);
  }
  return formatItemsState(a, b);
}
function computeItemsDigestAtCheckpoints(
  items: readonly AgentExternalSessionTranscriptItem[],
  checkpoints: readonly number[],
): Map<number, string> {
  const unique = [...new Set(checkpoints)].sort((x, y) => x - y);
  const result = new Map<number, string>();
  let [a, b] = [SEED_A, SEED_B];
  let idx = 0;
  for (const cp of unique) {
    while (idx < cp && idx < items.length) {
      [a, b] = mixItem(a, b, items[idx]!);
      idx += 1;
    }
    result.set(cp, formatItemsState(a, b));
  }
  return result;
}

type TranscriptCursor = Readonly<{
  v: 1; kind: 'geminiTranscript'; source: string; sessionId: string;
  generation: string; count: number; digest: string; end: number;
  // Fast-path file locator & witness metadata
  filePath?: string; size?: number; mtimeNs?: string; ctimeNs?: string;
  partial?: boolean; atEnd?: boolean; createdAtMs?: number;
  headWitnessDigest?: string; tailWitnessOffset?: number; tailWitnessDigest?: string;
}>;

function buildCursor(params: Readonly<{
  sourceHash: string;
  sessionId: string;
  generation: string;
  count: number;
  digest: string;
  end: number;
  filePath: string;
  fileMeta: GeminiTranscriptFileMeta;
  partial: boolean;
  atEnd: boolean;
  createdAtMs: number;
}>): TranscriptCursor {
  return {
    v: 1, kind: 'geminiTranscript', source: params.sourceHash, sessionId: params.sessionId,
    generation: params.generation, count: params.count, digest: params.digest, end: params.end,
    filePath: params.filePath, size: params.fileMeta.size,
    mtimeNs: params.fileMeta.mtimeNs, ctimeNs: params.fileMeta.ctimeNs,
    partial: params.partial, atEnd: params.atEnd, createdAtMs: params.createdAtMs,
    ...(params.fileMeta.headWitnessDigest !== undefined ? { headWitnessDigest: params.fileMeta.headWitnessDigest } : {}),
    ...(params.fileMeta.tailWitnessOffset !== undefined ? { tailWitnessOffset: params.fileMeta.tailWitnessOffset } : {}),
    ...(params.fileMeta.tailWitnessDigest !== undefined ? { tailWitnessDigest: params.fileMeta.tailWitnessDigest } : {}),
  };
}

function readCursor(raw: string, sourceHash: string, sessionId: string): TranscriptCursor | null {
  const cursor = decode(raw);
  if (!cursor || cursor.v !== 1 || cursor.kind !== 'geminiTranscript' || cursor.source !== sourceHash
    || cursor.sessionId !== sessionId || typeof cursor.generation !== 'string' || typeof cursor.digest !== 'string'
    || typeof cursor.count !== 'number' || !Number.isSafeInteger(cursor.count) || cursor.count < 0
    || typeof cursor.end !== 'number' || !Number.isSafeInteger(cursor.end) || cursor.end < 0 || cursor.end > cursor.count) return null;
  return {
    v: 1, kind: 'geminiTranscript', source: cursor.source as string, sessionId,
    generation: cursor.generation, count: cursor.count, digest: cursor.digest, end: cursor.end,
    ...(typeof cursor.filePath === 'string' ? { filePath: cursor.filePath } : {}),
    ...(typeof cursor.size === 'number' && Number.isSafeInteger(cursor.size) && cursor.size >= 0 ? { size: cursor.size } : {}),
    ...(typeof cursor.mtimeNs === 'string' ? { mtimeNs: cursor.mtimeNs } : {}),
    ...(typeof cursor.ctimeNs === 'string' ? { ctimeNs: cursor.ctimeNs } : {}),
    ...(typeof cursor.partial === 'boolean' ? { partial: cursor.partial } : {}),
    ...(typeof cursor.atEnd === 'boolean' ? { atEnd: cursor.atEnd } : {}),
    ...(typeof cursor.createdAtMs === 'number' && Number.isFinite(cursor.createdAtMs) ? { createdAtMs: cursor.createdAtMs } : {}),
    ...(typeof cursor.headWitnessDigest === 'string' ? { headWitnessDigest: cursor.headWitnessDigest } : {}),
    ...(typeof cursor.tailWitnessOffset === 'number' && Number.isSafeInteger(cursor.tailWitnessOffset) && cursor.tailWitnessOffset >= 0 ? { tailWitnessOffset: cursor.tailWitnessOffset } : {}),
    ...(typeof cursor.tailWitnessDigest === 'string' ? { tailWitnessDigest: cursor.tailWitnessDigest } : {}),
  };
}

function isInsideTmpDir(configDir: string, candidatePath: string): boolean {
  const tmpDir = join(configDir, 'tmp');
  const rel = relative(tmpDir, candidatePath);
  return rel !== '' && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

async function resolveCursorFilePath(configDir: string, filePath: string): Promise<string | null> {
  if (!isInsideTmpDir(configDir, filePath)) return null;
  try {
    const physical = await realpath(filePath);
    if (!isInsideTmpDir(configDir, physical)) return null;
    return physical;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return null;
    }
    throw error;
  }
}

async function load(
  source: AgentExternalSessionSource,
  remoteSessionId: string,
  signal: AbortSignal,
  captureWitnesses = false,
) {
  const resolved = await resolveGeminiSource(source);
  const files = await listGeminiChatSessionFiles(resolved.configDir, signal);
  let unknownIdentity = false;
  // Short native IDs occur in filenames; verify the complete native session ID
  // in the decoder before granting an identity or reading a persisted cursor.
  const preferred = files.filter(file => geminiChatSessionFileNameMatchesSessionId(basename(file.filePath), remoteSessionId));
  const preferredPaths = new Set(preferred.map(file => file.filePath));
  const nonPreferred = files.filter(file => !preferredPaths.has(file.filePath));

  const probeTranscriptBatch = async (batch: readonly (typeof files)[number][]) => {
    const settled = await Promise.allSettled(
      batch.map(async (file) => {
        try {
          const transcript = await readGeminiTranscript(file.filePath, signal, undefined, { captureWitnesses });
          return { kind: 'transcript' as const, file, transcript };
        } catch (error) {
          if (error instanceof UnsupportedGeminiTranscript && error.sessionId !== remoteSessionId) {
            return { kind: 'unsupported' as const, unknownId: error.sessionId === undefined };
          }
          throw error;
        }
      }),
    );
    for (const outcome of settled) {
      if (outcome.status === 'rejected') throw outcome.reason;
      if (outcome.value.kind === 'unsupported') {
        unknownIdentity ||= outcome.value.unknownId;
        continue;
      }
      if (outcome.value.transcript.sessionId === remoteSessionId) {
        return {
          source: resolved,
          transcript: outcome.value.transcript,
          filePath: outcome.value.file.filePath,
          generation: outcome.value.transcript.fileMeta.generation,
        };
      }
    }
    return null;
  };

  // 1. Check preferred filename matches first (in concurrent bounded batches)
  for (let start = 0; start < preferred.length; start += CONCURRENCY_LIMIT) {
    const match = await probeTranscriptBatch(preferred.slice(start, start + CONCURRENCY_LIMIT));
    if (match) return match;
  }

  // 2. For non-preferred files, prefilter via bounded 16KB head reads with concurrency-16
  // before calling full readGeminiTranscript (preserving unknownIdentity semantics!).
  for (let start = 0; start < nonPreferred.length; start += CONCURRENCY_LIMIT) {
    const batch = nonPreferred.slice(start, start + CONCURRENCY_LIMIT);
    const headIds = await mapWithConcurrency(batch, CONCURRENCY_LIMIT, file => readGeminiChatSessionFileSessionId(file.filePath), { signal: signal });
    const candidates: (typeof files)[number][] = [];
    for (let i = 0; i < batch.length; i += 1) {
      const headId = headIds[i];
      // Skip full replay when head read cleanly proved a different sessionId
      if (headId !== null && headId !== remoteSessionId) continue;
      candidates.push(batch[i]!);
    }
    if (candidates.length > 0) {
      const match = await probeTranscriptBatch(candidates);
      if (match) return match;
    }
  }
  if (unknownIdentity) throw new UnsupportedGeminiTranscript('Gemini history contains an unreadable native identity');
  throw new GeminiCandidateNotFound('Gemini native identity is absent from the readable history root');
}

function prefixMatches(cursor: TranscriptCursor, items: readonly AgentExternalSessionTranscriptItem[], generation: string): boolean {
  if (cursor.generation !== generation || items.length < cursor.count) return false;
  if (cursor.digest.startsWith('r1:')) {
    return computeItemsDigest(items, cursor.count) === cursor.digest;
  }
  return hash(JSON.stringify(items.slice(0, cursor.count))) === cursor.digest;
}

/** O(P) per-item byte sizing replacing O(P*N) shrink loops. */
function selectItemsWithinByteBudget(
  windowItems: readonly AgentExternalSessionTranscriptItem[],
  fromEnd: boolean,
  emptyEnvelopeBytes: number,
  maxSerializedBytes: number | undefined,
): number {
  if (maxSerializedBytes === undefined || windowItems.length === 0) return windowItems.length;
  let used = emptyEnvelopeBytes;
  let count = 0;
  if (fromEnd) {
    for (let i = windowItems.length - 1; i >= 0; i -= 1) {
      const itemBytes = Buffer.byteLength(JSON.stringify(windowItems[i]), 'utf8') + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  } else {
    for (let i = 0; i < windowItems.length; i += 1) {
      const itemBytes = Buffer.byteLength(JSON.stringify(windowItems[i]), 'utf8') + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  }
  return count;
}

export const geminiExternalSessionsContribution: AgentExternalSessionsContribution = {
  async resolveSource(request) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    try {
      const source = await resolveGeminiSource(request.source);
      if (request.includeAccountingSource === false) return ok({ source });
      const rootPath = join(source.configDir, 'tmp');
      const inventory = await discoverAgentAccountingJsonlSource([rootPath], request.signal);
      const native = await listGeminiChatSessionFiles(source.configDir, request.signal);
      return ok({ source, accountingSource: { rootPath: source.configDir, rootField: 'configDir', resourceKey: `gemini:transcripts:${hash(source.configDir)}`,
        changeObservation: 'watch_file_changes', watchFileChanges: {
          files: [...new Set([...native.map(file => file.filePath), join(source.configDir, 'projects.json')])],
          topologyDirectories: [...new Set([...inventory.topologyDirectories, source.configDir])],
        } } });
    } catch (error) { return failure(error, request); }
  },

  async listCandidates(request) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) return fail('invalid_request');
    try {
      const source = await resolveGeminiSource(request.source);
      const sourceKey = hash(JSON.stringify(source));
      const query = request.searchTerm ?? '';
      const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query);
      const content = request.searchTarget === 'content';
      const threads = request.includeThreads === true;
      const cursor = request.cursor ? decode(request.cursor) : null;
      if (request.cursor && (!cursor || cursor.v !== 1 || cursor.kind !== 'geminiCandidates' || cursor.source !== sourceKey
        || cursor.query !== query || cursor.content !== content || cursor.threads !== threads || typeof cursor.after !== 'string'
        || typeof cursor.partial !== 'boolean')) return fail('invalid_request');
      const inventory = await listGeminiChatSessionFiles(source.configDir, request.signal);
      const files = inventory.filter(file => !cursor || file.filePath > String(cursor.after));
      const projects = await readGeminiProjectsMap(source.configDir);
      const cwdBySlug = new Map<string, string>();
      for (const [cwdPath, slug] of Object.entries(projects)) {
        if (!cwdBySlug.has(slug)) cwdBySlug.set(slug, cwdPath);
      }

      const candidates: AgentExternalSessionCandidate[] = [];
      const deadlineAtMs = request.scanDeadlineAtMs ?? request.deadlineAtMs;
      const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs });
      let partial = cursor?.partial === true;
      let after = typeof cursor?.after === 'string' ? cursor.after : '';
      const page = (nextCursor: string | null) => ({ candidates, nextCursor,
        ...(content ? { contentCoverage: partial || nextCursor ? 'partial' as const : 'complete' as const } : {}),
        ...(partial ? { searchIncomplete: true } : {}) });
      const next = () => encode({ v: 1, kind: 'geminiCandidates', source: sourceKey, query, content, threads, after, partial });

      // Process files in bounded concurrent batches (cap 16), preserving sorted filePath order & after cursor
      const batchLimit = deadlineAtMs !== undefined && content ? 1 : CONCURRENCY_LIMIT;
      for (let batchStart = 0; batchStart < files.length; batchStart += batchLimit) {
        request.signal.throwIfAborted();
        try { control.checkWork(); } catch (error) {
          if (error instanceof ExternalSessionContentSearchYield) return bounded(page(next()), request);
          throw error;
        }
        const batch = files.slice(batchStart, batchStart + batchLimit);

        if (!content) {
          // Lightweight metadata-only replay in parallel batches (avoids ACP allocations & text joins)
          type MetaOutcome =
            | { kind: 'ok'; meta: Awaited<ReturnType<typeof readGeminiTranscriptMetadata>> }
            | { kind: 'unsupported' }
            | { kind: 'yield' };
          const outcomes = await mapWithConcurrency<typeof batch[number], MetaOutcome>(batch, CONCURRENCY_LIMIT, async file => {
            const fileControl = deadlineAtMs !== undefined
              ? createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs })
              : undefined;
            try {
              return { kind: 'ok', meta: await readGeminiTranscriptMetadata(file.filePath, request.signal, fileControl) };
            } catch (error) {
              request.signal.throwIfAborted();
              if (error instanceof ExternalSessionContentSearchYield) return { kind: 'yield' };
              if (error instanceof UnsupportedGeminiTranscript) return { kind: 'unsupported' };
              throw error;
            }
          }, { signal: request.signal });

          for (let i = 0; i < batch.length; i += 1) {
            const file = batch[i]!;
            const outcome = outcomes[i]!;
            const globalIndex = batchStart + i;
            if (outcome.kind === 'yield') return bounded(page(next()), request);
            if (outcome.kind === 'unsupported') { partial = true; after = file.filePath; continue; }
            const meta = outcome.meta;
            if (meta.subagent && !threads) { after = file.filePath; continue; }
            partial ||= meta.partial;
            const cwd = cwdBySlug.get(file.projectSlug);
            let candidate: AgentExternalSessionCandidate | null = {
              remoteSessionId: meta.sessionId,
              ...(meta.title ? { title: meta.title } : {}),
              ...(cwd ? { cwd } : {}),
              updatedAtMs: meta.updatedAtMs,
              createdAtMs: meta.createdAtMs,
              ...(!meta.partial ? { messageCount: meta.messageCount } : {}),
              ...(meta.subagent ? { thread: { kind: 'subagent', parentRemoteSessionId: null } as const } : {}),
            };
            if (!matchesMetadata(candidate.title, candidate.cwd, candidate.remoteSessionId)) {
              candidate = null;
            }
            if (candidate) {
              candidates.push(candidate);
              if (!isAgentExternalSessionsResultWithinByteBudget(ok(page(globalIndex + 1 < files.length ? next() : null)), request.maxSerializedBytes)) {
                candidates.pop();
                if (!candidates.length) return createAgentExternalSessionsProducerOverflowFailure('Gemini candidate exceeds the caller byte budget.');
                return bounded(page(next()), request);
              }
            }
            after = file.filePath;
            if (globalIndex + 1 < files.length) {
              if (candidates.length >= request.maxItems) return bounded(page(next()), request);
              try { control.checkWork(); } catch (error) {
                if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
                return bounded(page(next()), request);
              }
            }
          }
          continue;
        }

        // Content search mode
        type ContentOutcome =
          | { kind: 'ok'; transcript: Awaited<ReturnType<typeof readGeminiTranscript>> }
          | { kind: 'unsupported' }
          | { kind: 'yield' };
        const outcomes = await mapWithConcurrency<typeof batch[number], ContentOutcome>(batch, batchLimit, async file => {
          const fileControl = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs });
          try {
            return { kind: 'ok', transcript: await readGeminiTranscript(file.filePath, request.signal, fileControl) };
          } catch (error) {
            request.signal.throwIfAborted();
            if (error instanceof ExternalSessionContentSearchYield) return { kind: 'yield' };
            if (error instanceof UnsupportedGeminiTranscript) return { kind: 'unsupported' };
            throw error;
          }
        }, { signal: request.signal });

        for (let i = 0; i < batch.length; i += 1) {
          const file = batch[i]!;
          const outcome = outcomes[i]!;
          const globalIndex = batchStart + i;
          if (outcome.kind === 'yield') return bounded(page(next()), request);
          if (outcome.kind === 'unsupported') { partial = true; after = file.filePath; continue; }
          const transcript = outcome.transcript;
          if (transcript.subagent && !threads) { after = file.filePath; continue; }
          partial ||= transcript.partial;
          const cwd = cwdBySlug.get(file.projectSlug);
          let candidate: AgentExternalSessionCandidate | null = {
            remoteSessionId: transcript.sessionId,
            ...(transcript.title ? { title: transcript.title } : {}),
            ...(cwd ? { cwd } : {}),
            updatedAtMs: transcript.updatedAtMs,
            createdAtMs: transcript.createdAtMs,
            ...(!transcript.partial ? { messageCount: transcript.items.length } : {}),
            ...(transcript.subagent ? { thread: { kind: 'subagent', parentRemoteSessionId: null } as const } : {}),
          };
          const result = await searchExternalSessionContent({
            query, control, isScanComplete: () => true,
            decode: async match => ({
              records: transcript.items.map(item => {
                const text = geminiItemText(item);
                const snippet = text === null ? null : match(text);
                return { id: item.id, ...(snippet === null ? {} : { snippet }) };
              }),
              partial: transcript.partial,
            }),
          });
          candidate = result.match ? { ...candidate, match: result.match } : null;
          if (candidate) {
            candidates.push(candidate);
            if (!isAgentExternalSessionsResultWithinByteBudget(ok(page(globalIndex + 1 < files.length ? next() : null)), request.maxSerializedBytes)) {
              candidates.pop();
              if (!candidates.length) return createAgentExternalSessionsProducerOverflowFailure('Gemini candidate exceeds the caller byte budget.');
              return bounded(page(next()), request);
            }
          }
          after = file.filePath;
          if (globalIndex + 1 < files.length) {
            if (candidates.length >= request.maxItems) return bounded(page(next()), request);
            try { control.checkWork(); } catch (error) {
              if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
              return bounded(page(next()), request);
            }
          }
        }
      }
      return bounded(page(null), request);
    } catch (error) { return failure(error, request); }
  },

  async resolveLinkIdentity(request) {
    try {
      const value = await load(request.source, request.remoteSessionId, request.signal);
      return ok({ source: value.source, remoteSessionId: value.transcript.sessionId, linkData: {} });
    } catch (error) { return failure(error, request); }
  },
  async resolveLinkedIdentity(request) { return geminiExternalSessionsContribution.resolveLinkIdentity(request); },

  async pageTranscript(request) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) return fail('invalid_request');
    try {
      const resolvedSource = await resolveGeminiSource(request.source);
      const sourceHash = hash(JSON.stringify(resolvedSource));
      const cursor = request.cursor ? readCursor(request.cursor, sourceHash, request.remoteSessionId) : null;
      if (request.cursor && !cursor) return fail('invalid_request');

      // Direct cursor-backed file load when filePath is present (skips directory walk!)
      let value: Awaited<ReturnType<typeof load>> | null = null;
      if (cursor?.filePath) {
        const directPath = await resolveCursorFilePath(resolvedSource.configDir, cursor.filePath);
        if (directPath) {
          const transcript = await readGeminiTranscript(directPath, request.signal, undefined, { captureWitnesses: true });
          if (transcript.sessionId === request.remoteSessionId) {
            value = { source: resolvedSource, transcript, filePath: directPath, generation: transcript.fileMeta.generation };
          }
        }
      }
      if (!value) {
        value = await load(request.source, request.remoteSessionId, request.signal, true);
      }
      if (cursor && !prefixMatches(cursor, value.transcript.items, value.generation)) return fail('source_invalid');

      const items = value.transcript.items;
      const older = request.direction === 'older';
      let end = older ? cursor?.end ?? items.length : Math.min(items.length, (cursor?.end ?? 0) + request.maxItems);
      let start = older ? Math.max(0, end - request.maxItems) : cursor?.end ?? 0;
      const hadItems = start < end;

      const fullDigest = computeItemsDigest(items, items.length);
      const makeCursor = (count: number, cursorEnd: number, digestValue: string) => encode(buildCursor({
        sourceHash, sessionId: value.transcript.sessionId, generation: value.generation,
        count, digest: digestValue, end: cursorEnd,
        filePath: value.filePath, fileMeta: value.transcript.fileMeta,
        partial: value.transcript.partial, atEnd: count === items.length,
        createdAtMs: value.transcript.createdAtMs,
      }));

      // O(P) byte-budget sizing before building final cursors
      if (request.maxSerializedBytes !== undefined && hadItems) {
        const windowItems = items.slice(start, end);
        const probeCursor = makeCursor(items.length, items.length, fullDigest);
        const emptyBytes = Buffer.byteLength(JSON.stringify(ok({
          items: [], nextCursor: probeCursor, tailCursor: probeCursor, hasMore: true,
          ...(value.transcript.partial ? { truncated: true } : {}),
          ...(value.transcript.diagnostics ? { diagnostics: value.transcript.diagnostics } : {}),
        })), 'utf8');
        const fitCount = selectItemsWithinByteBudget(windowItems, older, emptyBytes, request.maxSerializedBytes);
        if (fitCount < windowItems.length) {
          const keep = Math.max(1, fitCount);
          if (older) start = end - keep;
          else end = start + keep;
        }
      }

      const buildPage = (s: number, e: number): AgentExternalSessionsTranscriptPage => {
        const tailCount = older ? items.length : e;
        const checkpoints = tailCount === items.length ? [] : [tailCount];
        const digests = checkpoints.length ? computeItemsDigestAtCheckpoints(items, checkpoints) : null;
        const tailDigest = tailCount === items.length ? fullDigest : digests!.get(tailCount)!;
        const more = older ? s > 0 : e < items.length;
        return {
          items: items.slice(s, e),
          nextCursor: more ? makeCursor(items.length, older ? s : e, fullDigest) : null,
          tailCursor: makeCursor(tailCount, tailCount, tailDigest),
          hasMore: more,
          ...(value.transcript.partial ? { truncated: true } : {}),
          ...(value.transcript.diagnostics ? { diagnostics: value.transcript.diagnostics } : {}),
        };
      };

      while (start < end) {
        const candidatePage = buildPage(start, end);
        if (isAgentExternalSessionsResultWithinByteBudget(ok(candidatePage), request.maxSerializedBytes)) {
          return ok(candidatePage);
        }
        if (older) start += 1; else end -= 1;
      }
      if (hadItems) return createAgentExternalSessionsProducerOverflowFailure('Gemini message exceeds the caller byte budget.');
      return bounded(buildPage(start, end), request);
    } catch (error) { return failure(error, request); }
  },

  async readAfterTranscript(request) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) return fail('invalid_request');
    try {
      const resolvedSource = await resolveGeminiSource(request.source);
      const sourceHash = hash(JSON.stringify(resolvedSource));
      const cursor = readCursor(request.cursor, sourceHash, request.remoteSessionId);

      // Direct cursor-backed stat fast-paths when cursor has a validated filePath
      if (cursor?.filePath) {
        const directPath = await resolveCursorFilePath(resolvedSource.configDir, cursor.filePath);
        if (directPath) {
          const info = await stat(directPath, { bigint: true });
          const currentGen = geminiGenerationFromStat(info);

          // 1. O(1) Idle fast-path: 1 stat, 0 readdir, 0 bytes read!
          if (cursor.atEnd === true
            && cursor.partial === false
            && cursor.generation === currentGen
            && cursor.size !== undefined && BigInt(cursor.size) === info.size
            && cursor.mtimeNs !== undefined && cursor.mtimeNs === info.mtimeNs.toString()
            && cursor.ctimeNs !== undefined && cursor.ctimeNs === info.ctimeNs.toString()) {
            return ok({ outcome: 'already_current' as const });
          }

          // 2. O(deltaBytes) Incremental .jsonl append fast-path!
          if (directPath.endsWith('.jsonl')
            && cursor.atEnd === true
            && cursor.partial === false
            && cursor.generation === currentGen
            && cursor.size !== undefined && Number(info.size) > cursor.size
            && cursor.headWitnessDigest !== undefined
            && cursor.tailWitnessOffset !== undefined
            && cursor.tailWitnessDigest !== undefined
            && cursor.digest.startsWith('r1:')) {
            const delta = await readGeminiTranscriptDelta(directPath, {
              previousSize: cursor.size,
              expectedGeneration: cursor.generation,
              headWitnessDigest: cursor.headWitnessDigest,
              tailWitnessOffset: cursor.tailWitnessOffset,
              tailWitnessDigest: cursor.tailWitnessDigest,
              createdAtMs: cursor.createdAtMs ?? 0,
              signal: request.signal,
            });
            if (delta.kind === 'delta') {
              if (delta.diagnostics?.length) {
                return bounded({ outcome: 'read_failed' as const, diagnostics: delta.diagnostics }, request);
              }
              if (delta.items.length === 0) {
                return ok(delta.partial ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const });
              }
              const maxTake = Math.min(request.maxItems, delta.items.length);
              const windowItems = delta.items.slice(0, maxTake);
              const makeDeltaCursor = (take: number) => {
                const newCount = cursor.count + take;
                const newDigest = computeItemsDigest(delta.items, take, cursor.digest);
                return encode(buildCursor({
                  sourceHash, sessionId: cursor.sessionId, generation: delta.fileMeta.generation,
                  count: newCount, digest: newDigest, end: newCount,
                  filePath: directPath, fileMeta: delta.fileMeta,
                  partial: delta.partial, atEnd: take === delta.items.length,
                  createdAtMs: cursor.createdAtMs ?? 0,
                }));
              };

              let take = maxTake;
              if (request.maxSerializedBytes !== undefined && maxTake > 0) {
                const probeCursor = makeDeltaCursor(1);
                const emptyBytes = Buffer.byteLength(JSON.stringify(ok({
                  outcome: 'advanced' as const, items: [], nextCursor: probeCursor, boundary: probeCursor, hasMore: true,
                })), 'utf8');
                const fitCount = selectItemsWithinByteBudget(windowItems, false, emptyBytes, request.maxSerializedBytes);
                take = Math.max(1, Math.min(maxTake, fitCount));
              }

              while (take > 0) {
                const nextCursor = makeDeltaCursor(take);
                const res = {
                  outcome: 'advanced' as const,
                  items: delta.items.slice(0, take),
                  nextCursor,
                  boundary: nextCursor,
                  hasMore: take < delta.items.length,
                };
                if (isAgentExternalSessionsResultWithinByteBudget(ok(res), request.maxSerializedBytes)) return ok(res);
                take -= 1;
              }
              return createAgentExternalSessionsProducerOverflowFailure('Gemini appended message exceeds the caller byte budget.');
            }
          }

          // Direct full replay (skipping directory walk since file still exists!)
          const transcript = await readGeminiTranscript(directPath, request.signal, undefined, { captureWitnesses: true });
          if (transcript.sessionId === request.remoteSessionId) {
            return finishReadAfterFull(resolvedSource, sourceHash, directPath, transcript, cursor, request);
          }
        }
      }

      // 3. Full fallback via directory scan (handles moved/deleted files, legacy cursors, invalid cursors)
      const value = await load(request.source, request.remoteSessionId, request.signal, true);
      if (!cursor) return ok({ outcome: 'gap_or_cursor_expired' as const });
      return finishReadAfterFull(value.source, sourceHash, value.filePath, value.transcript, cursor, request);
    } catch (error) {
      if (error instanceof GeminiCandidateNotFound) return ok({ outcome: 'source_unavailable' as const });
      return failure(error, request);
    }
  },
};

function finishReadAfterFull(
  _source: AgentExternalSessionSource,
  sourceHash: string,
  filePath: string,
  transcript: Awaited<ReturnType<typeof readGeminiTranscript>>,
  cursor: TranscriptCursor,
  request: Parameters<AgentExternalSessionsContribution['readAfterTranscript']>[0],
) {
  const generation = transcript.fileMeta.generation;
  if (!prefixMatches(cursor, transcript.items, generation)) return ok({ outcome: 'source_replaced' as const });
  const diagnostics = transcript.diagnostics;
  if (diagnostics?.length) return bounded({ outcome: 'read_failed' as const, diagnostics }, request);
  if (cursor.count === transcript.items.length) {
    return ok(transcript.partial ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const });
  }
  const maxEnd = Math.min(transcript.items.length, cursor.count + request.maxItems);
  const windowItems = transcript.items.slice(cursor.count, maxEnd);
  const baseDigest = cursor.digest.startsWith('r1:')
    ? cursor.digest
    : computeItemsDigest(transcript.items, cursor.count);

  const makeFullCursor = (end: number) => {
    const newDigest = computeItemsDigest(transcript.items.slice(cursor.count, end), end - cursor.count, baseDigest);
    return encode(buildCursor({
      sourceHash, sessionId: transcript.sessionId, generation,
      count: end, digest: newDigest, end,
      filePath, fileMeta: transcript.fileMeta,
      partial: transcript.partial, atEnd: end === transcript.items.length,
      createdAtMs: transcript.createdAtMs,
    }));
  };

  let end = maxEnd;
  if (request.maxSerializedBytes !== undefined && windowItems.length > 0) {
    const probeCursor = makeFullCursor(Math.min(maxEnd, cursor.count + 1));
    const emptyBytes = Buffer.byteLength(JSON.stringify(ok({
      outcome: 'advanced' as const, items: [], nextCursor: probeCursor, boundary: probeCursor, hasMore: true,
    })), 'utf8');
    const fitCount = selectItemsWithinByteBudget(windowItems, false, emptyBytes, request.maxSerializedBytes);
    end = cursor.count + Math.max(1, Math.min(windowItems.length, fitCount));
  }

  while (end > cursor.count) {
    const nextCursor = makeFullCursor(end);
    const res = {
      outcome: 'advanced' as const,
      items: transcript.items.slice(cursor.count, end),
      nextCursor,
      boundary: nextCursor,
      hasMore: end < transcript.items.length,
    };
    if (isAgentExternalSessionsResultWithinByteBudget(ok(res), request.maxSerializedBytes)) return ok(res);
    end -= 1;
  }
  return createAgentExternalSessionsProducerOverflowFailure('Gemini appended message exceeds the caller byte budget.');
}
