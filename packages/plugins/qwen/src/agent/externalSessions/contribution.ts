import { createHash } from 'node:crypto';
import type { AgentExternalSessionTranscriptItem, AgentExternalSessionsContribution, AgentExternalSessionsInvocation,
  AgentExternalSessionsPageTranscriptRequest, AgentExternalSessionsResult, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { createAgentExternalSessionsProducerOverflowFailure, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { discoverAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { join } from 'node:path';
import { decode, encode, listQwenCandidates } from './candidates.js';
import { listQwenFiles, QwenSourceError, resolveQwenFileDirect, resolveQwenSource, validSessionId, validateQwenHistoryRoot, type QwenFile, type QwenSource } from './source.js';
import { digestItems, readQwenTranscript, readQwenTranscriptIncremental, type QwenTranscript } from './transcript.js';

type Cursor = {
  v: 1; source: string; sessionId: string; identity: string; count: number; digest: string; position: number;
  relativePath?: string; size?: number; mtimeNs?: string; ctimeNs?: string;
  leafUuid?: string | null; tailWitness?: string; partial?: boolean;
  anchorCount?: number; anchorDigest?: string;
};
function makeCursor(source: QwenSource, sessionId: string, transcript: QwenTranscript, position: number, count = position, precomputedDigest?: string): string {
  const digest = precomputedDigest ?? digestItems(transcript.items.slice(0, count));
  const atFullTail = count === transcript.items.length;
  return encode({
    v: 1, source: source.runtimeDir, sessionId, identity: transcript.identity, count, digest, position,
    relativePath: transcript.relativePath,
    ...(atFullTail ? {
      size: transcript.size,
      mtimeNs: transcript.mtimeNs,
      ctimeNs: transcript.ctimeNs,
      leafUuid: transcript.leafUuid,
      tailWitness: transcript.tailWitness,
      partial: transcript.partial,
    } : {}),
  });
}
function parseCursor(raw: string, source: QwenSource, sessionId: string): Cursor {
  const value = decode(raw);
  if (value.v !== 1 || value.source !== source.runtimeDir || value.sessionId !== sessionId || typeof value.identity !== 'string' || typeof value.digest !== 'string'
    || !Number.isSafeInteger(value.count) || Number(value.count) < 0 || !Number.isSafeInteger(value.position) || Number(value.position) < 0
    || Number(value.position) > Number(value.count)) throw new QwenSourceError('invalid_request', 'Qwen transcript cursor is invalid.');
  const optionalOk = (value.relativePath === undefined || typeof value.relativePath === 'string')
    && (value.size === undefined || (typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0))
    && (value.mtimeNs === undefined || typeof value.mtimeNs === 'string')
    && (value.ctimeNs === undefined || typeof value.ctimeNs === 'string')
    && (value.leafUuid === undefined || value.leafUuid === null || typeof value.leafUuid === 'string')
    && (value.tailWitness === undefined || typeof value.tailWitness === 'string')
    && (value.partial === undefined || typeof value.partial === 'boolean')
    && (value.anchorCount === undefined || (typeof value.anchorCount === 'number' && Number.isSafeInteger(value.anchorCount) && value.anchorCount >= 0))
    && (value.anchorDigest === undefined || typeof value.anchorDigest === 'string');
  if (!optionalOk) throw new QwenSourceError('invalid_request', 'Qwen transcript cursor is invalid.');
  return {
    v: 1, source: value.source, sessionId, identity: value.identity, count: Number(value.count), digest: value.digest, position: Number(value.position),
    ...(typeof value.relativePath === 'string' ? { relativePath: value.relativePath } : {}),
    ...(typeof value.size === 'number' ? { size: value.size } : {}),
    ...(typeof value.mtimeNs === 'string' ? { mtimeNs: value.mtimeNs } : {}),
    ...(typeof value.ctimeNs === 'string' ? { ctimeNs: value.ctimeNs } : {}),
    ...(value.leafUuid !== undefined ? { leafUuid: value.leafUuid as string | null } : {}),
    ...(typeof value.tailWitness === 'string' ? { tailWitness: value.tailWitness } : {}),
    ...(typeof value.partial === 'boolean' ? { partial: value.partial } : {}),
    ...(typeof value.anchorCount === 'number' ? { anchorCount: value.anchorCount } : {}),
    ...(typeof value.anchorDigest === 'string' ? { anchorDigest: value.anchorDigest } : {}),
  };
}
function samePrefix(cursor: Cursor, transcript: QwenTranscript): boolean {
  if (cursor.identity !== transcript.identity || cursor.count > transcript.items.length) return false;
  if (cursor.digest !== '') return cursor.digest === digestItems(transcript.items.slice(0, cursor.count));
  // Incremental cursor: verify anchor prefix + tailWitness/leafUuid consistency.
  if (cursor.anchorCount !== undefined && cursor.anchorDigest !== undefined) {
    if (cursor.anchorCount > transcript.items.length || cursor.anchorDigest !== digestItems(transcript.items.slice(0, cursor.anchorCount))) return false;
  }
  return cursor.size !== undefined && transcript.size >= cursor.size;
}
async function resolveSessionFile(source: QwenSource, sessionId: string, signal: AbortSignal, hintRelativePath?: string): Promise<QwenFile> {
  if (!validSessionId(sessionId)) throw new QwenSourceError('invalid_request', 'Qwen session ID is invalid.');
  if (hintRelativePath) {
    const direct = await resolveQwenFileDirect(source, sessionId, hintRelativePath, signal);
    if (direct) return direct;
  }
  const matches = (await listQwenFiles(source, signal)).filter(file => file.sessionId === sessionId);
  if (!matches.length) throw new QwenSourceError('candidate_not_found', 'Qwen transcript is absent from its available history store.');
  if (matches.length > 1) throw new QwenSourceError('source_invalid', 'Qwen session identity is ambiguous.');
  return matches[0]!;
}
async function readSession(source: QwenSource, sessionId: string, signal: AbortSignal, hintRelativePath?: string): Promise<QwenTranscript> {
  const file = await resolveSessionFile(source, sessionId, signal, hintRelativePath);
  return readQwenTranscript(file, signal);
}
function limitCheck(request: Readonly<{ maxItems: number; maxSerializedBytes: number }>): void {
  if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1 || !Number.isSafeInteger(request.maxSerializedBytes) || request.maxSerializedBytes < 1)
    throw new QwenSourceError('invalid_request', 'Qwen page budgets must be positive integers.');
}
function ensureFits(value: AgentExternalSessionsResult<unknown>, budget: number): void {
  if (!isAgentExternalSessionsResultWithinByteBudget(value, budget)) throw new QwenSourceError('agent_error', 'Qwen transcript item exceeds the caller result budget.');
}
function page(source: QwenSource, transcript: QwenTranscript, request: AgentExternalSessionsPageTranscriptRequest, preParsedCursor?: Cursor | null): AgentExternalSessionsTranscriptPage {
  const cursor = preParsedCursor !== undefined ? preParsedCursor : (request.cursor ? parseCursor(request.cursor, source, request.remoteSessionId) : null);
  if (cursor && !samePrefix(cursor, transcript)) throw new QwenSourceError('source_invalid', 'Qwen transcript changed before paging.');
  const older = request.direction === 'older';
  const count = cursor?.count ?? transcript.items.length;
  const position = cursor?.position ?? (older ? count : 0);
  const items: AgentExternalSessionTranscriptItem[] = [];
  let next = position;

  const placeholderCursor = makeCursor(source, request.remoteSessionId, transcript, transcript.items.length, transcript.items.length, 'A'.repeat(43));
  const envelopeBytes = Buffer.byteLength(JSON.stringify({
    ok: true,
    value: {
      items: [],
      hasMore: true,
      nextCursor: placeholderCursor,
      tailCursor: placeholderCursor,
      ...(transcript.partial ? { truncated: true } : {}),
      ...(transcript.diagnostics ? { diagnostics: transcript.diagnostics } : {}),
    },
  }));
  let itemsBytes = 0;

  while (items.length < request.maxItems && (older ? next > 0 : next < transcript.items.length)) {
    const candidate = transcript.items[older ? next - 1 : next]!;
    const itemBytes = Buffer.byteLength(JSON.stringify(candidate));
    const commaBytes = items.length > 0 ? 1 : 0;
    if (envelopeBytes + itemsBytes + commaBytes + itemBytes > request.maxSerializedBytes) {
      if (items.length === 0) {
        items.push(candidate);
        next += older ? -1 : 1;
        break;
      }
      break;
    }
    items.push(candidate);
    itemsBytes += commaBytes + itemBytes;
    next += older ? -1 : 1;
  }
  if (older) items.reverse();

  const olderPrefixDigest = older
    ? ((cursor && cursor.digest !== '') ? cursor.digest : digestItems(transcript.items.slice(0, count)))
    : undefined;
  const build = (finalNext: number, finalItems: AgentExternalSessionTranscriptItem[]): AgentExternalSessionsTranscriptPage => {
    const hasMore = older ? finalNext > 0 : finalNext < transcript.items.length;
    const prefixCount = older ? count : finalNext;
    const prefixDigest = older ? olderPrefixDigest! : digestItems(transcript.items.slice(0, prefixCount));
    const tailCursor = makeCursor(source, request.remoteSessionId, transcript, prefixCount, prefixCount, prefixDigest);
    const nextCursor = hasMore ? makeCursor(source, request.remoteSessionId, transcript, finalNext, prefixCount, prefixDigest) : null;
    return { items: finalItems, hasMore, nextCursor, tailCursor,
      ...(transcript.partial ? { truncated: true } : {}),
      ...(transcript.diagnostics ? { diagnostics: transcript.diagnostics } : {}) };
  };

  let startOffset = 0;
  let endOffset = items.length;
  let result = build(next, items);
  while (endOffset - startOffset > 1 && !isAgentExternalSessionsResultWithinByteBudget({ ok: true, value: result }, request.maxSerializedBytes)) {
    if (older) { startOffset += 1; next += 1; } else { endOffset -= 1; next -= 1; }
    result = build(next, items.slice(startOffset, endOffset));
  }
  ensureFits({ ok: true, value: result }, request.maxSerializedBytes);
  return result;
}

export function createQwenExternalSessionsContribution(params: Readonly<{ env?: NodeJS.ProcessEnv }> = {}): AgentExternalSessionsContribution {
  const resolve = (source: Parameters<typeof resolveQwenSource>[0]) => resolveQwenSource(source, params.env ?? process.env);
  const run = async <T>(request: AgentExternalSessionsInvocation, action: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> => {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    try {
      const value = await action(); const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
      const result = { ok: true as const, value };
      return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes)
        ? result : createAgentExternalSessionsProducerOverflowFailure('Qwen result exceeds the caller byte budget.');
    } catch (error) {
      const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
      if (error instanceof QwenSourceError) return { ok: false, code: error.code, message: error.message };
      return { ok: false, code: 'agent_error', message: 'Qwen history could not be read.', retryable: true };
    }
  };
  const contribution: AgentExternalSessionsContribution = {
    resolveSource: request => run(request, async () => {
      const source = resolve(request.source);
      if (request.includeAccountingSource === false) return { source: source.source };
      await validateQwenHistoryRoot(source);
      const inventory = await discoverAgentAccountingJsonlSource([join(source.runtimeDir, 'projects')], request.signal);
      return { source: source.source, accountingSource: { rootPath: source.runtimeDir, rootField: 'runtimeDir',
        resourceKey: `qwen:transcripts:${createHash('sha256').update(source.runtimeDir).digest('base64url')}`,
        changeObservation: 'watch_file_changes' as const,
        watchFileChanges: { files: [...inventory.files], topologyDirectories: [source.runtimeDir, ...inventory.topologyDirectories] } } };
    }),
    listCandidates: request => run(request, async () => { limitCheck(request); return listQwenCandidates(resolve(request.source), request); }),
    resolveLinkIdentity: request => run(request, async () => {
      const source = resolve(request.source); await readSession(source, request.remoteSessionId, request.signal);
      return { source: source.source, remoteSessionId: request.remoteSessionId, linkData: {} };
    }),
    resolveLinkedIdentity: request => run(request, async () => {
      const source = resolve(request.source); await readSession(source, request.remoteSessionId, request.signal);
      return { source: source.source, remoteSessionId: request.remoteSessionId, linkData: {} };
    }),
    pageTranscript: request => run(request, async () => {
      limitCheck(request); const source = resolve(request.source);
      const parsedCursor = request.cursor ? parseCursor(request.cursor, source, request.remoteSessionId) : null;
      const transcript = await readSession(source, request.remoteSessionId, request.signal, parsedCursor?.relativePath);
      return page(source, transcript, request, parsedCursor);
    }),
    readAfterTranscript: request => run(request, async () => {
      limitCheck(request); const source = resolve(request.source);
      const cursor = parseCursor(request.cursor, source, request.remoteSessionId);
      let file: QwenFile;
      try { file = await resolveSessionFile(source, request.remoteSessionId, request.signal, cursor.relativePath); }
      catch (error) {
        if (error instanceof QwenSourceError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
        throw error;
      }

      if (cursor.size !== undefined && cursor.mtimeNs !== undefined && cursor.ctimeNs !== undefined
        && cursor.tailWitness !== undefined && cursor.leafUuid !== undefined && cursor.position === cursor.count) {
        const incremental = await readQwenTranscriptIncremental(file, request.signal, {
          identity: cursor.identity,
          size: cursor.size,
          mtimeNs: cursor.mtimeNs,
          ctimeNs: cursor.ctimeNs,
          leafUuid: cursor.leafUuid,
          tailWitness: cursor.tailWitness,
          partial: cursor.partial === true,
        });
        if (incremental.kind === 'already_current') return { outcome: 'already_current' as const };
        if (incremental.kind === 'source_replaced') return { outcome: 'source_replaced' as const };
        if (incremental.kind === 'read_failed') return { outcome: 'read_failed' as const, diagnostics: incremental.diagnostics };
        if (incremental.kind === 'advanced_rows' && incremental.items.length <= request.maxItems) {
          const nextCount = cursor.count + incremental.items.length;
          const nextCursor = encode({
            v: 1,
            source: source.runtimeDir,
            sessionId: request.remoteSessionId,
            identity: incremental.identity,
            count: nextCount,
            digest: '',
            position: nextCount,
            relativePath: file.relativePath,
            size: incremental.size,
            mtimeNs: incremental.mtimeNs,
            ctimeNs: incremental.ctimeNs,
            leafUuid: incremental.leafUuid,
            tailWitness: incremental.tailWitness,
            partial: incremental.partial,
            anchorCount: cursor.anchorCount ?? cursor.count,
            anchorDigest: cursor.anchorDigest ?? cursor.digest,
          });
          const result = {
            outcome: 'advanced' as const,
            items: [...incremental.items],
            nextCursor,
            boundary: incremental.identity,
            hasMore: false,
          };
          if (isAgentExternalSessionsResultWithinByteBudget({ ok: true, value: result }, request.maxSerializedBytes)) {
            return result;
          }
          if (incremental.items.length === 1) {
            throw new QwenSourceError('agent_error', 'Qwen transcript item exceeds the caller result budget.');
          }
        }
      }

      const transcript = await readQwenTranscript(file, request.signal);
      if (!samePrefix(cursor, transcript)) return { outcome: 'source_replaced' as const };
      const diagnostics = transcript.diagnostics;
      if (diagnostics?.length) return { outcome: 'read_failed' as const, diagnostics };
      if (cursor.position === transcript.items.length) return { outcome: 'already_current' as const };
      const next = page(source, transcript, { ...request, direction: 'newer' }, cursor);
      return { outcome: 'advanced' as const, items: next.items, nextCursor: next.tailCursor!, boundary: transcript.identity, hasMore: next.hasMore === true };
    }),
  };
  return Object.freeze(contribution);
}
export const qwenExternalSessionsContribution: AgentExternalSessionsContribution = createQwenExternalSessionsContribution();
