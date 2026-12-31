import { hasSessionAgentInputAccess, isSessionAccessOwner, isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ResolvedSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { readBackendTargetRefV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { backendTargetKeysMatch } from '@/agents/backendCatalog/backendTargetKeyV2';
import { getProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { createSessionInputFailureError } from '@/components/sessions/pending/pendingMessageVisualState';
import { createUiExecutionRunActionDeps } from '@/sync/ops/actions/executionRunActionDeps';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readExecutionRunProtocolV2Support } from '@happier-dev/protocol/execution/runs/protocolSupport';
import type { DetachedExecutionRunProtocolObservation } from './useDetachedExecutionRunProtocolSupport';
import { t } from '@/text';

import { ensureExecutionRunHostSessionActive } from './ensureExecutionRunHostSessionActive';

type ResumeContext = Parameters<typeof ensureExecutionRunHostSessionActive>[0];

function assertConfiguredAcpTargetsCurrent(
    scope: ServerAccountScopeLifetime['scope'],
    targets: readonly (PersistedBackendTargetRefV2 | null | undefined)[],
): void {
    const configuredTargets = targets.filter((target) => target && (target.kind === 'agent'
        ? target.definitionId && readBackendTargetRefV2(target).configuredBackendId
        : target.configuredBackendId));
    if (configuredTargets.length === 0) return;
    const snapshot = getAcpCatalogSnapshot(scope);
    const refuse = () => { throw Object.assign(new Error(t('common.unavailable')), { code: 'acp_catalog_unavailable' }); };
    if (!snapshot || snapshot.stale || snapshot.catalog.status !== 'ready') return refuse();
    const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: [], acpCatalogSnapshot: snapshot.catalog });
    if (configuredTargets.some((target) => !entries.some((entry) => target && backendTargetKeysMatch(target, entry.backendTarget)))) refuse();
}

export function isExecutionRunSessionProfileReady(session: Session | null, catalog: ProfileCatalogSnapshotV1 | null | undefined): boolean {
    const profileId = session?.metadata?.profileId;
    return typeof profileId !== 'string' || profileId.trim().length === 0
        || (catalog?.status === 'ready' && catalog.source === 'destination');
}

