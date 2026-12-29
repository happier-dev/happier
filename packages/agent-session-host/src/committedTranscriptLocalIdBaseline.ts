import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import { resolveToolEnvelopeMeta } from '@happier-dev/protocol/tools/v2';
import { isAsyncSubAgentLaunchToolResult } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import { readStreamedTranscriptSourceMessageId } from './streamedTranscriptSourceMessageId.js';

import type { CommittedHolderReplayStream } from './streamedTranscriptWriter/holderReplayCoverage.js';

export type ObserveCommittedTranscriptMeta = (meta: unknown, seq?: unknown, openStream?: CommittedHolderReplayStream) => void;

export type CommittedTranscriptLocalIdBaseline = Readonly<{
  localIds: Set<string>;
  complete: boolean;
}>;

const committedLocalIdsBySession = new WeakMap<object, Set<string>>();
const readCurrentSessionByStandIn = new WeakMap<object, () => object>();

/** Live projection and follow retain the same custody identities for the Session lifetime. */
export function getSessionCommittedTranscriptLocalIds(session: object): Set<string> {
  const readCurrentSession = readCurrentSessionByStandIn.get(session);
  if (readCurrentSession) return getSessionCommittedTranscriptLocalIds(readCurrentSession());
  let localIds = committedLocalIdsBySession.get(session);
  if (!localIds) {
    localIds = new Set<string>();
    committedLocalIdsBySession.set(session, localIds);
  }
  return localIds;
}

/** An object that stands in for the current Session keeps no identities of its own: that Session's client reads them from Home. */
export function followCurrentSessionCommittedTranscriptLocalIds(standIn: object, readCurrentSession: () => object): void {
  readCurrentSessionByStandIn.set(standIn, readCurrentSession);
}

/** A new Run transcript target writes through its parent Session's durable identity owner. */
export function shareSessionCommittedTranscriptLocalIds(target: object, session: object): void {
  committedLocalIdsBySession.set(target, getSessionCommittedTranscriptLocalIds(session));
}

type CommittedToolLaunch = Readonly<{ createdAt: number; toolCallId?: string; sidechainId?: string }>;

export const UNANSWERED_TOOL_RESULT_ERROR = 'The turn ended before a tool result was received. The operation may have taken effect.';

export function readCommittedToolLaunch(body: unknown, sourceCreatedAt: number | undefined): CommittedToolLaunch | undefined {
  if (sourceCreatedAt === undefined || !body || typeof body !== 'object' || !('type' in body) || body.type !== 'tool-result'
    || !('output' in body)) return undefined;
  if (isAsyncSubAgentLaunchToolResult(body.output)) return { createdAt: sourceCreatedAt };
  if (!('callId' in body) || typeof body.callId !== 'string' || !body.output || typeof body.output !== 'object') return undefined;
  const launch = { createdAt: sourceCreatedAt, toolCallId: body.callId,
    ...('sidechainId' in body && typeof body.sidechainId === 'string' ? { sidechainId: body.sidechainId } : {}) };
  const output = body.output;
  if ('isError' in body && body.isError === true && 'error' in output && output.error === UNANSWERED_TOOL_RESULT_ERROR) return launch;

  const producer = resolveToolEnvelopeMeta(output);
  if (producer?.v !== 3 || producer.protocol !== 'native'
    || resolveBundledAgentIdFromContributionIdentity(producer.agent) !== 'opencode') return undefined;
  if ('isError' in body && body.isError === true && 'errorCode' in output && output.errorCode === 'opencode_background_shell_restarted') return launch;

  // OpenCode 2 stores a completed shell tool result while the command itself is still running.
  const metadata = 'metadata' in output ? output.metadata : undefined;
  if (producer.rawToolName === 'shell' && metadata && typeof metadata === 'object'
    && 'status' in metadata && metadata.status === 'running'
    && 'shellID' in metadata && typeof metadata.shellID === 'string' && metadata.shellID.startsWith('sh_')) return launch;
  return undefined;
}

const launchesByLocalIds = new WeakMap<Set<string>, Map<string, CommittedToolLaunch>>();

/** Result rows that can receive a later answer, with the creation time a revision has to keep. */
export function getCommittedLaunchCreationTimes(localIds: Set<string>): Map<string, CommittedToolLaunch> {
  let launches = launchesByLocalIds.get(localIds);
  if (!launches) {
    launches = new Map();
    launchesByLocalIds.set(localIds, launches);
  }
  return launches;
}

type TranscriptLocalIdBaselinePage = Readonly<{
  messages: readonly Readonly<{
    seq?: unknown;
    localId?: unknown;
    meta?: unknown;
    openStream?: CommittedHolderReplayStream;
    /** The identity under which this stored row's source would replay it. */
    replayLocalId?: string;
    /** Set when this row records a background launch or a provisional result. */
    launch?: CommittedToolLaunch;
  }>[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
}>;

export async function loadCommittedTranscriptLocalIdBaseline(params: Readonly<{
  localIds?: Set<string>;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  observeCommittedMeta?: ObserveCommittedTranscriptMeta;
  fetchPage(input: Readonly<{
    limit: number;
    beforeSeq?: number;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>): Promise<TranscriptLocalIdBaselinePage>;
}>): Promise<CommittedTranscriptLocalIdBaseline> {
  const localIds = params.localIds ?? new Set<string>();
  let beforeSeq: number | undefined;
  let complete = true;

  // Completeness belongs to the containing follow admission, not a total-row
  // cutoff. Keep only identities and discard each transport page after reading.
  for (;;) {
    params.signal?.throwIfAborted();
    const page = await params.fetchPage({
      limit: 500,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
      ...(params.signal === undefined ? {} : { signal: params.signal }),
      ...(params.deadlineAtMs === undefined
        ? {}
        : { deadlineAtMs: params.deadlineAtMs }),
    });
    for (const row of page.messages) {
      params.observeCommittedMeta?.(row.meta, row.seq, row.openStream);
      if (row.replayLocalId) localIds.add(row.replayLocalId);
      if (typeof row.localId === 'string' && row.localId.trim().length > 0) {
        localIds.add(row.localId);
        if (row.launch) getCommittedLaunchCreationTimes(localIds).set(row.localId, row.launch);
        else launchesByLocalIds.get(localIds)?.delete(row.localId);
        const sourceMessageId = readStreamedTranscriptSourceMessageId(row.localId, row.meta);
        if (sourceMessageId) localIds.add(sourceMessageId);
      }
    }
    if (!page.hasMore) break;
    if (
      page.messages.length === 0
      || page.nextBeforeSeq === null
      || (beforeSeq !== undefined && page.nextBeforeSeq >= beforeSeq)
    ) {
      complete = false;
      break;
    }
    beforeSeq = page.nextBeforeSeq;
  }

  return Object.freeze({
    localIds,
    complete,
  });
}
