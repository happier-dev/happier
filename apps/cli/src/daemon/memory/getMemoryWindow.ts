import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import type { MemoryExternalSnippetV1, MemoryExternalTranscriptSourceV1, MemoryWindowV1 } from '@happier-dev/protocol';
import type { AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';

import type { StoredCredentials } from '@/persistence';
import {
  openSessionReadEncryptionContext,
  resolveSessionStoredContentEncryptionMode,
} from '@/session/transport/encryption/sessionEncryptionContext';
import {
  extractMemoryIndexableTranscriptItem,
} from './transcript/extractIndexableItem';
import { normalizeMemoryContentPolicy, type MemoryContentPolicy } from './transcript/contentPolicy';
import { externalMemoryStorageId, extractExternalMemoryTranscriptItems } from './externalTranscriptIndex';
import type { DeepIndexDbHandle } from './deepIndex/deepIndexDb';

import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import type { FetchEncryptedTranscriptMessagesPageResult } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { configuration } from '@/configuration';

type ExternalMemoryWindowRequest = Readonly<{
  source: MemoryExternalTranscriptSourceV1;
  sourceItemId: string;
  cursor?: string;
  paddingMessages: number;
  contentPolicy?: MemoryContentPolicy | null;
  signal?: AbortSignal;
  db?: Pick<DeepIndexDbHandle, 'getExternalSourceItemCursor'>;
  fetchExternalTranscriptPage: (request: Readonly<{ source: MemoryExternalTranscriptSourceV1; cursor?: string }>,
    signal?: AbortSignal) => Promise<AgentExternalSessionsTranscriptPage | null>;
}>;

async function getExternalMemoryWindow(params: ExternalMemoryWindowRequest): Promise<MemoryWindowV1> {
  params.signal?.throwIfAborted();
  const maxMessages = configuration.memoryMaxTranscriptWindowMessages;
  const padding = Math.min(Math.max(0, Math.trunc(params.paddingMessages)), maxMessages - 1);
  const contentPolicy = normalizeMemoryContentPolicy(params.contentPolicy);
  let cursor = params.cursor ?? params.db?.getExternalSourceItemCursor({
    sessionId: externalMemoryStorageId(params.source), sourceItemId: params.sourceItemId, paddingMessages: padding,
  });
  let indexedStart = params.cursor === undefined && cursor !== undefined;
  let recoverNewerPadding = params.cursor !== undefined;
  let newerContext: MemoryExternalSnippetV1[] = [];
  let before: MemoryExternalSnippetV1[] = [];
  let target: MemoryExternalSnippetV1 | undefined;
  let after: MemoryExternalSnippetV1[] = [];
  while (true) {
    params.signal?.throwIfAborted();
    const page = await params.fetchExternalTranscriptPage({ source: params.source, ...(cursor ? { cursor } : {}) }, params.signal);
    params.signal?.throwIfAborted();
    if (indexedStart) {
      indexedStart = false;
      // An index locator can predate a native rewrite. Let the reader reject
      // it, then use the ordinary head scan; explicit caller cursors retain
      // their existing discontinuity behavior.
      if (!page || (page.items.length === 0 && page.truncated === true && !page.nextCursor)) {
        cursor = undefined;
        continue;
      }
    }
    if (!page) break;
    const extractItem = (rawItem: (typeof page.items)[number]): MemoryExternalSnippetV1 | null => {
      const extracted = extractExternalMemoryTranscriptItems([rawItem], contentPolicy)[0];
      if (!extracted) return null;
      // `extractExternalMemoryTranscriptItems` already redacts and trims `extracted.text`.
      return {
        source: params.source,
        sourceItemId: extracted.sourceItemId,
        ...(cursor ? { cursor } : {}),
        createdAtMs: extracted.createdAtMs,
        text: `${extracted.role === 'user' ? 'User' : 'Assistant'}: ${extracted.text}`,
      };
    };
    if (target) {
      // Readers page older history but return each page in transcript order.
      // Extract only the trailing `padding - before.length` indexable items needed.
      const needed = padding - before.length;
      if (needed > 0) {
        const older: MemoryExternalSnippetV1[] = [];
        for (let i = page.items.length - 1; i >= 0 && older.length < needed; i -= 1) {
          const snippet = extractItem(page.items[i]!);
          if (snippet) older.push(snippet);
        }
        if (older.length > 0) {
          older.reverse();
          before = [...older, ...before];
        }
      }
    } else {
      let targetRawIndex = -1;
      let targetSnippet: MemoryExternalSnippetV1 | undefined;
      for (let i = 0; i < page.items.length; i += 1) {
        const rawItem = page.items[i]!;
        if (rawItem.id !== params.sourceItemId) continue;
        const snippet = extractItem(rawItem);
        if (snippet) {
          targetRawIndex = i;
          targetSnippet = snippet;
          break;
        }
      }
      if (targetSnippet !== undefined && targetRawIndex >= 0) {
        target = targetSnippet;
        const beforePage: MemoryExternalSnippetV1[] = [];
        for (let i = targetRawIndex - 1; i >= 0 && beforePage.length < padding; i -= 1) {
          const snippet = extractItem(page.items[i]!);
          if (snippet) beforePage.push(snippet);
        }
        beforePage.reverse();
        before = beforePage;
        const afterPage: MemoryExternalSnippetV1[] = [];
        for (let i = targetRawIndex + 1; i < page.items.length && afterPage.length < padding; i += 1) {
          const snippet = extractItem(page.items[i]!);
          if (snippet) afterPage.push(snippet);
        }
        after = afterPage.length >= padding
          ? afterPage
          : [...afterPage, ...newerContext].slice(0, padding);
      } else if (padding > 0) {
        const nextNewer: MemoryExternalSnippetV1[] = [];
        for (let i = 0; i < page.items.length && nextNewer.length < padding; i += 1) {
          const snippet = extractItem(page.items[i]!);
          if (snippet) nextNewer.push(snippet);
        }
        // This page is closer to the target than the context already collected.
        newerContext = [...nextNewer, ...newerContext.slice(0, padding - nextNewer.length)];
      } else {
        newerContext = [];
      }
    }
    if (target && after.length < padding && recoverNewerPadding) {
      // An explicit older-page locator may end at the target. Validate that
      // locator first, then use the same indexed-neighbor/head traversal as an
      // implicit window to recover its missing newer context.
      recoverNewerPadding = false;
      const neighbor = params.db?.getExternalSourceItemCursor({
        sessionId: externalMemoryStorageId(params.source), sourceItemId: params.sourceItemId, paddingMessages: padding,
      });
      cursor = neighbor === cursor ? undefined : neighbor;
      indexedStart = cursor !== undefined;
      newerContext = []; before = []; target = undefined; after = [];
      continue;
    }
    if (target && before.length >= padding) break;
    if (page.hasMore === false && page.truncated !== true) break;
    const next = page.nextCursor;
    if (!next) {
      if (page.hasMore === true || page.truncated === true) throw new Error('memory_external_transcript_cursor_missing');
      break;
    }
    cursor = next;
  }
  return { v: 1, snippets: [], citations: [], externalSnippets: target
    ? [...before, target, ...after.slice(0, Math.max(0, maxMessages - before.length - 1))] : [] };
}

type SessionMemoryWindowRequest = Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  seqFrom: number;
  seqTo: number;
  paddingMessages: number;
  contentPolicy?: MemoryContentPolicy | null;
  signal?: AbortSignal;
  deps?: Readonly<{
    fetchSessionById: typeof fetchSessionById;
    fetchEncryptedTranscriptMessagesPage?: (args: Readonly<{
      token: string;
      sessionId: string;
      limit: number;
      afterSeq?: number;
      scope?: 'main' | 'sidechain' | 'all';
      signal?: AbortSignal;
    }>) => Promise<FetchEncryptedTranscriptMessagesPageResult>;
  }>;
}>;