/** The existing launcher admission, shared by its hook and no-invoke host selection. */
export async function admitExecutionRunLaunchTarget(input: Readonly<{
    sessionId: string | null;
    cwd?: string;
    serverId: string | null;
    session: Session | null;
    exactSettings: Settings | null;
    settings: Settings;
    accountLifetime: ServerAccountScopeLifetime | null;
    signal?: AbortSignal;
    machineId: string | null;
    machineTarget?: ResumeContext['machineTarget'];
    machineReachable: boolean;
    /** It sleeps and the resume wakes it. It answers nothing before that, so what it supports is asked afterwards. */
    startsAsleepMachine?: boolean;
    /** Only an explicit detached Start can supply the Machine's wake. */
    wakeDetachedMachine?: () => Promise<void>;
    resumeCapabilityOptions: ResumeContext['resumeCapabilityOptions'];
    defaultBackend: ResolvedSessionActionDefaultBackend | null;
    runBackendTargets?: readonly PersistedBackendTargetRefV2[];
    requirements: Readonly<{ secretReferenceOverlay: boolean; teamCredentialModel: boolean; roleBinding?: boolean }>;
    readinessOperationId: string;
    usesSessionSelection?: boolean;
    detachedProtocolObservation?: DetachedExecutionRunProtocolObservation | null;
}>, executionAuthority?: Parameters<typeof ensureExecutionRunHostSessionActive>[1]) {
    const { session, exactSettings, accountLifetime, machineId, serverId, sessionId, requirements } = input;
    input.signal?.throwIfAborted();
    const detached = sessionId === null;
    const wakesFirst = detached ? input.wakeDetachedMachine !== undefined : input.startsAsleepMachine === true;
    if ((!detached && !session) || !accountLifetime?.isCurrent()
        || (detached && (!machineId || !input.cwd || !input.machineReachable && !wakesFirst))) throw new Error(t('common.unavailable'));
    // The running Session owns its applied Agent, sign-in and preset. Those
    // are not in the recipient's catalogs.
    if (input.usesSessionSelection && session && isSessionAccessRecipient(session.access, session.accessLevel)) {
        if (!hasSessionAgentInputAccess(session)) throw new Error(t('errors.permissionDenied'));
        if (session.active !== true) throw new Error(t('common.unavailable'));
        return;
    }
    if (!exactSettings) throw new Error(t('common.unavailable'));
    const targets = [input.defaultBackend?.backendTarget, ...(input.runBackendTargets ?? [])];
    assertConfiguredAcpTargetsCurrent(accountLifetime.scope, targets);
    if (!isExecutionRunSessionProfileReady(session, getProfileCatalogSnapshot(accountLifetime.scope)?.catalog)) {
        throw new Error(t('common.unavailable'));
    }
    const runScopedAgentBindings = requirements.teamCredentialModel || requirements.roleBinding === true;
    const asksMachine = detached || requirements.secretReferenceOverlay || runScopedAgentBindings;
    const checkMachineSupport = async () => {
        const requirement = {
            detachedScope: detached, startAndWait: false, exactInputResults: false,
            runScopedAgentBindings, secretReferenceOverlay: requirements.secretReferenceOverlay,
        };
        const observed = input.detachedProtocolObservation;
        const capability = detached && !wakesFirst && observed?.machineId === machineId
            && areServerAccountScopesEqual(observed.scope, accountLifetime.scope)
            ? { ...readExecutionRunProtocolV2Support(observed.capability, requirement, input.signal), exactMachineId: observed.machineId }
            : await createUiExecutionRunActionDeps(accountLifetime.scope).executionRunCheckProtocolV2?.(sessionId, requirement,
            { ...(serverId ? { serverId } : {}), ...(machineId ? { targetMachineId: machineId } : {}),
            ...(input.signal ? { signal: input.signal } : {}) });
        if (!capability) throw createSessionInputFailureError('execution_run_target_changed');
        if (capability.ok === false) {
            if (requirements.secretReferenceOverlay && capability.errorCode === 'execution_run_protocol_unsupported') {
                throw createSessionInputFailureError('execution_run_secret_reference_overlay_update_required');
            }
            throw createActionExecuteFailureError(capability);
        }
        if (capability.exactMachineId !== machineId) throw createSessionInputFailureError('execution_run_target_changed');
    };
    if (asksMachine && !wakesFirst) await checkMachineSupport();
    if (detached) {
        if (input.wakeDetachedMachine) {
            await input.wakeDetachedMachine();
            input.signal?.throwIfAborted();
            if (!accountLifetime.isCurrent()) throw new Error(t('common.unavailable'));
            await checkMachineSupport();
        }
        input.signal?.throwIfAborted();
        if (!accountLifetime.isCurrent()) throw new Error(t('common.unavailable'));
        assertConfiguredAcpTargetsCurrent(accountLifetime.scope, targets);
        return;
    }
    if (!session || !sessionId) throw new Error(t('common.unavailable'));
    const active = await ensureExecutionRunHostSessionActive({ sessionId, session,
        machineReachable: input.machineReachable || wakesFirst, startsAsleepMachine: wakesFirst, resumeCapabilityOptions: input.resumeCapabilityOptions,
        sessionActionDefaultBackend: input.defaultBackend, agentId: input.defaultBackend?.defaultAgentId ?? null,
        settings: input.settings, serverId, accountLifetime,
        signal: input.signal,
        ...(input.machineTarget ? { machineTarget: input.machineTarget } : {}),
        readinessOperationId: input.readinessOperationId,
        ...(asksMachine && machineId ? { expectedMachineId: machineId } : {}) },
    isSessionAccessOwner(session.access, session.accessLevel) ? executionAuthority : undefined);
    input.signal?.throwIfAborted();
    if (!active.ok) {
        if ('refusal' in active) {
            const refusal = readActionFailureEnvelope({
                ...active.refusal, ok: false, errorCode: active.refusal.rpcErrorCode ?? active.refusal.errorCode,
            });
            if (refusal) throw createActionExecuteFailureError(refusal);
            throw new Error(active.refusal.errorMessage || t('session.resumeFailed'));
        }
        throw new Error(active.reason === 'machine_offline'
            ? t('session.machineOfflineCannotResume') : 'error' in active ? active.error : t('session.resumeFailed'));
    }
    if (asksMachine && wakesFirst) await checkMachineSupport();
    if (!accountLifetime.isCurrent()) throw new Error(t('common.unavailable'));
    assertConfiguredAcpTargetsCurrent(accountLifetime.scope, targets);
    if (!isExecutionRunSessionProfileReady(session, getProfileCatalogSnapshot(accountLifetime.scope)?.catalog)) {
        throw new Error(t('common.unavailable'));
    }
}
