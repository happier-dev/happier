import type { AgentState, Metadata } from '@/api/types';
import type { SessionEventMessage } from '@/api/session/sessionMessageTypes';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';
import { writeSessionStateFieldWithMetadataPort } from '@/agent/runtime/state/writeSessionStateFieldWithMetadataPort';
import {
    hostSubagentStore,
    type HostSubagentActor,
    type HostSubagentStore,
} from '@/session/subagents/hostSubagentStore';
import type {
    HostTerminalControlProjection,
    HostTerminalProjectionService,
    HostTerminalProviderSessionProjection,
    HostTerminalSubagentProjection,
} from './contract';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import type { SubagentStatusV1 } from '@happier-dev/protocol';

type TerminalProjectionSession = Readonly<{
    sessionId: string;
    enqueueSessionEventCommitted: (
        event: SessionEventMessage,
        id?: string,
        options?: Readonly<{ awaitDelivery?: boolean }>,
    ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
    updateMetadata: (updater: (metadata: Metadata) => Metadata) => Promise<void> | void;
    updateAgentState: (updater: (state: AgentState) => AgentState) => Promise<void> | void;
    canWriteOwnerMetadata?: () => boolean;
    hasOwnerMetadataAuthority?: () => boolean;
}>;

type CreateTerminalRuntimeProjectionHostServiceParams = Readonly<{
    session: TerminalProjectionSession;
    isAwaitingSessionBirth?: () => boolean;
    /** A protected runner's owner facts go to its daemon, which seals them with the person's key. */
    publishOwnerRuntimeFacts?: PublishSessionOwnerRuntimeFacts;
    subagents?: HostSubagentStore;
    subagentActor?: HostSubagentActor;
    logPrefix?: string;
}>;

function normalizeText(value: string | null | undefined): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeCompletionStatus(
    status: SubagentStatusV1 | undefined,
): Extract<SubagentStatusV1, 'completed' | 'failed' | 'aborted'> {
    if (status === 'failed' || status === 'aborted') {
        return status;
    }
    return 'completed';
}

async function publishSwitchEvent(
    session: TerminalProjectionSession,
    projection: HostTerminalControlProjection,
    pendingBirth: boolean,
): Promise<Readonly<{ persisted: boolean; delivered: boolean }> | null> {
    if (projection.localControl === 'unsupported') return null;
    if (projection.target !== 'local' && projection.target !== 'remote') {
        return null;
    }
    const event = { type: 'switch', mode: projection.target } as const;
    // Persist the initial switch even when the Home cannot yet receive it.
    return pendingBirth
        ? await session.enqueueSessionEventCommitted(event, undefined, { awaitDelivery: false })
        : await session.enqueueSessionEventCommitted(event);
}

function publishAgentControlState(
    session: TerminalProjectionSession,
    projection: HostTerminalControlProjection,
    logPrefix: string,
): void | Promise<void> {
    if (projection.target !== 'local' && projection.target !== 'remote') {
        return;
    }
    if (projection.localControl === 'unsupported') {
        return session.updateAgentState((current) => {
            const { localControl: _previousControl, ...retainedState } = current;
            return { ...retainedState, controlledByUser: false };
        });
    }
    updateAgentStateBestEffort(
        session,
        (current) => ({
            ...current,
            controlledByUser: projection.target === 'local',
        }),
        logPrefix,
        projection.reason ?? 'terminal_runtime_control_projection',
    );
}

async function publishProviderSessionId(
    session: TerminalProjectionSession,
    projection: HostTerminalProviderSessionProjection,
    publishOwnerRuntimeFacts: PublishSessionOwnerRuntimeFacts | undefined,
): Promise<boolean> {
    // The Agent minted this id; Happier stores it and hands it straight back.
    // Presence is the only judgement made here -- the bytes are identity.
    const providerSessionId = readNonBlankOpaqueIdentifier(projection.providerSessionId);
    const metadataKey = normalizeText(projection.metadataKey);
    if (!providerSessionId || !metadataKey) {
        return false;
    }
    let published = true;
    await writeSessionOwnerRuntimeFacts({
        session: { canWriteOwnerMetadata: () => session.canWriteOwnerMetadata?.() !== false,
            hasOwnerMetadataAuthority: () => session.hasOwnerMetadataAuthority?.() !== false },
        facts: { nativeResumeIdentity: { providerSessionId } },
        writeLocally: async () => {
            published = await writeSessionStateFieldWithMetadataPort<'identity.providerSessionId', Metadata>({
                sessionId: session.sessionId,
                fieldId: 'identity.providerSessionId',
                value: {
                    metadataKey,
                    value: providerSessionId,
                },
                updateMetadata: (updater) => session.updateMetadata(updater),
                reason: 'reconciliation',
                metadataReason: 'terminal_runtime_provider_session_projection',
            });
        },
        publishToDaemon: publishOwnerRuntimeFacts,
    });
    return published;
}

async function publishSubagentStarted(
    params: Readonly<{
        parentSessionId: string;
        subagents: HostSubagentStore;
        actor: HostSubagentActor;
        projection: HostTerminalSubagentProjection;
    }>,
): Promise<void> {
    const subagentId = normalizeText(params.projection.subagentId);
    if (!subagentId) {
        return;
    }
    const label = normalizeText(params.projection.label)
        ?? normalizeText(params.projection.role)
        ?? subagentId;
    const projectionAgentId = normalizeText(params.projection.agentId);
    const agentKind = normalizeText(params.projection.agentKind);
    const sidechainId = normalizeText(params.projection.sidechainId) ?? subagentId;

    await params.subagents.upsert({
        actor: params.actor,
        input: {
            id: subagentId,
            parentSessionId: params.parentSessionId,
            origin: 'agent',
            kind: 'native',
            status: params.projection.status ?? 'running',
            ...(projectionAgentId
                ? {
                    agentRef: {
                        agentId: projectionAgentId,
                        ...(agentKind ? { agentKind } : {}),
                    },
                }
                : {}),
            transcript: {
                parentSessionId: params.parentSessionId,
                sidechainId,
            },
            label,
            display: { label },
            ...(params.projection.metadata ? { agentMetadata: params.projection.metadata } : {}),
        },
    });
}

export function createTerminalRuntimeProjectionHostService(
    params: CreateTerminalRuntimeProjectionHostServiceParams,
): HostTerminalProjectionService {
    const subagents = params.subagents ?? hostSubagentStore;
    const actor = params.subagentActor ?? Object.freeze({ kind: 'host' as const });
    const logPrefix = params.logPrefix ?? '[terminal-runtime]';

    return Object.freeze({
        publishControlState: async (projection) => {
            let admission: Awaited<ReturnType<typeof publishSwitchEvent>>;
            try {
                admission = await publishSwitchEvent(params.session, projection, params.isAwaitingSessionBirth?.() === true);
            } catch (error) {
                await publishAgentControlState(params.session, projection, logPrefix);
                throw error;
            }
            await publishAgentControlState(params.session, projection, logPrefix);
            if (admission && !admission.persisted) {
                throw new Error('Terminal switch transcript event was not durably admitted');
            }
        },
        publishProviderSessionId: async (projection) => await publishProviderSessionId(params.session, projection, params.publishOwnerRuntimeFacts),
        publishSubagentStarted: async (projection) => {
            await publishSubagentStarted({
                parentSessionId: params.session.sessionId,
                subagents,
                actor,
                projection,
            });
        },
        publishSubagentCompleted: async (projection) => {
            const subagentId = normalizeText(projection.subagentId);
            if (!subagentId) {
                return;
            }
            const existing = await subagents.get({
                parentSessionId: params.session.sessionId,
                id: subagentId,
            });
            if (!existing) {
                await publishSubagentStarted({
                    parentSessionId: params.session.sessionId,
                    subagents,
                    actor,
                    projection: {
                        ...projection,
                        status: 'running',
                    },
                });
            }
            await subagents.complete({
                actor,
                id: subagentId,
                parentSessionId: params.session.sessionId,
                status: normalizeCompletionStatus(projection.status),
                ...(projection.lifecycleDetail ? { lifecycleDetail: projection.lifecycleDetail } : {}),
            });
        },
    });
}
