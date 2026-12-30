import {
  fetchTranscriptSemanticPage,
  type FetchTranscriptRawPage,
} from '@/session/services/transcript/fetchTranscriptSemanticPage';
import type { SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';

import {
  normalizeMemoryContentPolicy,
  shouldSkipAssistantAcpPayload,
  storedTranscriptRolesForPolicy,
  transcriptRolesForPolicy,
  type MemoryContentPolicy,
} from './contentPolicy';
import { mapSemanticTranscriptItemToMemoryIndexable } from './extractIndexableItem';
import type { MemoryIndexableTranscriptItem } from './indexableItem';

export type FetchMemorySemanticTranscriptPageResult = Readonly<{
  items: readonly MemoryIndexableTranscriptItem[];
  nextCursor: string | null;
  hasMore: boolean;
  diagnostics: Readonly<{
    rawRowsScanned: number;
    pagesFetched: number;
    scanLimitReached: boolean;
    payloadTruncations: number;
    semanticRowsFound: number;
  }>;
}>;

export async function fetchMemorySemanticTranscriptPage(params: Readonly<{
  token: string;
  sessionId: string;
  contentContext: SessionStoredContentCryptoContext;
  limit: number;
  rawPageLimit: number;
  maxRawRowsToScan: number;
  direction: 'before' | 'after';
  beforeSeq?: number;
  afterSeq?: number;
  scope?: 'main' | 'sidechain' | 'all';
  sidechainId?: string | null;
  contentPolicy?: MemoryContentPolicy | null;
  includeAssistantAcpMessage?: boolean;
  rollbackRanges?: readonly SessionRollbackRangeV1[];
  fetchPage?: FetchTranscriptRawPage;
  signal?: AbortSignal;
}>): Promise<FetchMemorySemanticTranscriptPageResult> {
  const policy = normalizeMemoryContentPolicy(params.contentPolicy);
  const serverRoles = storedTranscriptRolesForPolicy(policy);
  const page = await fetchTranscriptSemanticPage({
    token: params.token,
    sessionId: params.sessionId,
    contentContext: params.contentContext,
    limit: serverRoles.length > 0 ? params.limit : 0,
    rawPageLimit: params.rawPageLimit,
    maxRawRowsToScan: params.maxRawRowsToScan,
    direction: params.direction,
    ...(params.direction === 'before' && typeof params.beforeSeq === 'number' ? { cursor: String(params.beforeSeq) } : {}),
    ...(params.direction === 'after' && typeof params.afterSeq === 'number' ? { cursor: String(params.afterSeq) } : {}),
    scope: params.scope ?? 'main',
    ...(params.sidechainId ? { sidechainId: params.sidechainId } : {}),
    serverRoles,
    mode: 'transcript',
    transcriptRoles: transcriptRolesForPolicy(policy),
    includeReasoning: policy.includeReasoning,
    ...(params.includeAssistantAcpMessage === false ? {
      includeDecryptedMessage: (decrypted: unknown) => {
        const content = decrypted && typeof decrypted === 'object' && 'content' in decrypted ? decrypted.content : undefined;
        return !shouldSkipAssistantAcpPayload(content, false);
      },
    } : {}),
    rollbackRanges: params.rollbackRanges,
    includeTools: policy.includeToolSummaries || policy.includeToolOutputs,
    ...(policy.includeToolOutputs ? { includeToolOutput: true } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.fetchPage ? { fetchPage: params.fetchPage } : {}),
  });
  const items = page.items
    .map((item) => mapSemanticTranscriptItemToMemoryIndexable({
      sessionId: params.sessionId,
      item,
      contentPolicy: policy,
    }))
    .filter((item): item is MemoryIndexableTranscriptItem => item !== null);

  return {
    items,
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
    diagnostics: {
      ...page.diagnostics,
      semanticRowsFound: items.length,
    },
  };
}
