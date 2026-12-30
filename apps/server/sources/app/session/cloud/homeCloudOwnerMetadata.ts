import { projectSessionRuntimeModes } from '@happier-dev/agent-session-host/sessionControlsMetadata';
import type { AgentSessionModesSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { getAgentResumeConfig, type BundledAgentId } from '@happier-dev/agents';
import { writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { PluginError } from '@happier-dev/plugin-sdk';
import {
    clearSessionExplicitStopV1FromMetadata,
    recordSessionStopHoldV1,
    type SessionExplicitStopV1,
} from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    resolveSessionOwnerMetadataModeV1,
    SESSION_METADATA_LAYOUT_VERSION_V1,
    StoredSessionSharedMetadataV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionTurnProgressV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';

import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { parsePersistedSessionOwnerMetadataEnvelopeV1 } from '@/app/session/metadata/sessionOwnerMetadataPersistence';
import { readRetainedCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { publishSessionCurrentViewUpdates } from '@/app/session/metadata/publishSessionCurrentViewUpdates';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';
import {
    toEnvelopeTupleCurrentViewSource,
    updateAdmittedSessionMetadataEnvelopeTuple,
} from '@/app/session/sessionWriteService';
import { db } from '@/storage/db';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';

/** Read the metadata tuple only for an already admitted Session owner or publisher. */
export async function readAdmittedHomeCloudOwnerMetadata(params: Readonly<{
    sessionId: string;
    ownerAccountId: string;
}>) {
    const row = await db.session.findUnique({
        where: { id: params.sessionId, accountId: params.ownerAccountId },
        select: withSessionContentSelect({
            id: true, accountId: true, runtimeMachineTarget: true, encryptionMode: true,
            account: { select: { encryptionMode: true } },
            metadataLayoutVersion: true, ownerMetadata: true, publisherGeneration: true, active: true, latestTurnId: true, latestTurnStatus: true,
            metadata: true, metadataVersion: true, agentState: true, agentStateVersion: true,
        }),
    }).then(decodeSessionStoredContent);
    if (!row) throw new PluginError({ code: 'session_access_session_not_found', effectAttempted: false });
    const ownerMode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
    const placement = readRetainedCommittedSessionInputMachineTarget(row);
    if (ownerMode.status !== 'ready' || row.encryptionMode !== 'plain' || !placement || !('kind' in placement)) {
        throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
    }
    const envelope = parsePersistedSessionOwnerMetadataEnvelopeV1({
        ...row, accountMode: resolveSessionOwnerMetadataModeV1({ accountMode: ownerMode.mode,
            sessionMode: row.encryptionMode, runtimePlacement: placement }),
    });
    if (envelope?.t !== 'plain') {
        throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
    }
    let shared: unknown;
    try {
        shared = JSON.parse(row.metadata);
    } catch {
        throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
    }
    const sharedMetadata = StoredSessionSharedMetadataV1Schema.safeParse(shared);
    if (!sharedMetadata.success) {
        throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
    }
    return {
        ownerEnvelope: envelope,
        accountEncryptionMode: ownerMode.mode,
        publisherGeneration: row.publisherGeneration,
        active: row.active,
        hasTurn: row.latestTurnId !== null,
        runningTurnId: row.latestTurnStatus === 'in_progress' ? row.latestTurnId : null,
        placement,
        admittedSharedMetadata: sharedMetadata.data,
        sharedMetadata: { ciphertext: row.metadata, expectedVersion: row.metadataVersion },
        agentState: { ciphertext: row.agentState, expectedVersion: row.agentStateVersion },
    };
}

type OwnerMetadataTuple = Awaited<ReturnType<typeof readAdmittedHomeCloudOwnerMetadata>>;
type HomeCloudAgentState = Record<string, unknown> & { capabilities?: object | null };

async function commitHomeCloudMetadata(
    publisher: HomeSessionPublisherAuthority,
    current: OwnerMetadataTuple,
    next: Pick<OwnerMetadataTuple, 'ownerEnvelope' | 'agentState'> & Partial<Pick<OwnerMetadataTuple, 'sharedMetadata'>>,
): Promise<void> {
    const { sessionId } = publisher;
    const committed = await updateAdmittedSessionMetadataEnvelopeTuple({
        mode: 'owner', actorUserId: publisher.accountId, sessionId,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        expectedOwnerMetadata: current.ownerEnvelope, ownerMetadata: next.ownerEnvelope,
        sharedMetadata: next.sharedMetadata ?? current.sharedMetadata, agentState: next.agentState,
    }, { publishCurrentView: true }, undefined, { homePublisher: publisher });
    if (!committed.ok) throw new PluginError({ code: committed.error, effectAttempted: false });
    if (committed.recipientCursors.length === 0) return;
    void publishSessionAfterCommit(sessionId, 'Runtime metadata', async () => {
        await publishSessionCurrentViewUpdates({
            sessionId, recipientCursors: committed.recipientCursors, source: toEnvelopeTupleCurrentViewSource(committed),
        });
    });
}

function readPlainAgentState(value: string | null): HomeCloudAgentState {
    if (value === null) return {};
    try {
        const raw: unknown = JSON.parse(value);
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const { capabilities, ...fields } = raw as Record<string, unknown>;
            if (capabilities === null || (capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities))) {
                return { ...fields, capabilities };
            }
            if (capabilities === undefined) return fields;
        }
    } catch { /* Corrupt content is refused at the same owner boundary. */ }
    throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
}

/** Provider identity and AgentState share the publisher's ordinary Layout 1 tuple writer. */
export function bindHomeCloudMetadataPublication(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    agentId: BundledAgentId;
    reportPublicationFailure(error: unknown): void;
}>) {
    const { publisher, agentId, reportPublicationFailure } = params;
    let tail: Promise<void> = Promise.resolve();
    const update = (operation: (current: OwnerMetadataTuple) => Promise<void>): Promise<void> => {
        const result = tail.then(async () => {
            const current = await readAdmittedHomeCloudOwnerMetadata({
                sessionId: publisher.sessionId, ownerAccountId: publisher.accountId,
            });
            await operation(current);
        });
        tail = result.catch(() => undefined);
        return result;
    };
    const updateRuntime = (revise: (runtime: NonNullable<OwnerMetadataTuple['ownerEnvelope']['v']['runtime']>) =>
        NonNullable<OwnerMetadataTuple['ownerEnvelope']['v']['runtime']>): Promise<void> => update(async current => {
        const runtime = current.ownerEnvelope.v.runtime ?? {};
        const next = revise(runtime);
        if (next === runtime) return;
        await commitHomeCloudMetadata(publisher, current, {
            ownerEnvelope: createPlainSessionOwnerMetadataEnvelopeV1({ ...current.ownerEnvelope.v, runtime: next }),
            agentState: current.agentState,
        });
    });
    return {
        replaceBrokerStartOperation(previousOperationId: string, operationId: string, expiresAt: number) {
            return updateRuntime(runtime => {
                if (runtime.cloudBrokerStartOperationId === operationId) return runtime;
                if (runtime.cloudBrokerStartOperationId !== previousOperationId) {
                    throw new PluginError({ code: 'broker_operation_unavailable', effectAttempted: false });
                }
                const launch = runtime.cloudBrokerStartLaunchV1;
                return { ...runtime, cloudBrokerStartOperationId: operationId,
                    ...(launch ? { cloudBrokerStartLaunchV1: { ...launch, expiresAt } } : {}) };
            });
        },
        publishModeObservation(snapshot: AgentSessionModesSnapshot) {
            if (snapshot.modes === null && !snapshot.currentModeId) return;
            void updateRuntime(runtime => {
                const sessionModesV2 = projectSessionRuntimeModes({ agentId, snapshot, previous: runtime.sessionModesV2 });
                return !sessionModesV2 || sessionModesV2 === runtime.sessionModesV2 ? runtime : { ...runtime, sessionModesV2 };
            }).catch(reportPublicationFailure);
        },
        recordStopHold: (stop: SessionExplicitStopV1) => updateRuntime(runtime => recordSessionStopHoldV1(runtime, stop)),
        clearStopHold: (requestId: string) => updateRuntime(runtime => clearSessionExplicitStopV1FromMetadata(runtime, requestId)),
        recordProviderStopAccepted(turnId: string): Promise<void> {
            const writeAcceptance = () => updateRuntime(runtime =>
                runtime.cloudStopAcceptedTurnId === turnId ? runtime : { ...runtime, cloudStopAcceptedTurnId: turnId });
            return writeAcceptance().catch((error: unknown) => {
                if (!(error instanceof PluginError) || error.code !== 'version-mismatch') throw error;
                return writeAcceptance();
            }).catch(reportPublicationFailure);
        },
        publishProviderSessionId(providerSessionId: string) {
            return update(async current => {
                const nativeSession = current.ownerEnvelope.v.nativeSession;
                if (!nativeSession?.runtimeDescriptorV1) {
                    throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
                }
                const vendorIdField = getAgentResumeConfig(agentId).vendorResumeIdField;
                const nextNative = writeProviderSessionIdSessionState(nativeSession, {
                    metadataKey: vendorIdField ?? null, value: providerSessionId,
                });
                await commitHomeCloudMetadata(publisher, current, {
                    ownerEnvelope: createPlainSessionOwnerMetadataEnvelopeV1({
                        ...current.ownerEnvelope.v, nativeSession: nextNative,
                    }),
                    agentState: current.agentState,
                });
            });
        },
        /** Presentation only: what the running Turn waits for, beside the state a computer publishes for its own Turns. */
        publishTurnProgressBestEffort(progress: SessionTurnProgressV1 | null): Promise<void> {
            return update(async current => {
                const { sessionTurnProgressV1: published, ...shared } = JSON.parse(current.sharedMetadata.ciphertext) as Record<string, unknown>;
                if (!progress && published === undefined) return;
                await commitHomeCloudMetadata(publisher, current, {
                    ownerEnvelope: current.ownerEnvelope, agentState: current.agentState,
                    sharedMetadata: { ...current.sharedMetadata,
                        ciphertext: JSON.stringify(progress ? { ...shared, sessionTurnProgressV1: progress } : shared) },
                });
            }).catch(reportPublicationFailure);
        },
        updateAgentStateBestEffort(updater: (state: HomeCloudAgentState) => HomeCloudAgentState): Promise<void> {
            return update(async current => {
                const state = readPlainAgentState(current.agentState.ciphertext);
                const next = updater(state);
                if (next === state) return;
                await commitHomeCloudMetadata(publisher, current, {
                    ownerEnvelope: current.ownerEnvelope,
                    agentState: { ...current.agentState, ciphertext: JSON.stringify(next) },
                });
            }).catch(reportPublicationFailure);
        },
    };
}
