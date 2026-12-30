import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import {
  createExternalSessionCandidateArrayByteCounter,
  createExternalSessionCandidateMetadataMatcher,
  pageExternalSessionCandidatesByActivity,
  parseExternalSessionActivityPosition,
  type ExternalSessionActivityPosition,
} from '@happier-dev/plugin-sdk/sessions/external';
import { basename } from 'node:path';
import { stat } from 'node:fs/promises';
import { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield, prefilterExternalSessionContentPaths, searchExternalSessionContent } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { ExternalSessionContentSearchPageProgress } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult } from '@happier-dev/plugin-sdk/sessions/external';
import { CodeBuddySourceError, discoverCodeBuddyFiles, isRecord, resolveCodeBuddySource } from './source.js';
import { readCodeBuddyTranscriptWindow, readCodeBuddyMetadata } from './transcript.js';
import type { CodeBuddyTranscriptPreparation } from './transcript.js';

const METADATA_BATCH_SIZE = 16;

type SearchCursor = { v: 1; root: string; query: string; target: string; after: string; partial?: boolean; file?: string; progress?: ExternalSessionContentSearchPageProgress; preparation?: string };
const encode = (value: SearchCursor | { root: string; activity: ExternalSessionActivityPosition }) => Buffer.from(JSON.stringify(value)).toString('base64url');
function parseCursor(raw: string): unknown {
  try { return JSON.parse(Buffer.from(raw, 'base64url').toString()); }
  catch { throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy candidate cursor.'); }
}
function decode(raw: string): SearchCursor {
  const value = parseCursor(raw);
  if (!isRecord(value) || value.v !== 1 || typeof value.root !== 'string' || typeof value.query !== 'string' || typeof value.target !== 'string' || typeof value.after !== 'string'
    || (value.file !== undefined && typeof value.file !== 'string') || (value.partial !== undefined && typeof value.partial !== 'boolean')
    || (value.preparation !== undefined && typeof value.preparation !== 'string')) throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy search cursor.');
  let progress: ExternalSessionContentSearchPageProgress | undefined;
  if (value.progress !== undefined) {
    const p = value.progress;
    if (!isRecord(p) || typeof p.complete !== 'boolean' || typeof p.itemCount !== 'number' || !Number.isSafeInteger(p.itemCount) || p.itemCount < 0
      || (p.cursor !== undefined && typeof p.cursor !== 'string')) throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy search progress.');
    let match: ExternalSessionContentSearchPageProgress['match'] = null;
    if (p.match !== null) {
      const m = p.match;
      if (!isRecord(m) || typeof m.id !== 'string' || typeof m.distanceFromEnd !== 'number' || !Number.isSafeInteger(m.distanceFromEnd) || m.distanceFromEnd < 1 || m.distanceFromEnd > p.itemCount
        || (m.cursor !== undefined && typeof m.cursor !== 'string')) throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy search match.');
      match = { id: m.id, distanceFromEnd: m.distanceFromEnd, ...(typeof m.cursor === 'string' ? { cursor: m.cursor } : {}) };
    }
    progress = { complete: p.complete, itemCount: p.itemCount, match, ...(typeof p.cursor === 'string' ? { cursor: p.cursor } : {}) };
  }
  return { v: 1, root: value.root, query: value.query, target: value.target, after: value.after, ...(value.partial === true ? { partial: true } : {}), ...(typeof value.file === 'string' ? { file: value.file } : {}), ...(progress ? { progress } : {}), ...(typeof value.preparation === 'string' ? { preparation: value.preparation } : {}) };
}
function visibleText(item: Awaited<ReturnType<typeof readCodeBuddyTranscriptWindow>>['records'][number]['item']): string | null {
  const content: unknown = item.raw.content;
  if (item.id.endsWith(':unsupported')) return null;
  if (isRecord(content) && content.type === 'text' && typeof content.text === 'string') return content.text;
  if (isRecord(content) && content.type === 'acp' && isRecord(content.data)) {
    if (typeof content.data.message === 'string') return content.data.message;
    if (typeof content.data.output === 'string') return content.data.output;
  }
  return null;
}

async function browseCodeBuddyCandidates(root: string, files: readonly string[], request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsListCandidatesResult> {
  const cursor = request.cursor ? parseCursor(request.cursor) : undefined;
  const after = isRecord(cursor) && cursor.root === root ? parseExternalSessionActivityPosition(cursor.activity) : null;
  if (request.cursor && !after) throw new CodeBuddySourceError('invalid_request', 'CodeBuddy cursor does not match this source and query.');
  const entries = (await mapWithConcurrency(files, METADATA_BATCH_SIZE, async file => {
    const info = await stat(file).catch((error: unknown) => {
      if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
      throw error;
    });
    return info?.isFile()
      ? { file, size: info.size, updatedAtMs: Math.max(0, Math.trunc(info.mtimeMs)), remoteSessionId: basename(file, '.jsonl') }
      : null;
  }, { signal: request.signal })).filter(entry => entry !== null);
  const nextCursor = (activity: ExternalSessionActivityPosition | null) => activity ? encode({ root, activity }) : null;
  const candidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
    candidate => Buffer.byteLength(JSON.stringify(candidate)),
  );
  const page = await pageExternalSessionCandidatesByActivity({
    entries, after, limit: request.maxItems, signal: request.signal,
    readRows: rows => mapWithConcurrency(rows, METADATA_BATCH_SIZE, async ({ file, size, remoteSessionId, updatedAtMs }) => {
      const { title, cwd } = await readCodeBuddyMetadata(file, request.signal, size);
      return { remoteSessionId, updatedAtMs, linkData: { sessionFile: file },
        ...(title ? { title } : {}), ...(cwd ? { cwd } : {}) };
    }, { signal: request.signal }),
    fitsAppend: (candidates, proposed, next) => {
      const envelope = { ok: true, value: { candidates: [], nextCursor: nextCursor(next) } };
      return Buffer.byteLength(JSON.stringify(envelope)) + candidateBytes(candidates, proposed) <= request.maxSerializedBytes;
    },
  });
  return { candidates: page.candidates, nextCursor: nextCursor(page.next) };
}

export async function listCodeBuddyCandidates(request: AgentExternalSessionsListCandidatesRequest, env: NodeJS.ProcessEnv): Promise<AgentExternalSessionsListCandidatesResult> {
  const resolved = await resolveCodeBuddySource(request.source, env).catch((error: unknown) => {
    if (request.logFacts && error instanceof CodeBuddySourceError && error.code === 'source_unavailable') return null;
    throw error;
  });
  if (!resolved) return { candidates: [], nextCursor: null };
  const query = request.searchTerm ?? '';
  const target = request.logFacts ? 'localHistory' : request.searchTarget ?? 'metadata';
  const files = (await discoverCodeBuddyFiles(resolved.root, request.signal)).files;
  if (target === 'metadata' && !query.trim()) return browseCodeBuddyCandidates(resolved.root, files, request);
  const prior = request.cursor ? decode(request.cursor) : null;
  if (prior && (prior.root !== resolved.root || prior.query !== query || prior.target !== target)) throw new CodeBuddySourceError('invalid_request', 'CodeBuddy cursor does not match this source and query.');
  const candidates: AgentExternalSessionCandidate[] = [];
  const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });
  let after = prior?.after ?? '';
  let partial = prior?.partial ?? false;
  let nextCursor: string | null = null;
  let bytes = 0;
  const remaining = files.filter(file => file > after);

  if (target !== 'content') {
    const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query, 'invariant', 'space-separated');
    for (let batchStart = 0; batchStart < remaining.length; batchStart += METADATA_BATCH_SIZE) {
      request.signal.throwIfAborted();
      try { control.checkWork(); } catch (error) {
        if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
        nextCursor = encode({ v: 1, root: resolved.root, query, target, after, partial });
        partial = true;
        break;
      }
      const batch = remaining.slice(batchStart, batchStart + METADATA_BATCH_SIZE);
      const batchData = await Promise.all(batch.map(async file => {
        const info = await stat(file).catch((error: unknown) => {
          if (request.logFacts && isRecord(error) && error.code === 'ENOENT') return null;
          throw error;
        });
        if (!info) return { file, info, meta: null };
        const meta = request.logFacts ? null : await readCodeBuddyMetadata(file, request.signal, info.size);
        return { file, info, meta };
      }));
      let reachedLimit = false;
      for (let i = 0; i < batchData.length; i += 1) {
        const { file, info, meta } = batchData[i]!;
        if (!info) {
          after = file;
          continue;
        }
        const candidate: AgentExternalSessionCandidate = {
          remoteSessionId: basename(file, '.jsonl'),
          updatedAtMs: Math.max(0, Math.trunc(info.mtimeMs)),
          linkData: { sessionFile: file },
          ...(request.logFacts ? { logFacts: { primaryPath: file, sizeBytes: info.size } } : {}),
          ...(meta?.title ? { title: meta.title } : {}),
          ...(meta?.cwd ? { cwd: meta.cwd } : {}),
        };
        if (!matchesMetadata(candidate.title ?? '', candidate.remoteSessionId)) {
          after = file;
          continue;
        }
        const size = Buffer.byteLength(JSON.stringify(candidate));
        if (candidates.length > 0 && bytes + size > request.maxSerializedBytes) {
          nextCursor = encode({ v: 1, root: resolved.root, query, target, after, partial });
          reachedLimit = true;
          break;
        }
        if (size > request.maxSerializedBytes) throw new CodeBuddySourceError('invalid_request', 'CodeBuddy candidate exceeds the supplied result allowance.');
        candidates.push(candidate);
        bytes += size;
        after = file;
        if (candidates.length >= request.maxItems) {
          if (batchStart + i + 1 < remaining.length) {
            nextCursor = encode({ v: 1, root: resolved.root, query, target, after, partial });
          }
          reachedLimit = true;
          break;
        }
      }
      if (reachedLimit) break;
    }
    return { candidates, nextCursor };
  }

  let admitted: ReadonlySet<string> | null = null;
  if (query && request.ripgrep && remaining.length > 0) {
    admitted = await prefilterExternalSessionContentPaths({ query, paths: remaining, ripgrep: request.ripgrep, signal: request.signal });
    if (admitted !== null) {
      const remainingSet = new Set(remaining);
      for (const path of admitted) {
        if (!remainingSet.has(path)) { admitted = null; break; }
      }
    }
  }

  for (let index = 0; index < remaining.length; index += 1) {
    const file = remaining[index]!;
    if (admitted !== null && prior?.file !== file && !admitted.has(file)) { after = file; continue; }
    const progress: ExternalSessionContentSearchPageProgress = prior?.file === file && prior.progress ? { ...prior.progress } : { complete: false, itemCount: 0, match: null };
    const preparation: CodeBuddyTranscriptPreparation = { cursor: prior?.file === file ? prior.preparation : undefined };
    const continuation = () => encode({ v: 1, root: resolved.root, query, target, after, partial, file, progress, ...(preparation.cursor ? { preparation: preparation.cursor } : {}) });
    const info = await stat(file);
    let candidate: AgentExternalSessionCandidate = { remoteSessionId: basename(file, '.jsonl'), updatedAtMs: Math.max(0, Math.trunc(info.mtimeMs)), linkData: { sessionFile: file } };
    try {
      control.checkWork();
      const result = await searchExternalSessionContent({ query, control, pageProgress: progress,
        // The helper owns decoding/matching; rg is only an optional prefilter.
        decode: async (matchText, cursor) => {
          // The outer maxItems counts Sessions, not native messages. Native
          // batches use the containing byte allowance, so a one-hit query
          // does not reread/hash a whole source for every individual row.
          const page = await readCodeBuddyTranscriptWindow({ file, cursor, maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: request.maxSerializedBytes,
            signal: request.signal, preparation, control });
          delete preparation.cursor;
          partial ||= page.tornTail || page.incompleteChain || page.records.some(record => record.partial) || page.sourceDiagnostics.length > 0;
          candidate = { ...candidate, ...(page.title ? { title: page.title } : {}), ...(page.cwd ? { cwd: page.cwd } : {}) };
          return { records: page.records.map(({ item }) => { const text = visibleText(item); const snippet = text === null ? null : matchText(text); return { id: item.id, ...(snippet === null ? {} : { snippet }) }; }), partial: false, nextCursor: page.nextCursor };
        } });
      partial ||= result.partial;
      if (!result.match) { after = file; continue; }
      candidate = { ...candidate, match: result.match };
    } catch (error) {
      if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
      nextCursor = continuation(); partial = true; break;
    }
    const size = Buffer.byteLength(JSON.stringify(candidate));
    if (candidates.length > 0 && bytes + size > request.maxSerializedBytes) { nextCursor = continuation(); break; }
    if (size > request.maxSerializedBytes) throw new CodeBuddySourceError('invalid_request', 'CodeBuddy candidate exceeds the supplied result allowance.');
    candidates.push(candidate); bytes += size; after = file;
    if (candidates.length >= request.maxItems) { if (index + 1 < remaining.length) nextCursor = encode({ v: 1, root: resolved.root, query, target, after, partial }); break; }
  }
  return { candidates, nextCursor, contentCoverage: partial || nextCursor ? 'partial' : 'complete' };
}
