import * as React from 'react';

import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { LOCAL_MODELS_SETTINGS } from '@/components/settings/localModels/localModelsSettings';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { VOICE_ADVANCED_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import {
    captureActiveServerAccountScopeCurrentness,
    captureActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';
import {
    getMachineContributionRegistryProjectionRevision,
    subscribeMachineContributionRegistryProjectionInvalidation,
} from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { createVoiceModelCancellationCommand } from '@/voice/settings/voiceModelCancellation';
import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import type { VoiceModelPackConfirmationPresentation } from '@/voice/settings/voiceDeviceModelPackOperation';
import { t } from '@/text';
import {
    DaemonVoiceInferenceClient,
    type DaemonVoiceInferenceModelMachineScope,
} from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import {
    createDaemonVoiceModelCatalogObservation,
    getDaemonVoiceModelCatalogObservation,
    readDaemonVoiceModelCatalogFailure,
    readDaemonVoiceModelCatalogActionFailure,
    type DaemonVoiceModelCatalogObservationState,
    type DaemonVoiceModelCatalogErrorCode,
} from './daemonVoiceModelCatalogObservation';
import { useModelCatalogActionError, type ModelCatalogActionError } from './useModelCatalogActionError';

export type { DaemonVoiceModelCatalogErrorCode } from './daemonVoiceModelCatalogObservation';

export type DaemonVoiceModelCatalogState = Readonly<{
    /** Per-pack daemon status snapshots, keyed-by-pack-id in the consumer. */
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    errorCode: DaemonVoiceModelCatalogErrorCode;
    message?: DaemonVoiceModelCatalogObservationState['message'];
    failureCause?: DaemonVoiceModelCatalogObservationState['failureCause'];
    lastObservedAtMs?: DaemonVoiceModelCatalogObservationState['lastObservedAtMs'];
    loading: boolean;
    /** Pack id of an in-flight install/remove action, or null when idle. */
    actionPackId: string | null;
    /** Last failed mutation, scoped to its pack so healthy rows stay usable. */
    actionError: ModelCatalogActionError | null;
}>;

type DaemonVoiceModelCatalogClient = Pick<DaemonVoiceInferenceClient, 'getModelsStatus'>
    & Partial<Pick<DaemonVoiceInferenceClient, 'followModelInventory'>>;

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
    /** Local models owns this complete selection. Voice uses its existing execution selection. */
    target?: MachineAdministrationTargetV1 | null;
}>): Readonly<{
    state: DaemonVoiceModelCatalogState;
    refresh: () => Promise<void>;
    install: (packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => Promise<void>;
    remove: (packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => Promise<void>;
    cancel: () => void;
}> {
    const providedClient = params?.client;
    const target = params?.target;
    const isLocalModels = target !== undefined;
    const daemonInferenceEnabled = useFeatureEnabled('voice.daemonInference', { scopeKind: 'runtime' });
    const settingsScope = useAccountSettingsScope();
    const actions = useMountedActionExecution(isLocalModels ? target?.serverIdentityId : settingsScope);
    const scope = isLocalModels ? actions.binding?.scope ?? null : settingsScope;
    const capturedAccount = captureActiveServerAccountScopeLifetime();
    const account = capturedAccount && areServerAccountScopesEqual(scope, capturedAccount.scope)
        ? capturedAccount : isLocalModels ? actions.binding?.accountLifetime ?? null : null;
    const selectedMachineId = useVoiceExecutionMachineId();
    const shownMachineId = typeof params?.refreshKey === 'string' ? params.refreshKey.trim() : '';
    const machineId = isLocalModels ? target?.machineId ?? null : shownMachineId || selectedMachineId;
    const targetClient = React.useMemo(() => isLocalModels && machineId && scope
        ? new DaemonVoiceInferenceClient({
            resolveVoiceHomeDaemonMachineId: () => machineId,
            isRuntimeFeatureEnabled: input => isRuntimeFeatureEnabled({ ...input, serverId: scope.serverId }),
            machineRpcWithServerScope: request => machineRpcWithServerScope({ ...request, ...scope }),
        }) : null, [isLocalModels, machineId, scope]);
    const enabled = params?.enabled !== false && (!isLocalModels || (machineId !== null && account !== null));
    const client = React.useMemo<DaemonVoiceModelCatalogClient>(
        () => providedClient ?? targetClient ?? new DaemonVoiceInferenceClient(),
        [providedClient, targetClient],
    );
    const followsInventory = isLocalModels && client.followModelInventory !== undefined;
    const serverId = scope?.serverId ?? null;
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
    const [actionPackId, setActionPackId] = React.useState<string | null>(null);
    const { actionError, beginAction, clearFailure } = useModelCatalogActionError(observed.statuses, observed.errorCode === null);
    const state = React.useMemo<DaemonVoiceModelCatalogState>(() => ({
        ...observed, actionPackId, actionError,
    }), [observed, actionPackId, actionError]);
    const nextActionTokenRef = React.useRef(0);
    const activeActionTokenRef = React.useRef<number | null>(null);
    const activeActionAbortControllerRef = React.useRef<AbortController | null>(null);
    const actionScopeGenerationRef = React.useRef(0);
    const enabledRef = React.useRef(enabled);
    const readLifetimeRef = React.useRef<AbortController | null>(null);
    const [cancellationCommand, setCancellationCommand] = React.useState<ReturnType<typeof createVoiceModelCancellationCommand>>(null);
    useCurrentUiContextMountedCommand(cancellationCommand, t('common.cancel'));

    const refreshCatalog = React.useCallback(async (requireNewObservation = false) => {
        const signal = readLifetimeRef.current?.signal;
        if (!signal || signal.aborted || (followsInventory && !requireNewObservation)) return;
        try {
            if (followsInventory) await observation.refreshInventory();
            else await observation.read({ client, requireNewObservation, signal });
        } catch {
            // The shared observation retains the typed read failure.
        }
    }, [client, followsInventory, observation]);
    const refresh = React.useCallback(() => refreshCatalog(true), [refreshCatalog]);

    React.useEffect(() => account?.onRetire(observation.invalidate).dispose, [account, observation]);

    React.useEffect(() => {
        if (!enabled) return;
        // An admitted mutation can still reconcile its result while the layout is hidden.
        const controller = new AbortController();
        readLifetimeRef.current = controller;
        return () => {
            if (readLifetimeRef.current === controller) readLifetimeRef.current = null;
            controller.abort();
        };
    }, [observation, enabled]);

    React.useEffect(() => {
        // Refs used by async owners represent committed lifecycle state. Never
        // write them during render: a Suspense/concurrent render may be
        // abandoned while sharing the current tree's ref objects.
        enabledRef.current = enabled;
        setCancellationCommand(null);
        setActionPackId(null);
        clearFailure();
        if (enabled) {
            // Observation identity already isolates Account/Machine/revision.
            // Mutation custody stays local to the committed controller.
            return () => {
                enabledRef.current = false;
                // The action promise can outlive this hook owner. Invalidate
                // it so a late mutation cannot update state or start a new
                // daemon RPC after unmount or after this scope is replaced.
                actionScopeGenerationRef.current += 1;
                activeActionTokenRef.current = null;
                activeActionAbortControllerRef.current?.abort();
                activeActionAbortControllerRef.current = null;
            };
        }
        actionScopeGenerationRef.current += 1;
        activeActionTokenRef.current = null;
        activeActionAbortControllerRef.current?.abort();
        activeActionAbortControllerRef.current = null;
        return () => {
            enabledRef.current = false;
        };
    }, [clearFailure, enabled, params?.refreshKey, refreshCatalog]);

    const refreshOnPresentation = useEventCallback(() => {
        // A displayed inventory needs to clear a cached policy refusal before
        // subscribing. Finite reads can share the next batched request.
        const retryInventory = followsInventory && daemonInferenceEnabled
            && observation.getSnapshot().errorCode === 'feature_disabled';
        void refreshCatalog(retryInventory);
    });
    const presentation = useLayoutPresentationSignal();
    const refreshPresentedCatalog = React.useCallback((requireNewObservation = false) => {
        if (presentation.get()) void refreshCatalog(requireNewObservation);
    }, [presentation, refreshCatalog]);
    React.useEffect(() => {
        if (!enabled) return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            refreshOnPresentation();
            return observation.watchInstallProgress({ client, includeIdlePacks: isLocalModels });
        });
    }, [client, enabled, isLocalModels, observation, params?.refreshKey, presentation, refreshOnPresentation]);

    React.useEffect(() => {
        if (enabled && daemonInferenceEnabled && observation.getSnapshot().errorCode === 'feature_disabled') {
            refreshPresentedCatalog(followsInventory);
        }
    }, [enabled, daemonInferenceEnabled, followsInventory, observation, refreshPresentedCatalog]);

    React.useEffect(() => {
        if (enabled && observed.stale && !observed.loading && observed.errorCode === null) refreshPresentedCatalog();
    }, [enabled, observed.stale, observed.loading, observed.errorCode, refreshPresentedCatalog]);

    const runAction = React.useCallback(async (
        packId: string,
        operation: 'install' | 'remove',
        action: (id: string, isCurrent: () => boolean, signal: AbortSignal,
            recordFailure: ReturnType<typeof beginAction>) => Promise<void>,
    ) => {
        if (!enabledRef.current) {
            return;
        }
        if (activeActionTokenRef.current !== null) return;
        const actionToken = ++nextActionTokenRef.current;
        const actionScopeGeneration = actionScopeGenerationRef.current;
        const actionAbortController = new AbortController();
        const actionLifetime = account ?? captureActiveServerAccountScopeLifetime();
        const actionAccount = actionLifetime ?? captureActiveServerAccountScopeCurrentness();
        const retirement = actionAccount.onRetire(() => actionAbortController.abort());
        activeActionTokenRef.current = actionToken;
        activeActionAbortControllerRef.current = actionAbortController;
        const actionStillOwnsState = () => (
            enabledRef.current
            && activeActionTokenRef.current === actionToken
            && actionScopeGenerationRef.current === actionScopeGeneration
        );
        const command = createVoiceModelCancellationCommand({ packId, execution: 'daemon',
            machineId: machineScope?.machineId ?? resolveVoiceExecutionMachineId(),
            account: actionLifetime,
            isCurrent: () => actionStillOwnsState() && !actionAbortController.signal.aborted,
            cancel: () => actionAbortController.abort() });
        setCancellationCommand(command);
        observation.publish({ ...observation.getSnapshot(), errorCode: null, message: undefined, failureCause: undefined });
        setActionPackId(packId);
        const recordFailure = beginAction(packId, operation);
        let reconcileFailure = false;
        try {
            await action(packId, () => actionStillOwnsState() && actionAccount.isCurrent(), actionAbortController.signal, recordFailure);
        } catch (error) {
            if (!actionStillOwnsState()) return;
            if (actionAbortController.signal.aborted) return;
            reconcileFailure = true;
            recordFailure(readDaemonVoiceModelCatalogFailure(error));
        } finally {
            retirement.dispose();
            if (!actionStillOwnsState()) return;
            setCancellationCommand(current => current === command ? null : current);
            setActionPackId(null);
            activeActionTokenRef.current = null;
            if (activeActionAbortControllerRef.current === actionAbortController) {
                activeActionAbortControllerRef.current = null;
            }
            // A thrown mutation may still have changed the Machine's inventory.
            if (reconcileFailure && actionAccount.isCurrent()) void refreshCatalog();
        }
    }, [account, beginAction, enabled, machineScope, refreshCatalog, observation]);

    const mutate = React.useCallback((packId: string, operation: 'install' | 'remove', confirmation?: VoiceModelPackConfirmationPresentation) =>
        runAction(packId, operation, async (id, isCurrent, signal, recordFailure) => {
            if (!isCurrent()) return;
            if (isLocalModels && !machineScope) return;
            const setting = isLocalModels
                ? LOCAL_MODELS_SETTINGS.settings[operation === 'install' ? 'installModel' : 'removeModel']
                : VOICE_ADVANCED_SETTINGS.settings[operation === 'install' ? 'installSpeechModel' : 'removeSpeechModel'];
            const failure: { error?: unknown } = {};
            const outcome = await actions.execute('settings.invoke', {
                anchor: setting.anchor,
                input: { kind: 'model_pack', packId: id, ...(machineScope ? { machineId: machineScope.machineId } : {}) },
            }, { signal, executorOptions: { voiceModelPackPresentation: {
                isCurrent, confirmation, onError: error => { failure.error = error; },
            } } });
            if ('error' in failure) throw failure.error;
            const refusal = readDaemonVoiceModelCatalogActionFailure(outcome);
            if (isCurrent() && refusal) {
                recordFailure(refusal);
            }
        }), [actions.execute, machineScope, isLocalModels, runAction]);
    const install = React.useCallback((packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => mutate(packId, 'install', confirmation), [mutate]);
    const remove = React.useCallback((packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => mutate(packId, 'remove', confirmation), [mutate]);

    const cancel = React.useCallback(() => {
        activeActionAbortControllerRef.current?.abort();
    }, []);

    return { state, refresh, install, remove, cancel };
}
