import {
    isRpcMethodNotAvailableError,
    isRpcMethodNotFoundError,
    type RpcErrorCarrier,
} from '@happier-dev/protocol/rpcErrors';
import { isSessionMachineNotSharedV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { LazyActionAccountContext } from './actions/actionAccountContext';
import {
    resolveDisplayIdentityForSessionFromState,
    resolveDisplayMachineTargetForSessionFromState,
    resolveDisplayMachineIdForSessionFromState,
    resolveDisplayPathForSessionFromState,
    resolveMachineControlTargetForSessionFromState,
    resolveMachineTargetForSessionFromState,
    resolveMachineTerminalTargetForSessionFromState,
    type SessionDisplayIdentity,
    type ExactSessionMachineTargetIdentity,
    type SessionMachineTargetIdentity,
    type SessionMachineControlTarget,
    type SessionMachineTarget,
    type SessionMachineTargetState,
    type SessionTargetMetadataLike,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
export { INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR } from '@/sync/runtime/sessionMachineRpcErrorCodes';

export function readMachineTargetForSession(
    session: SessionMachineTargetIdentity,
): SessionMachineTarget | null {
    return resolveMachineTargetForSessionFromState(storage.getState() as SessionMachineTargetState, session);
}

export function readMachineControlTargetForSession(
    session: SessionMachineTargetIdentity,
): SessionMachineControlTarget | null {
    return resolveMachineControlTargetForSessionFromState(storage.getState() as SessionMachineTargetState, session);
}

/** The Machine Home names to a guest it is shared with. */
export function readSharedSessionMachineId(session: Pick<Session, 'serverId' | 'computerMachineBinding'> | null | undefined): string | null {
    const binding = session?.computerMachineBinding;
    return binding && areServerProfileIdentifiersEquivalent(binding.homeId, session.serverId) ? binding.machineId : null;
}

/** Plugin projection needs only the Session's Machine, even when Home withholds the folder. */
export function resolveSessionPluginMachineIdFromState(
    state: SessionMachineTargetState & Parameters<typeof selectHomeQualifiedSession>[0],
    { sessionId, serverId }: { sessionId: string; serverId: string | null },
): string | null {
    const session = selectHomeQualifiedSession(state, sessionId, serverId, getActiveServerSnapshot().serverId);
    return readSharedSessionMachineId(session)
        ?? resolveMachineTerminalTargetForSessionFromState({ state, sessionId, serverId })?.machineId
        ?? null;
}

/** The Machine a message for this Session is handed to. */
export function resolveSessionMessageMachineId(
    session: Parameters<typeof readSessionOwnerMetadataView>[0] & Pick<Session, 'serverId' | 'computerMachineBinding'>, target: SessionMachineControlTarget | null,
): string | null {
    const known = target?.machineId ?? readSharedSessionMachineId(session);
    if (known) return known;
    // The person can't know a folder that another person's Machine makes for their Session; a message needs only the Machine.
    const metadata = readSessionOwnerMetadataView(session);
    return metadata?.sessionDirectoryV1 && !metadata.path ? resolveSessionMachineId(metadata) : null;
}

/** Whether the Home withholds the Session's Machine from this viewer, so nothing there can take their message. */
export function isSessionMachineNotSharedWithViewer(
    session: Pick<Session, 'access' | 'accessLevel' | 'runtimePlacement'>, machineId: string | null,
): boolean {
    return session.runtimePlacement?.kind !== 'home' && isSessionMachineNotSharedV1({
        role: isSessionAccessRecipient(session.access, session.accessLevel) ? 'recipient' : 'owner', machineId });
}

type SessionAuthorityReader = typeof import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority').readSessionSnapshotForAuthority;

/** Resolve an operation's target from the exact Home Session detail. Turn history is a separate demand. */
export async function readMachineControlTargetForSessionAuthority(
    input: Pick<Parameters<SessionAuthorityReader>[0], 'authority' | 'sessionId' | 'signal' | 'isCurrent'>,
): Promise<Readonly<{
    session: Awaited<ReturnType<SessionAuthorityReader>>['session'];
    target: SessionMachineControlTarget | null;
}>> {
    const { readSessionSnapshotForAuthority } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority');
    const { session } = await readSessionSnapshotForAuthority({ ...input, includeTurns: false });
    return { session, target: resolveMachineControlTargetForSessionFromState({
        ...storage.getState(), sessions: { [input.sessionId]: session }, sessionListRowsByServerId: {},
    }, { ...input.authority.scope, sessionId: input.sessionId }) };
}

/** Read the Session's control target under the captured Action Account. */
export async function readAccountSessionControlTarget(account: LazyActionAccountContext, sessionId: string, signal?: AbortSignal) {
    const result = await runWithServerRequestAuthorityForServerAccountScope({
        scope: account.accountLifetime.scope, activeRequest: account.request,
    }, authority => readMachineControlTargetForSessionAuthority({
        authority, sessionId, signal, isCurrent: account.accountLifetime.isCurrent,
    }));
    account.assertCurrent();
    throwIfAborted(signal);
    return result;
}

export function readDisplayMachineIdForSession(input: Readonly<{
    serverId?: string | null;
    sessionId?: string | null;
    metadata?: SessionTargetMetadataLike;
}>): string {
    return resolveDisplayMachineIdForSessionFromState({
        state: storage.getState() as SessionMachineTargetState,
        sessionId: input.sessionId,
        serverId: input.serverId,
        metadata: input.metadata,
    });
}

export function readDisplayMachineTargetForSession(input: Readonly<{
    serverId?: string | null;
    sessionId?: string | null;
    metadata?: SessionTargetMetadataLike;
}>): { machineId: string; basePath: string } | null {
    return resolveDisplayMachineTargetForSessionFromState({
        state: storage.getState() as SessionMachineTargetState,
        sessionId: input.sessionId,
        serverId: input.serverId,
        metadata: input.metadata,
    });
}

export function readDisplayPathForSession(input: Readonly<{
    serverId?: string | null;
    sessionId?: string | null;
    metadata?: SessionTargetMetadataLike;
}>): string {
    return resolveDisplayPathForSessionFromState({
        state: storage.getState() as SessionMachineTargetState,
        sessionId: input.sessionId,
        serverId: input.serverId,
        metadata: input.metadata,
    });
}

export function readDisplayIdentityForSession(input: Readonly<{
    serverId?: string | null;
    sessionId?: string | null;
    metadata?: SessionTargetMetadataLike;
    preferProvidedMetadata?: boolean;
}>): SessionDisplayIdentity {
    return resolveDisplayIdentityForSessionFromState({
        state: storage.getState() as SessionMachineTargetState,
        sessionId: input.sessionId,
        serverId: input.serverId,
        metadata: input.metadata,
        ...(input.preferProvidedMetadata === true ? { preferProvidedMetadata: true } : {}),
    });
}

export function shouldFallbackFromMachineRpc(error: unknown): boolean {
    if (error instanceof Error && typeof error.message === 'string') {
        if (error.message.includes('Machine encryption not found')) return true;
        if (error.message.includes('Socket not connected')) return true;
        if (error.message.includes('Scoped RPC socket connection timeout')) return true;
        if (error.message.includes('Scoped RPC socket connection failed')) return true;
    }

    if (error && typeof error === 'object') {
        const rpcError: RpcErrorCarrier = {
            rpcErrorCode:
                typeof (error as { rpcErrorCode?: unknown }).rpcErrorCode === 'string'
                    ? (error as { rpcErrorCode: string }).rpcErrorCode
                    : undefined,
            message:
                typeof (error as { message?: unknown }).message === 'string'
                    ? (error as { message: string }).message
                    : undefined,
        };
    return isRpcMethodNotAvailableError(rpcError)
        || isRpcMethodNotFoundError(rpcError);
    }

    return false;
}

export {
    resolveDisplayIdentityForSessionFromState,
    resolveDisplayMachineTargetForSessionFromState,
    resolveDisplayMachineIdForSessionFromState,
    resolveDisplayPathForSessionFromState,
    resolveMachineControlTargetForSessionFromState,
    resolveMachineTargetForSessionFromState,
};
export type { SessionMachineTargetIdentity, ExactSessionMachineTargetIdentity, SessionDisplayIdentity, SessionMachineControlTarget, SessionMachineTarget, SessionMachineTargetState };
