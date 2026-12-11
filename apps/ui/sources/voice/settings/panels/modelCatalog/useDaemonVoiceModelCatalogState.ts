import * as React from 'react';

import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import { getModelPackCatalogEntry, resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { VOICE_ADVANCED_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import {
    captureActiveServerAccountScopeCurrentness,
    captureActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';
import {
    getMachineContributionRegistryProjectionRevision,
    subscribeMachineContributionRegistryProjectionInvalidation,
} from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { createVoiceModelCancellationCommand } from '@/voice/settings/voiceModelCancellation';
import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import { t } from '@/text';
import {
    DaemonVoiceInferenceClient,
    type DaemonVoiceInferenceModelMachineScope,
} from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import {
    createDaemonVoiceModelCatalogObservation,
    getDaemonVoiceModelCatalogObservation,
    readDaemonVoiceModelCatalogFailure,
    type DaemonVoiceModelCatalogObservationState,
    type DaemonVoiceModelCatalogErrorCode,
} from './daemonVoiceModelCatalogObservation';
import { buildModelCatalogRowsForKind } from './buildModelCatalogRows';
import { invokeDaemonModelPackOperation } from './invokeDaemonModelPackOperation';
export type { DaemonVoiceModelCatalogErrorCode } from './daemonVoiceModelCatalogObservation';

/** The current row for one pack on the shown target, from the same observation the screen renders. */
function findTargetModelCatalogRow(snapshot: DaemonVoiceModelCatalogObservationState, packId: string) {
    const canonical = resolveCanonicalModelPackId(packId);
    const statusByPackId = new Map(snapshot.statuses.map(status => [resolveCanonicalModelPackId(status.packId), status]));
    const kind = statusByPackId.get(canonical)?.kind ?? getModelPackCatalogEntry(canonical)?.kind;
    return kind ? buildModelCatalogRowsForKind(kind, statusByPackId, null, snapshot.errorCode !== null, null)
        .find(row => row.packId === canonical) ?? null : null;
}

export type DaemonVoiceModelCatalogState = Readonly<{
    /** Per-pack daemon status snapshots, keyed-by-pack-id in the consumer. */
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    errorCode: DaemonVoiceModelCatalogErrorCode;
    message?: DaemonVoiceModelCatalogObservationState['message'];
    failureCause?: DaemonVoiceModelCatalogObservationState['failureCause'];
    loading: boolean;
    /** Pack id of an in-flight install/remove action, or null when idle. */
    actionPackId: string | null;
    /** Last failed mutation, scoped to its pack so healthy rows stay usable. */
    actionError: Readonly<{
        packId: string;
        operation: 'install' | 'remove';
        errorCode: Exclude<DaemonVoiceModelCatalogErrorCode, null>;
        message?: string;
        failureCause?: DaemonVoiceModelCatalogObservationState['failureCause'];
    }> | null;
}>;

type DaemonVoiceModelCatalogClient = Pick<DaemonVoiceInferenceClient, 'getModelsStatus'>;

type CatalogActionState = Pick<DaemonVoiceModelCatalogState, 'actionPackId' | 'actionError'>;

/**
 * Merge the effective selected-host discovery list with explicit status for
 * every canonical catalog pack, then expose per-pack install/remove actions.
 * This drives the whole grouped STT/TTS list and preserves external discovered
 * packs without hiding never-installed built-ins. The shared observation
 * refreshes progress for installing packs while there is visible demand.
 */
export function useDaemonVoiceModelCatalogState(params?: Readonly<{
    enabled?: boolean;
    client?: DaemonVoiceModelCatalogClient;
    /** Re-fetch when the canonical execution-machine identity changes. */
    refreshKey?: unknown;
    /**
     * Who admits install and remove. Voice pages admit through their Settings Action on the
     * Voice execution Machine; the Local models screen admits on the Machine it shows through
     * the same shared model-pack owner, never changing Voice's Machine.
     */
    mutationOwner?: 'voiceSettings' | 'target';
}>): Readonly<{
    state: DaemonVoiceModelCatalogState;
    refresh: () => Promise<void>;
    install: (packId: string) => Promise<void>;
    remove: (packId: string) => Promise<void>;
    cancel: () => void;
}> {
    const providedClient = params?.client;
    const mutationOwner = params?.mutationOwner ?? 'voiceSettings';
    const daemonInferenceEnabled = useFeatureEnabled('voice.daemonInference', { scopeKind: 'runtime' });
    const settingsScope = useAccountSettingsScope();
    const actions = useMountedActionExecution(settingsScope);
    const capturedAccount = captureActiveServerAccountScopeLifetime();
    const account = capturedAccount && areServerAccountScopesEqual(settingsScope, capturedAccount.scope)
        ? capturedAccount : null;
    const selectedMachineId = useVoiceExecutionMachineId();
    const shownMachineId = typeof params?.refreshKey === 'string' ? params.refreshKey.trim() : '';
    // A target-owned screen addresses only the Machine it shows, never Voice's as a fallback.
    const machineId = mutationOwner === 'target' ? shownMachineId || null : shownMachineId || selectedMachineId;
    const targetClient = React.useMemo(() => mutationOwner === 'target' && machineId
        ? new DaemonVoiceInferenceClient({ resolveVoiceHomeDaemonMachineId: () => machineId }) : null,
    [machineId, mutationOwner]);
    const enabled = params?.enabled !== false && (mutationOwner !== 'target' || machineId !== null);
    const client = React.useMemo<DaemonVoiceModelCatalogClient>(
        () => providedClient ?? targetClient ?? new DaemonVoiceInferenceClient(),
        [providedClient, targetClient],
    );
    const serverId = account?.scope.serverId ?? settingsScope?.serverId ?? null;
    const subscribeRevision = React.useCallback((listener: () => void) => machineId
        ? subscribeMachineContributionRegistryProjectionInvalidation({ machineId, serverId }, listener)
        : () => {}, [machineId, serverId]);
    const readRevision = React.useCallback(() => machineId
        ? getMachineContributionRegistryProjectionRevision({ machineId, serverId }) : 0, [machineId, serverId]);
    const revision = React.useSyncExternalStore(subscribeRevision, readRevision, readRevision);
    const observation = React.useMemo(() => account && machineId && !providedClient
        ? getDaemonVoiceModelCatalogObservation(account, machineId, revision)
        : createDaemonVoiceModelCatalogObservation({ account, machineId, revision }),
    [account, machineId, revision, providedClient]);
    const observed = React.useSyncExternalStore(observation.subscribe, observation.getSnapshot, observation.getSnapshot);
    const machineScope = React.useMemo<DaemonVoiceInferenceModelMachineScope | undefined>(() => {
        return machineId ? { machineId } : undefined;
    }, [machineId]);
    const [actionState, setActionState] = React.useState<CatalogActionState>({ actionPackId: null, actionError: null });
    const state = React.useMemo<DaemonVoiceModelCatalogState>(() => ({
        ...observed, ...actionState,
    }), [observed, actionState]);
    const refreshSequenceRef = React.useRef(0);
    const nextActionTokenRef = React.useRef(0);
    const activeActionTokenRef = React.useRef<number | null>(null);
    const activeActionAbortControllerRef = React.useRef<AbortController | null>(null);
    const actionScopeGenerationRef = React.useRef(0);
    const enabledRef = React.useRef(enabled);
    const readLifetimeRef = React.useRef<AbortController | null>(null);
    const [cancellationCommand, setCancellationCommand] = React.useState<ReturnType<typeof createVoiceModelCancellationCommand>>(null);
    useCurrentUiContextMountedCommand(cancellationCommand, t('common.cancel'));

    const refreshCatalog = React.useCallback(async (requireNewObservation = false) => {
        const sequence = ++refreshSequenceRef.current;
        if (!enabledRef.current) {
            setActionState({ actionPackId: null, actionError: null });
            return;
        }
        try {
            const signal = readLifetimeRef.current?.signal;
            if (!signal || signal.aborted) return;
            const statuses = await observation.read({ client, requireNewObservation, signal });
            if (!statuses) return;
            if (refreshSequenceRef.current !== sequence) return;
            setActionState((current) => {
                const failedStatus = current.actionError
                    ? statuses.find((status) => status.packId === current.actionError?.packId)
                    : null;
                const actionNowSucceeded = current.actionError?.operation === 'install'
                    ? failedStatus?.installState === 'installed'
                    : current.actionError?.operation === 'remove'
                        ? failedStatus?.installState === 'not_installed'
                        : false;
                return actionNowSucceeded ? { ...current, actionError: null } : current;
            });
        } catch {
            // The shared observation retains the typed read failure.
        }
    }, [client, enabled, observation]);
    const refresh = React.useCallback(() => refreshCatalog(true), [refreshCatalog]);

    React.useEffect(() => {
        // Enabling Account policy makes its cached refusal recoverable. Refresh
        // discovery once; an admitted install keeps its existing lifetime.
        if (enabled && daemonInferenceEnabled && observation.getSnapshot().errorCode === 'feature_disabled') {
            void refreshCatalog(true);
        }
    }, [enabled, daemonInferenceEnabled, observation, refreshCatalog]);

    React.useEffect(() => account?.onRetire(observation.invalidate).dispose, [account, observation]);

    React.useEffect(() => {
        const controller = new AbortController();
        readLifetimeRef.current = controller;
        return () => {
            if (readLifetimeRef.current === controller) readLifetimeRef.current = null;
            controller.abort();
        };
    }, [observation, enabled]);

    React.useEffect(() => {
        if (enabled && observed.stale && !observed.loading && observed.errorCode === null) void refreshCatalog();
    }, [enabled, observed.stale, observed.loading, observed.errorCode, refreshCatalog]);

    React.useEffect(() => {
        // Refs used by async owners represent committed lifecycle state. Never
        // write them during render: a Suspense/concurrent render may be
        // abandoned while sharing the current tree's ref objects.
        enabledRef.current = enabled;
        setCancellationCommand(null);
        if (enabled) {
            // Observation identity already isolates Account/Machine/revision.
            // Mutation custody stays local to the committed controller.
            setActionState({ actionPackId: null, actionError: null });
            void refreshCatalog();
            return () => {
                enabledRef.current = false;
                refreshSequenceRef.current += 1;
                // The action promise can outlive this hook owner. Invalidate
                // it at the same lifecycle boundary as status refreshes so a
                // late mutation cannot update state or start a new daemon RPC
                // after unmount (or after this client/scope is replaced).
                actionScopeGenerationRef.current += 1;
                activeActionTokenRef.current = null;
                activeActionAbortControllerRef.current?.abort();
                activeActionAbortControllerRef.current = null;
            };
        }
        setActionState({ actionPackId: null, actionError: null });
        actionScopeGenerationRef.current += 1;
        activeActionTokenRef.current = null;
        activeActionAbortControllerRef.current?.abort();
        activeActionAbortControllerRef.current = null;
        return () => {
            enabledRef.current = false;
            refreshSequenceRef.current += 1;
        };
    }, [enabled, params?.refreshKey, refreshCatalog]);

    const presentation = useLayoutPresentationSignal();
    React.useEffect(() => {
        if (!enabled) return;
        return followSignal(presentation, (presented) => {
            if (presented) return observation.watchInstallProgress({ client, includeIdlePacks: mutationOwner === 'target' });
        });
    }, [client, enabled, mutationOwner, observation, presentation]);

    const runAction = React.useCallback(async (
        packId: string,
        operation: 'install' | 'remove',
        action: (id: string, isCurrent: () => boolean, signal: AbortSignal) => Promise<unknown>,
    ) => {
        if (!enabledRef.current) {
            return;
        }
        if (activeActionTokenRef.current !== null) return;
        const actionToken = ++nextActionTokenRef.current;
        const actionScopeGeneration = actionScopeGenerationRef.current;
        const actionAbortController = new AbortController();
        const account = captureActiveServerAccountScopeCurrentness();
        const retirement = account.onRetire(() => actionAbortController.abort());
        activeActionTokenRef.current = actionToken;
        activeActionAbortControllerRef.current = actionAbortController;
        const actionStillOwnsState = () => (
            enabledRef.current
            && activeActionTokenRef.current === actionToken
            && actionScopeGenerationRef.current === actionScopeGeneration
        );
        const command = createVoiceModelCancellationCommand({ packId, execution: 'daemon',
            machineId: machineScope?.machineId ?? resolveVoiceExecutionMachineId(),
            account: 'scope' in account ? account : null,
            isCurrent: () => actionStillOwnsState() && !actionAbortController.signal.aborted,
            cancel: () => actionAbortController.abort() });
        setCancellationCommand(command);
        observation.publish({ ...observation.getSnapshot(), errorCode: null, message: undefined, failureCause: undefined });
        setActionState((current) => ({
            ...current,
            actionPackId: packId,
            actionError: null,
        }));
        let refreshAfterAction = true;
        try {
            refreshAfterAction = await action(packId, () => actionStillOwnsState() && account.isCurrent(), actionAbortController.signal) !== false;
        } catch (error) {
            if (!actionStillOwnsState()) return;
            if (actionAbortController.signal.aborted) return;
            const failure = readDaemonVoiceModelCatalogFailure(error);
            setActionState((current) => ({
                ...current,
                actionError: { packId, operation, ...failure },
            }));
        } finally {
            retirement.dispose();
            if (!actionStillOwnsState()) return;
            setCancellationCommand(current => current === command ? null : current);
            setActionState((current) => ({ ...current, actionPackId: null }));
            activeActionTokenRef.current = null;
            if (activeActionAbortControllerRef.current === actionAbortController) {
                activeActionAbortControllerRef.current = null;
            }
            // Mutation completion and status reconciliation are different
            // lifecycle phases. Do not keep the row visually/action-locked
            // while route discovery or a remote status request is slow; the
            // refresh owns its own error handling and stale-response guard.
            if (refreshAfterAction && account.isCurrent()) void refreshCatalog();
        }
    }, [enabled, machineScope, refreshCatalog, observation]);

    const mutate = React.useCallback((packId: string, operation: 'install' | 'remove') =>
        runAction(packId, operation, async (id, isCurrent, signal) => {
            if (!isCurrent()) return false;
            if (mutationOwner === 'target') {
                const row = findTargetModelCatalogRow(observation.getSnapshot(), id);
                if (!row || !machineScope || !targetClient) return false;
                const result = await invokeDaemonModelPackOperation({ operation, row, client: targetClient,
                    scope: machineScope, signal, isCurrent });
                return result.status === 'completed';
            }
            const failure: { error?: unknown } = {};
            const result = await actions.execute('settings.invoke', {
                anchor: VOICE_ADVANCED_SETTINGS.settings[operation === 'install' ? 'installSpeechModel' : 'removeSpeechModel'].anchor,
                input: { kind: 'model_pack', packId: id, ...(machineScope ? { machineId: machineScope.machineId } : {}) },
            }, { signal, executorOptions: { voiceModelPackPresentation: {
                isCurrent, onError: error => { failure.error = error; },
            } } });
            if ('error' in failure) throw failure.error;
            return result.ok;
        }), [actions.execute, machineScope, mutationOwner, observation, runAction, targetClient]);
    const install = React.useCallback((packId: string) => mutate(packId, 'install'), [mutate]);
    const remove = React.useCallback((packId: string) => mutate(packId, 'remove'), [mutate]);

    const cancel = React.useCallback(() => {
        activeActionAbortControllerRef.current?.abort();
    }, []);

    return { state, refresh, install, remove, cancel };
}
