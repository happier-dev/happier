import { resolveAgentIdFromSessionMetadata, resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents';
import {
    ExternalSessionTranscriptPageResponseSchema,
    ExternalSessionTranscriptReadAfterResponseSchema,
    type ExternalSessionTranscriptPageRequest,
    type ExternalSessionTranscriptPageResponse,
    type ExternalSessionTranscriptReadAfterRequest,
    type ExternalSessionTranscriptReadAfterResponse,
} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readExternalSessionLink, type ExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    machineExternalSessionTranscriptPage,
    machineExternalSessionTranscriptReadAfter,
} from '@/sync/ops/machineExternalSessions';
import { sessionRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

const RUNNING_SESSION_SOURCE = Object.freeze({ kind: 'runningSession' });
const links = new WeakMap<object, ExternalSessionLink>();

/**
 * Where a Session's conversation is read when the Home doesn't keep it: on the person's own computer from the
 * computer itself. A shared computer receives the Session identity. The running Agent or the stopped Session's own
 * retained record supplies the transcript address on that computer.
 */
export function readSessionConversationLink(
    state: Parameters<typeof resolveServerScopedMachine>[0], session: Session,
): ExternalSessionLink | null {
    const metadata = readSessionOwnerMetadataView(session);
    const recorded = readExternalSessionLink(metadata);
    if (!metadata || session.currentStorageState !== 'machine_only') return recorded;
    if (recorded) {
        const machine = resolveServerScopedMachine(state, session.serverId, recorded.machineId);
        if (machine && machine.isShared !== true) return recorded;
    }
    const known = links.get(metadata);
    if (known) return known;
    const agentId = recorded?.agentId ?? resolveAgentIdFromSessionMetadata(metadata);
    const machineId = recorded?.machineId ?? metadata.machineId?.trim();
    if (!agentId || !machineId) return null;
    if (!recorded && resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
        && resolveServerScopedMachine(state, session.serverId, machineId)?.isShared !== true) return null;
    const link = { v: 1 as const, agentId, machineId, remoteSessionId: session.id, source: RUNNING_SESSION_SOURCE, linkedAtMs: session.createdAt };
    links.set(metadata, link);
    return link;
}

export function isRunningSessionConversation(link: Pick<ExternalSessionLink, 'source'> | null): boolean {
    return link?.source.kind === RUNNING_SESSION_SOURCE.kind;
}

type ReadOptions = Parameters<typeof machineExternalSessionTranscriptPage>[1];

/** One page of a conversation kept outside the Home, from wherever it can be read. */
export async function readOutsideConversationPage(
    input: ExternalSessionTranscriptPageRequest, options?: ReadOptions,
): Promise<ExternalSessionTranscriptPageResponse> {
    if (!isRunningSessionConversation(input) || options?.retainedSessionTranscript) return await machineExternalSessionTranscriptPage(input, options);
    const { cursor, maxBytes, maxItems } = input;
    return ExternalSessionTranscriptPageResponseSchema.parse(await sessionRpcWithServerScope({
        sessionId: input.remoteSessionId, serverId: options?.serverId, method: RPC_METHODS.TRANSCRIPT_PAGE,
        payload: { sessionId: input.remoteSessionId, cursor, maxBytes: maxBytes ?? 1_000_000, maxItems },
        signal: options?.signal,
    }));
}

export async function readOutsideConversationAfter(
    input: ExternalSessionTranscriptReadAfterRequest, options?: ReadOptions,
): Promise<ExternalSessionTranscriptReadAfterResponse> {
    if (!isRunningSessionConversation(input) || options?.retainedSessionTranscript) return await machineExternalSessionTranscriptReadAfter(input, options);
    const { cursor, maxBytes, maxItems } = input;
    return ExternalSessionTranscriptReadAfterResponseSchema.parse(await sessionRpcWithServerScope({
        sessionId: input.remoteSessionId, serverId: options?.serverId, method: RPC_METHODS.TRANSCRIPT_READ_AFTER,
        payload: { sessionId: input.remoteSessionId, cursor, maxBytes: maxBytes ?? 1_000_000, maxItems },
        signal: options?.signal,
    }));
}