export async function getMemoryWindow(params: SessionMemoryWindowRequest | ExternalMemoryWindowRequest): Promise<MemoryWindowV1> {
  if ('source' in params) return await getExternalMemoryWindow(params);
  const fetchSession = params.deps?.fetchSessionById ?? fetchSessionById;
  const fetchPage = params.deps?.fetchEncryptedTranscriptMessagesPage ?? fetchEncryptedTranscriptMessagesPage;

  const sessionId = String(params.sessionId ?? '').trim();
  const seqFrom = Math.max(0, Math.trunc(params.seqFrom));
  const seqTo = Math.max(0, Math.trunc(params.seqTo));
  const padding = Math.max(0, Math.trunc(params.paddingMessages));

  const paddedFrom = Math.max(0, seqFrom - padding);
  const paddedTo = seqTo + padding;
  const maxMessages = configuration.memoryMaxTranscriptWindowMessages;
  const requestedMessages = paddedTo >= paddedFrom ? paddedTo - paddedFrom + 1 : 0;

  const effectiveFrom = paddedFrom;
  const effectiveTo = requestedMessages > maxMessages ? Math.max(effectiveFrom, effectiveFrom + maxMessages - 1) : paddedTo;

  params.signal?.throwIfAborted();
  const rawSession = await fetchSession({ reason: 'memory-change', projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, token: params.credentials.token, sessionId, ...(params.signal ? { signal: params.signal } : {}) });
  params.signal?.throwIfAborted();
  if (!rawSession) {
    return {
      v: 1,
      snippets: [],
      citations: [{ sessionId, seqFrom, seqTo }],
    };
  }

  const encryptionMode = resolveSessionStoredContentEncryptionMode(rawSession, false, { credentials: params.credentials });
  const ctx = encryptionMode === 'e2ee' ? await openSessionReadEncryptionContext(params.credentials, rawSession) : null;
  params.signal?.throwIfAborted();
  if (encryptionMode === 'e2ee' && !ctx) {
    throw Object.assign(new Error('Session encryption material is unavailable'), {
      code: 'encryption_material_unavailable',
    });
  }
  const page = await fetchPage({
    token: params.credentials.token,
    sessionId,
    afterSeq: Math.max(0, effectiveFrom - 1),
    limit: Math.max(1, effectiveTo - effectiveFrom + 1),
    scope: 'main',
    ...(params.signal ? { signal: params.signal } : {}),
  });
  params.signal?.throwIfAborted();
  const rows = page.messages.filter((row) => {
    const seq = typeof row.seq === 'number' && Number.isFinite(row.seq) ? Math.trunc(row.seq) : null;
    return seq !== null && seq >= effectiveFrom && seq <= effectiveTo;
  });
  const lines: string[] = [];
  const itemCreatedAtMs: number[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const item = extractMemoryIndexableTranscriptItem({
      sessionId,
      row,
      index,
      ctx,
      contentPolicy: params.contentPolicy,
    });
    if (!item) continue;
    const prefix = item.role === 'user' ? 'User' : 'Assistant';
    lines.push(`${prefix}: ${redactBugReportSensitiveText(item.text).trim()}`);
    itemCreatedAtMs.push(item.createdAtMs);
  }

  const createdAtFromMs = itemCreatedAtMs.length > 0 ? itemCreatedAtMs[0]! : 0;
  const createdAtToMs = itemCreatedAtMs.length > 0 ? itemCreatedAtMs[itemCreatedAtMs.length - 1]! : 0;
  const text = lines.join('\n');

  return {
    v: 1,
    snippets: text
      ? [
          {
            sessionId,
            seqFrom: effectiveFrom,
            seqTo: effectiveTo,
            createdAtFromMs,
            createdAtToMs,
            text,
          },
        ]
      : [],
    citations: [{ sessionId, seqFrom, seqTo }],
  };
}
