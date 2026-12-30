import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { machinePresetCopyDraft, type MachinePresetUpdateDraftInput } from '@/sync/domains/machines/presets/machinePresetEditDraft';
import { randomUUID } from '@/platform/randomUUID';
type PresetMutationResultV1 = OpenedMachinePresetActionOutputV1<'machines.presets.update'>;
import { hasOpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type OpenedMachinePresetActionOutputV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1, type MachinePresetActionInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import type { ActionOperationProgressStepV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ActionOperationAcceptedResultSchema, type ActionOperationAcceptedResult, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveManagedConfigurationCost } from '@happier-dev/protocol/machines/managed/configurationPresentation';
import { resolveHomeMadeMachineRetentionV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { readPresetPreparedSummary } from './presetPreparationPresentation';

import { getServerProfileById, areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeStates, useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { invalidateMachinePresets, isMachinePresetAccessLost, loadNextMachinePresetsPage, readMachinePresetCountSnapshot, readMachinePresetsSnapshot, retainMachinePresets, subscribeMachinePresets, type MachinePresetContentSnapshot, type MachinePresetQueryState, type MachinePresetResourceFilter } from '@/sync/engine/machines/machinePresetsResource';
export { isMachinePresetAccessLost, type MachinePresetQueryState } from '@/sync/engine/machines/machinePresetsResource';
import { createMachinePresetCollectionClient, type MachinePresetHistoryData, type MachinePresetCollectionResult, type MachinePresetCollectionSettledResult, type MachinePresetCollectionOptions } from './machinePresetCollectionClient';
import { buildManagedPresetHistory } from './managedPresetHistory';
import type { createManagedProvisionerClient } from './managedProvisionerClient';
import { createManagedConfiguratorDraft, refreshManagedConfiguratorProvisioner, beginManagedConfiguratorRead, settleManagedConfiguratorRead, managedConfiguratorFacts, managedConfiguratorOptionsSelectors, type ManagedConfiguratorDraft } from './managedConfiguratorModel';
import { useManagedMachineAccountSettings } from './useManagedMachineAccountSettings';
import type { ManagedProvisionerOptionsInput } from './useManagedProvisionerOptionsInput';
import { describeManagedNativeFailureDiagnostic } from './managedNativeFailurePresentation';
import { readManagedConfiguration } from './readManagedConfiguration';
import { managedConfiguratorReadiness } from './managedConfiguratorModel';
import { refreshManagedProvisionerAvailability } from './managedProvisionerAvailability';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resumeActionExecutionResult } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useActionOperation, useActionOperationUnavailable } from '@/sync/domains/actionOperations/useActionOperations';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { useActionOperationStopControl } from '@/components/inbox/actionOperations/useActionOperationStopControl';
import { canRequestActionOperationStop } from '@/components/inbox/actionOperations/actionOperationPresentation';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';

const EMPTY_PREPARATION_STEPS: readonly ActionOperationProgressStepV1[] = [];
const NO_PREPARATION_APPROVAL_REFRESH = () => {};

/** Last-reported private preparation and the canonical admitted Action lifecycle, without freshness inference. */
export function useMachinePresetPreparation(input: Readonly<{
    serverId: string;
    preset: OpenedManagedMachinePresetV1 | null;
    /** The caller selects a target for a new Prepare; this never locates an older build. */
    machineId: string | null;
    onChanged: () => void;
}>) {
    const { serverId, preset, machineId } = input;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scopeKey = JSON.stringify([binding?.scope, binding?.revision, preset?.id]);
    const execute = React.useMemo(() => createFrontDoorActionExecute(), []);
    const callbacks = React.useRef(input);
    callbacks.current = input;
    const request = React.useRef<AbortController | null>(null);
    const [pendingScope, setPendingScope] = React.useState<string | null>(null);
    const [failure, setFailure] = React.useState<Readonly<{ scopeKey: string; value: ActionExecuteFailure }> | null>(null);
    const [accepted, setAccepted] = React.useState<Readonly<{
        scopeKey: string; presetRevision: number; value: ActionOperationAcceptedResult;
    }> | null>(null);
    const approval = useActionApprovalContinuation({ scopeKey, serverId,
        onExecuted: NO_PREPARATION_APPROVAL_REFRESH });
    React.useEffect(() => () => { request.current?.abort(); }, [scopeKey]);

    const prepare = React.useCallback(async () => {
        if (!binding?.isCurrent() || !preset || !machineId || request.current) return null;
        const controller = new AbortController();
        request.current = controller;
        const retirement = binding.onRetire(() => controller.abort());
        setPendingScope(scopeKey);
        setFailure(null);
        const actionInput: MachinePresetActionInputV1<typeof MACHINE_PRESET_PREPARE_ACTION_ID_V1> = {
            homeId: preset.homeId, id: preset.id, expectedRevision: preset.revision, machineId,
        };
        try {
            const result = await resumeActionExecutionResult({
                result: await execute(MACHINE_PRESET_PREPARE_ACTION_ID_V1, actionInput, {
                    surface: 'ui', authority: 'present_user', serverId: binding.scope.serverId,
                    expectedAccountId: binding.scope.accountId, signal: controller.signal,
                }),
                actionId: MACHINE_PRESET_PREPARE_ACTION_ID_V1, actionInput, scope: binding.scope,
                signal: controller.signal, onApprovalPending: approval.requestApproval,
            });
            if (controller.signal.aborted || !binding.isCurrent()) return null;
            if (!result.ok) { setFailure({ scopeKey, value: result }); return null; }
            const value = ActionOperationAcceptedResultSchema.parse(result.result);
            setAccepted({ scopeKey, presetRevision: preset.revision, value });
            callbacks.current.onChanged();
            return value;
        } catch {
            if (!controller.signal.aborted && binding.isCurrent()) {
                setFailure({ scopeKey, value: { ok: false, errorCode: 'request_failed', error: 'request_failed' } });
            }
            return null;
        } finally {
            retirement.dispose();
            if (request.current === controller) {
                request.current = null;
                setPendingScope(null);
            }
        }
    }, [binding, preset, machineId, scopeKey, execute, approval.requestApproval]);

    const mayPrepare = binding?.isCurrent() === true && preset !== null && machineId !== null;
    const prepared = binding?.isCurrent() ? preset?.prepared ?? null : null;
    // A newer private row wins over a prior click. The accepted receipt remains useful once that row names it.
    const currentAccepted = accepted?.scopeKey === scopeKey
        && (accepted.presetRevision === preset?.revision || accepted.value.operationId === prepared?.operationId) ? accepted.value : null;
    const operationId = currentAccepted?.operationId ?? prepared?.operationId ?? '';
    // The accepted receipt is UI-local. A page reload must rejoin the same
    // finite owner from the private prepared binding instead of guessing that
    // a building row is interrupted while its Action is still running.
    const operationMachineId = currentAccepted?.machineId ?? prepared?.binding.machineId ?? null;
    const address = binding?.isCurrent() && operationId ? { serverId: binding.scope.serverId, operationId } : null;
    const owner = address && binding && operationMachineId ? { machineId: operationMachineId,
        accountId: binding.scope.accountId, actionId: MACHINE_PRESET_PREPARE_ACTION_ID_V1 } : undefined;
    const observed = useActionOperation(address, owner ? { ...owner, lifetime: binding } : undefined);
    const operation = binding?.isCurrent() && observed?.snapshot.scope.accountId === binding.scope.accountId
        && (!operationMachineId || operationMachineId === observed.snapshot.scope.machineId)
        && observed.snapshot.actionId === MACHINE_PRESET_PREPARE_ACTION_ID_V1 ? observed : null;
    const ownerUnavailable = useActionOperationUnavailable(address, owner);
    const operationUnavailable = operation?.isUnavailableProjection === true || ownerUnavailable;
    const preparing = prepared?.status === 'building' || currentAccepted !== null;
    const awaitingOperation = preparing && owner !== undefined && operation === null && !operationUnavailable;
    const interrupted = preparing && (operationUnavailable || operation === null && !awaitingOperation
        || prepared?.status === 'building' && operation !== null
            && operation.snapshot.state !== 'failed' && isActionOperationTerminal(operation.snapshot.state));
    const previous = React.useRef({ scopeKey, operationId, state: operation?.snapshot.state });
    React.useEffect(() => {
        const state = operation?.snapshot.state;
        if (previous.current.scopeKey === scopeKey && previous.current.operationId === operationId
            && previous.current.state !== state && state && isActionOperationTerminal(state)) callbacks.current.onChanged();
        previous.current = { scopeKey, operationId, state };
    }, [scopeKey, operationId, operation?.snapshot.state]);
    const stopControl = useActionOperationStopControl(operation);
    const canCancel = !operationUnavailable && operation !== null && canRequestActionOperationStop(operation.snapshot, operation.observation);
    const openOperation = React.useCallback(() => {
        if (operation) openActionOperationDetail({ serverId: operation.serverId, operationId: operation.snapshot.operationId });
    }, [operation]);
    const estimates = React.useMemo(() => prepared?.status === 'ready' ? {
        storageBytes: prepared.artifactSizeBytes ?? null,
        // Compute pricing does not price a retained prepared artifact.
        cost: resolveManagedConfigurationCost({ provider: null }),
    } : null, [prepared]);
    const steps = operation?.snapshot.progress?.steps ?? EMPTY_PREPARATION_STEPS;
    // The one ready-image summary the Presets table reads too (launch owner's staleness decision).
    const readySummary = React.useMemo(() => readPresetPreparedSummary(preset, prepared), [prepared, preset]);
    return { prepared, estimates, steps, readySummary, reportedStatus: prepared?.status ?? null, mayPrepare, prepare, retry: prepare,
        pending: pendingScope === scopeKey && !approval.approvalPending,
        error: failure?.scopeKey === scopeKey ? failure.value : null,
        approval, operation, openOperation, canCancel, stopControl, interrupted, awaitingOperation };
}

type MachinePresetQueryValue = Pick<OpenedManagedMachinePresetV1, 'id' | 'controller'> | Pick<MachinePresetHistoryData, 'preset'>;
/** Readiness and data are facts; starting another read does not replace a ready receipt. */
function retainQueryReceipt<T, S extends MachinePresetQueryState<T>>(previous: S, next: S): S {
    const value = sameStrictJsonValue(previous.value, next.value) ? previous.value : next.value;
    const retained = { ...next, value };
    return Object.keys(previous).length === Object.keys(retained).length
        && Object.entries(retained).every(([key, value]) => Object.is(Reflect.get(previous, key), value)) ? previous : retained;
}

/** One scoped read lifetime for preset detail and editing, including approvals and Home invalidation. */
export function useMachinePresetQuery<T extends MachinePresetQueryValue>(input: Readonly<{
    serverId: string; homeId: string | null; presetId?: string; binding: ServerCredentialAccountScopeBinding | null;
    resolution: ServerCredentialAccountScopeResolution;
    read: ((options: MachinePresetCollectionOptions<T>) => Promise<MachinePresetCollectionSettledResult<T>>) | null;
    includeManagedHistory?: boolean;
    refreshRevision?: number;
    onApprovalPending?: (approval: ActionApprovalRegistration) => void;
    onAccessLost?: (code: string) => void;
    onInvalidated?: () => void;
}>) {
    const { serverId, homeId, presetId, binding, resolution, read, refreshRevision, includeManagedHistory = false } = input;
    const presented = useLayoutPresentationActive();
    // Credential revisions cancel custody; only the exact Home/Account identifies retained presentation.
    const queryKey = JSON.stringify([serverId, homeId, resolution.kind === 'bound' ? resolution.scope : null, presetId]);
    const [state, setState] = React.useState<MachinePresetQueryState<T> & { queryKey: string }>(
        { queryKey, value: null, loading: true, error: null });
    const [revision, refresh] = React.useReducer(value => value + 1, 0);
    const callbacks = React.useRef(input);
    callbacks.current = input;
    type ReadResult = MachinePresetCollectionSettledResult<T> | null;
    const pendingRead = React.useRef<{ queryKey: string; controller: AbortController } | null>(null);
    const readers = React.useRef(new Set<(result: ReadResult) => void>());
    const settleReaders = React.useCallback((result: ReadResult) => {
        pendingRead.current = null;
        for (const receive of readers.current) receive(result);
    }, []);
    const joinPendingRead = React.useCallback((signal: AbortSignal) => {
        if (pendingRead.current?.queryKey !== queryKey || signal.aborted) return;
        return new Promise<ReadResult>(resolve => {
            const receive = (result: ReadResult) => {
                readers.current.delete(receive);
                signal.removeEventListener('abort', cancel);
                resolve(result);
            };
            const cancel = () => receive(null);
            readers.current.add(receive);
            signal.addEventListener('abort', cancel, { once: true });
        });
    }, [queryKey]);
    // A Home wake replaces a request inside this scope. Only retiring the query cancels its readers.
    React.useEffect(() => {
        const retirement = binding?.onRetire(() => settleReaders(null));
        return () => { retirement?.dispose(); settleReaders(null); };
    }, [presented, binding, read, presetId, queryKey, settleReaders]);
    const pendingRefreshResult = React.useRef<{ queryKey: string; binding: typeof binding; receive: (value: T) => void } | null>(null);
    const refreshWithResult = (receive: (value: T) => void) => {
        pendingRefreshResult.current = { queryKey, binding, receive };
        refresh();
    };
    const approvalRead = React.useRef<{ controller: AbortController; pending: number } | null>(null);
    const withdraw = React.useCallback((code: string, settledRead?: AbortController) => {
        const read = pendingRead.current;
        if (read && read.controller !== settledRead) {
            read.controller.abort();
            settleReaders({ kind: 'failed', code });
        }
        setState(current => retainQueryReceipt(current, { queryKey, value: null, loading: false, error: code }));
        callbacks.current.onAccessLost?.(code);
    }, [queryKey, settleReaders]);
    React.useEffect(() => {
        if (state.queryKey === queryKey) return;
        // Only a retained row or failure can be left behind by another scope; a read that has shown nothing yet
        // (the Account or Home was still resolving) simply starts again under the resolved scope.
        if (state.value || state.error) { withdraw('action_account_scope_changed'); return; }
        pendingRead.current?.controller.abort();
        setState({ queryKey, value: null, loading: !!presetId, error: null });
    }, [queryKey, state.queryKey, state.value, state.error, presetId, withdraw]);
    React.useEffect(() => {
        const refreshResult = pendingRefreshResult.current;
        pendingRefreshResult.current = null;
        if (!presented || !binding?.isCurrent() || !read || !presetId) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        setState(current => current.queryKey === queryKey ? current
            : { queryKey, value: null, loading: true, error: null });
        void read({ signal: controller.signal, onApprovalPending: approval => {
            if (!controller.signal.aborted && binding.isCurrent()) {
                approvalRead.current = { controller, pending: approvalRead.current?.controller === controller ? approvalRead.current.pending + 1 : 1 };
                callbacks.current.onApprovalPending?.(approval);
            }
        }, onApprovalSettled: () => {
            const current = approvalRead.current;
            if (current?.controller !== controller) return;
            current.pending -= 1;
            if (current.pending === 0) approvalRead.current = null;
        } }).then(result => {
            if (controller.signal.aborted || !binding.isCurrent()) return;
            if (result.kind === 'failed' && isMachinePresetAccessLost(result.code)) {
                withdraw(result.code, controller);
                settleReaders(result);
                return;
            }
            if (result.kind === 'succeeded' && refreshResult?.queryKey === queryKey && refreshResult.binding === binding) {
                refreshResult.receive(result.value);
            }
            setState(current => retainQueryReceipt(current, { queryKey, loading: false, error: result.kind === 'failed' ? result.code : null,
                value: result.kind === 'succeeded' ? result.value : current.queryKey === queryKey ? current.value : null }));
            settleReaders(result);
        }).catch(() => {
            if (controller.signal.aborted || !binding.isCurrent()) return;
            setState(current => retainQueryReceipt(current, { ...current, loading: false, error: 'request_failed' }));
            settleReaders({ kind: 'failed', code: 'request_failed' });
        }).finally(() => {
            if (approvalRead.current?.controller === controller) approvalRead.current = null;
        });
        pendingRead.current = { queryKey, controller };
        return () => { controller.abort(); retirement.dispose(); if (approvalRead.current?.controller === controller) approvalRead.current = null; };
    }, [presented, binding, read, presetId, queryKey, withdraw, revision, refreshRevision, settleReaders]);
    const retainedValue: MachinePresetQueryValue | null = state.queryKey === queryKey ? state.value : null;
    const selectedPreset = retainedValue && ('preset' in retainedValue ? retainedValue.preset : retainedValue);
    React.useEffect(() => presented ? subscribeHomeAccountChange(event => {
        if (event.machineResourcesAffect === false) return;
        // History can gain a new row for this preset even when none of its existing ids changed.
        if (event.managedMachineRowsOnly && !includeManagedHistory) return;
        if (!presetId || !areServerProfileIdentifiersEquivalent(serverId, event.serverId)) return;
        // Only this preset's controller contributes live availability; unknown and recovery wakes still refresh.
        if (selectedPreset && event.source === 'socket' && event.changeKinds?.length
            && event.changeKinds.every(kind => kind === 'machine') && event.entityIds?.length
            && (!selectedPreset.controller || !event.entityIds.includes(selectedPreset.controller.machineId))) return;
        // This read has not executed yet: its post-decision result satisfies preceding wakes.
        if (approvalRead.current?.controller === pendingRead.current?.controller && approvalRead.current && !approvalRead.current.controller.signal.aborted) return;
        pendingRead.current?.controller.abort();
        callbacks.current.onInvalidated?.();
        refresh();
    }, { reconnect: 'refresh' }) : undefined, [presented, serverId, presetId, selectedPreset, includeManagedHistory]);
    const sameScope = resolution.kind === 'bound' && state.queryKey === queryKey;
    return { sameScope, state: !homeId
        ? { queryKey, value: null, loading: false, error: 'server_identity_unavailable' }
        : sameScope
        ? binding?.isCurrent() ? state : { ...state, loading: !!presetId }
        : { queryKey, value: null, loading: !!presetId && (resolution.kind === 'bound' || resolution.kind === 'resolving'),
            error: resolution.kind === 'bound' || resolution.kind === 'resolving' ? null : resolution.kind }, setState, queryKey, refresh, refreshWithResult, refreshRevision: revision, withdraw, joinPendingRead };
}

/** Current future-launch facts use the same native selection and policy model as its editor. */
export function useMachinePresetConfiguration(input: Readonly<{
    binding: ServerCredentialAccountScopeBinding | null;
    resolution: ServerCredentialAccountScopeResolution;
    client: ReturnType<typeof createManagedProvisionerClient> | null;
    homeId: string | null;
    preset?: OpenedManagedMachinePresetV1;
    provisioner?: MachineProvisionersListResultV1['provisioners'][number];
    optionsInput: ManagedProvisionerOptionsInput;
    refreshPreset?: () => void;
    refreshRevision?: number;
    /** The provider catalog is being read; a stale occurrence waits for its answer. */
    catalogReading?: boolean;
    /** Asks the provider catalog again when the controller no longer runs the occurrence it named. */
    onOccurrenceStale?: () => void;
    onApprovalPending: (approval: ActionApprovalRegistration) => void;
}>) {
    const { binding, resolution, client, homeId, preset, provisioner, optionsInput, onApprovalPending } = input;
    const optionsSchema = optionsInput.kind === 'ready' ? optionsInput.schema : null;
    const optionsInputError = optionsInput.kind === 'unavailable' ? optionsInput.error : null;
    const settings = useManagedMachineAccountSettings(binding, resolution);
    const queryKey = stableJsonStringify([binding?.scope, binding?.revision, homeId, preset, provisioner?.occurrenceId]);
    const [state, setState] = React.useState<Readonly<{ queryKey: string; draft: ManagedConfiguratorDraft | null; error: string | null }>>(
        { queryKey: '', draft: null, error: null });
    const readCleanup = React.useRef<(() => void) | null>(null);
    const refreshedAvailability = React.useRef(input.refreshRevision);
    // A retired plugin occurrence is not an availability answer: the catalog is asked once for the current one
    // while the read stays loading, so a valid preset never flashes "no longer available" (L12 review 2, A-2).
    const staleOccurrence = React.useRef<string | null>(null);
    const [awaitingCatalog, setAwaitingCatalog] = React.useState<string | null>(null);
    const onOccurrenceStale = React.useRef(input.onOccurrenceStale);
    onOccurrenceStale.current = input.onOccurrenceStale;
    const readConfiguration = React.useCallback(() => {
        readCleanup.current?.();
        readCleanup.current = null;
        if (!hasOpenedManagedMachinePresetCreationV1(preset) || preset.teamAcquireDelegated || !binding?.isCurrent() || !client || !homeId || !provisioner) return;
        if (preset.launch.schemaVersion !== provisioner.descriptor.schemaVersion) {
            setState({ queryKey, draft: null, error: 'option_unavailable' });
            return;
        }
        const initial: ManagedConfiguratorDraft = { ...createManagedConfiguratorDraft({ provisioner, controller: preset.controller,
            name: preset.launch.name, ...(preset.launch.credentials ? { credentials: preset.launch.credentials } : {}),
            ...(preset.setup !== undefined ? { setup: preset.setup } : {}),
            preset: { id: preset.id, revision: preset.revision, name: preset.name,
                ...(preset.retention ? { retention: preset.retention } : {}),
                ...(preset.wakeOnAcceptedMessage !== undefined ? { wakeOnAcceptedMessage: preset.wakeOnAcceptedMessage } : {}) } }),
            selected: { id: `preset:${preset.id}`, title: preset.name, launch: preset.launch.choices } };
        const selectors = optionsSchema ? managedConfiguratorOptionsSelectors(initial, optionsSchema) : null;
        const askCatalog = () => {
            staleOccurrence.current = provisioner.occurrenceId;
            setAwaitingCatalog(queryKey);
            onOccurrenceStale.current?.();
        };
        // The options schema can name the retired occurrence before any check runs: same answer, ask the catalog.
        const staleSchema = optionsInputError === 'plugin_occurrence_stale' && staleOccurrence.current !== provisioner.occurrenceId;
        const waitingForSchema = optionsInput.kind === 'loading' || staleSchema;
        const canReadOptions = optionsInput.kind === 'ready' && selectors !== null;
        if (staleSchema) askCatalog();
        setState(current => {
            const previous = current.queryKey === queryKey ? current.draft : null;
            const draft = beginManagedConfiguratorRead(previous
                ? refreshManagedConfiguratorProvisioner(previous, provisioner, preset.controller) : initial,
                waitingForSchema || canReadOptions ? 'loading' : 'unavailable');
            const error = waitingForSchema || canReadOptions ? current.queryKey === queryKey ? current.error : null
                : optionsInputError ?? 'option_unavailable';
            return current.queryKey === queryKey && current.draft === draft && current.error === error
                ? current : { queryKey, draft, error };
        });
        if (!canReadOptions) return;
        const abort = new AbortController();
        const retirement = binding.onRetire(() => {
            abort.abort();
            setState({ queryKey: '', draft: null, error: null });
        });
        const actionInput = { homeId, ...(preset.controller ? { controller: preset.controller } : {}), contribution: provisioner.contribution,
            ...(preset.launch.credentials ? { credentials: preset.launch.credentials } : {}) };
        if (refreshedAvailability.current !== input.refreshRevision) {
            refreshManagedProvisionerAvailability(binding, actionInput);
            refreshedAvailability.current = input.refreshRevision;
        }
        void readManagedConfiguration({ binding, client, nativeInput: actionInput, occurrenceId: provisioner.occurrenceId,
            provisioner: provisioner.descriptor, selectors,
            signal: abort.signal, onApprovalPending }).then(result => {
            if (result.kind === 'retired') return;
            const code = result.failure?.code ?? (result.check && !result.check.available ? result.check.code : undefined);
            if (code === 'plugin_occurrence_stale' && staleOccurrence.current !== provisioner.occurrenceId) {
                askCatalog();
                return;
            }
            setState(current => {
                if (current.queryKey !== queryKey || !current.draft) return current;
                const draft = settleManagedConfiguratorRead(current.draft, result);
                const error = result.failure ? describeManagedNativeFailureDiagnostic(result.failure.code, result.failure.nativeCause)
                    : result.check?.available ? null : describeManagedNativeFailureDiagnostic(result.check?.code ?? 'provisioner_unavailable', result.check?.nativeCause);
                return current.draft === draft && current.error === error ? current : { queryKey, draft, error };
            });
        });
        readCleanup.current = () => { abort.abort(); retirement.dispose(); };
    }, [binding, client, homeId, preset, provisioner, queryKey, optionsInput.kind, optionsSchema, optionsInputError, onApprovalPending, input.refreshRevision]);
    React.useEffect(() => { readConfiguration(); return () => readCleanup.current?.(); }, [readConfiguration]);
    React.useEffect(() => {
        if (awaitingCatalog === null || input.catalogReading) return;
        setAwaitingCatalog(null);
        // A newly named occurrence re-keys the read by itself; the same one is asked once more.
        if (awaitingCatalog === queryKey) readConfiguration();
    }, [awaitingCatalog, input.catalogReading, queryKey, readConfiguration]);
    const refresh = () => {
        if (binding && homeId && provisioner) refreshManagedProvisionerAvailability(binding, { homeId,
            ...(preset?.controller ? { controller: preset.controller } : {}), contribution: provisioner.contribution });
        readConfiguration();
    };
    const visibleDraft = binding?.isCurrent() && hasOpenedManagedMachinePresetCreationV1(preset) && provisioner && state.queryKey === queryKey ? state.draft : null;
    const facts = React.useMemo(() => {
        if (!visibleDraft || !settings.settings) return null;
        const shown = visibleDraft.preset;
        return managedConfiguratorFacts({ ...visibleDraft, categoryPreferences: settings.settings.machineRetentionDefaultsV1,
            // With cloud runs on, the Home makes this preset's computers and keeps them by its own rule.
            ...(shown && preset?.hostedProviderSecretRef
                ? { preset: { ...shown, retention: resolveHomeMadeMachineRetentionV1(shown.retention, preset.stopWhenQuiet) } } : {}) });
    }, [visibleDraft, settings.settings, preset?.hostedProviderSecretRef, preset?.stopWhenQuiet]);
    const delegated = binding?.isCurrent() && hasOpenedManagedMachinePresetCreationV1(preset) && preset.teamAcquireDelegated === true;
    const error = delegated ? null : state.queryKey === queryKey ? state.error ?? settings.error : settings.error;
    const readiness = React.useMemo(() => managedConfiguratorReadiness(visibleDraft, error, facts), [visibleDraft, error, facts]);
    return { facts: delegated ? null : facts,
        readiness,
        unavailable: Boolean(error) || !delegated && facts?.optionStatus === 'unavailable',
        loading: delegated ? false : visibleDraft?.optionStatus === 'loading',
        error,
        creationEnabled: settings.settings?.managedMachineCreationEnabled === true,
        creationDisabled: settings.settings?.managedMachineCreationEnabled === false, refresh: delegated ? input.refreshPreset ?? refresh : refresh };
}

/** Every collection surface projects the one Account-owned machines-sync resource. */
export function useMachinePresets(serverIds: readonly string[], onApprovalPending?: (approval: ActionApprovalRegistration, serverId: string) => void,
    filter?: MachinePresetResourceFilter & Readonly<{ demandContent?: boolean; paged?: boolean }>) {
    const sharedWithTeamId = filter?.sharedWithTeamId;
    // An inert demand (no preset, no Home) costs no serialization on every render of its host.
    const presetIdsKey = filter?.presetIds === undefined ? undefined : filter.presetIds.length === 0 ? '[]' : JSON.stringify(filter.presetIds);
    const presetIds = React.useMemo(() => presetIdsKey === undefined ? undefined : JSON.parse(presetIdsKey) as string[], [presetIdsKey]);
    const demandContent = filter?.demandContent !== false;
    const paged = filter?.paged === true && filter.presetIds === undefined;
    const presented = useLayoutPresentationActive();
    const accountScopes = useServerCredentialAccountScopeStates(serverIds);
    const requestedIdsKey = serverIds.length === 0 ? '[]' : JSON.stringify(serverIds);
    const requestedIds = React.useMemo(() => JSON.parse(requestedIdsKey) as string[], [requestedIdsKey]);
    const approvalRef = React.useRef(onApprovalPending);
    approvalRef.current = onApprovalPending;
    const snapshots = React.useRef<Readonly<Record<string, MachinePresetContentSnapshot>>>({});
    const readSnapshot = React.useCallback(() => {
        const next: Record<string, MachinePresetContentSnapshot> = {};
        for (const serverId of requestedIds) {
            const homeId = getServerProfileById(serverId)?.serverIdentityId;
            const scope = accountScopes.get(resolveServerProfileScopeIdForIdentifier(serverId) || serverId);
            const resolution = scope?.resolution;
            let entry: MachinePresetContentSnapshot;
            if (!homeId) entry = { value: null, loading: false, error: 'server_identity_unavailable' };
            else if (resolution && resolution.kind !== 'bound' && resolution.kind !== 'resolving') {
                entry = { value: null, loading: false, error: resolution.kind };
            } else entry = readMachinePresetsSnapshot(serverId, homeId,
                resolution?.kind === 'bound' ? resolution.scope.accountId : undefined, { sharedWithTeamId, presetIds });
            next[serverId] = retainShallow(snapshots.current[serverId], entry);
        }
        snapshots.current = retainShallow(snapshots.current, next);
        return snapshots.current;
    }, [requestedIds, accountScopes, sharedWithTeamId, presetIds]);
    const subscribe = React.useCallback((notify: () => void) => presented
        ? subscribeMachinePresets(requestedIds, notify) : () => {}, [presented, requestedIds]);
    const statesByServerId = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    React.useEffect(() => {
        if (!presented || !demandContent) return;
        const releases: Array<() => void> = [];
        for (const [serverId, scope] of accountScopes) {
            const homeId = getServerProfileById(serverId)?.serverIdentityId;
            if (scope.binding?.isCurrent() && homeId) {
                releases.push(retainMachinePresets(scope.binding, homeId, approval => approvalRef.current?.(approval, serverId),
                    { sharedWithTeamId, presetIds, projection: paged ? 'page' : 'content' }));
            }
        }
        return () => { for (const release of releases) release(); };
    }, [presented, demandContent, paged, accountScopes, sharedWithTeamId, presetIds]);
    const refresh = React.useCallback(() => {
        for (const serverId of requestedIds) invalidateMachinePresets(serverId);
    }, [requestedIds]);
    const loadMore = React.useCallback((serverId: string) => {
        if (!presented || !demandContent || !paged) return;
        const homeId = getServerProfileById(serverId)?.serverIdentityId;
        const binding = accountScopes.get(resolveServerProfileScopeIdForIdentifier(serverId) || serverId)?.binding;
        if (homeId && binding?.isCurrent()) loadNextMachinePresetsPage(binding, homeId, { sharedWithTeamId, presetIds });
    }, [accountScopes, demandContent, paged, presented, sharedWithTeamId, presetIds]);
    const projection = React.useRef<Readonly<Record<string, readonly ManagedMachinePresetListEntryV1[]>>>({});
    return React.useMemo(() => {
        const next: Record<string, readonly ManagedMachinePresetListEntryV1[]> = {};
        for (const [serverId, state] of Object.entries(statesByServerId)) if (state.value) next[serverId] = state.value;
        projection.current = retainShallow(projection.current, next);
        return { presetsByServerId: projection.current, statesByServerId, refresh, loadMore };
    }, [statesByServerId, refresh, loadMore]);
}

/** Navigation consumes the active total from each visible Account collection. */
export function useActiveMachinePresetCount(serverIds: readonly string[]): number {
    const presented = useLayoutPresentationActive();
    const accountScopes = useServerCredentialAccountScopeStates(serverIds);
    const homes = React.useMemo(() => Array.from(accountScopes).flatMap(([serverId, scope]) => {
        const homeId = getServerProfileById(serverId)?.serverIdentityId;
        return homeId && scope.binding ? [{ serverId, homeId, binding: scope.binding }] : [];
    }), [accountScopes]);
    React.useEffect(() => {
        if (!presented) return;
        const release = homes.map(({ homeId, binding }) => retainMachinePresets(binding, homeId, undefined, { projection: 'count' }));
        return () => { for (const dispose of release) dispose(); };
    }, [homes, presented]);
    const subscribe = React.useCallback((listener: () => void) => presented
        ? subscribeMachinePresets(homes.map(({ serverId }) => serverId), listener) : () => {}, [homes, presented]);
    const readCount = React.useCallback(() => {
        let active = 0;
        for (const { serverId, homeId, binding } of homes) {
            active += readMachinePresetCountSnapshot(serverId, homeId, binding.accountId).value ?? 0;
        }
        return active;
    }, [homes]);
    return React.useSyncExternalStore(subscribe, readCount, readCount);
}

/**
 * A Presets table row's own writes: Archive and Duplicate run the preset page's Actions (archive, create) for a preset
 * this Account owns. A Team's preset keeps them on its page, which reads the Team's permission.
 */
export function useMachinePresetRowCommands(serverIds: readonly string[]) {
    const accountScopes = useServerCredentialAccountScopeStates(serverIds);
    return React.useMemo(() => {
        const target = (serverId: string) => {
            const binding = accountScopes.get(resolveServerProfileScopeIdForIdentifier(serverId) || serverId)?.binding;
            const homeId = getServerProfileById(serverId)?.serverIdentityId;
            return binding?.isCurrent() && homeId ? { homeId, accountId: binding.accountId,
                client: createMachinePresetCollectionClient(binding.scope, homeId) } : null;
        };
        const owned = (serverId: string, preset: OpenedManagedMachinePresetV1) => {
            const current = target(serverId);
            return current && preset.owner.kind === 'account' && preset.owner.accountId === current.accountId ? current : null;
        };
        return {
            canWrite: (serverId: string, preset: OpenedManagedMachinePresetV1) => owned(serverId, preset) !== null,
            archive: async (serverId: string, preset: OpenedManagedMachinePresetV1) => {
                const current = owned(serverId, preset);
                if (!current) return { kind: 'failed', code: 'action_account_scope_changed' } as const;
                return current.client.execute('machines.presets.archive',
                    { homeId: current.homeId, id: preset.id, expectedRevision: preset.revision }, { preset });
            },
            duplicate: async (serverId: string, preset: OpenedManagedMachinePresetV1, name: string) => {
                const current = owned(serverId, preset);
                if (!current) return { kind: 'failed', code: 'action_account_scope_changed' } as const;
                return current.client.saveDraft({ id: randomUUID(), owner: { kind: 'account', accountId: current.accountId },
                    draft: machinePresetCopyDraft(preset, name) });
            },
        };
    }, [accountScopes]);
}

type PresetDetailMutation =
    | Readonly<{ actionId: 'machines.presets.archive' | 'machines.presets.restore'; input: MachinePresetActionInputV1<'machines.presets.archive'> }>
    | Readonly<{ actionId: 'machines.presets.update'; input: MachinePresetUpdateDraftInput }>;

/** A selected preset's label needs that record, without its managed-Machine history or the inventory. */
export function useMachinePreset(serverId: string, presetId: string,
    onApprovalPending?: (approval: ActionApprovalRegistration) => void) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const homeId = getServerProfileById(serverId)?.serverIdentityId ?? null;
    const client = React.useMemo(() => binding && homeId ? createMachinePresetCollectionClient(binding.scope, homeId) : null,
        [binding, homeId]);
    const read = React.useMemo(() => client && homeId
        ? async (options: MachinePresetCollectionOptions<OpenedManagedMachinePresetV1>): Promise<MachinePresetCollectionSettledResult<OpenedManagedMachinePresetV1>> => {
            const result = await client.read('machines.presets.get', { homeId, id: presetId }, {
                signal: options.signal, onApprovalPending: options.onApprovalPending, onApprovalSettled: options.onApprovalSettled,
            });
            if (result.kind === 'failed') return result;
            return result.value.kind === 'refused' ? { kind: 'failed', code: result.value.code }
                : { kind: 'succeeded', value: result.value.preset };
        } : null, [client, homeId, presetId]);
    const { state, refresh, joinPendingRead } = useMachinePresetQuery({ serverId, homeId, presetId, binding, resolution, read, onApprovalPending });
    return { state, refresh, joinPendingRead };
}

/** Mounted detail reads the one preset and actual admitted rows; archive never rewrites those rows. */
export function useMachinePresetDetail(serverId: string, presetId: string,
    onApprovalPending?: (approval: ActionApprovalRegistration) => void) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const homeId = getServerProfileById(serverId)?.serverIdentityId ?? null;
    const accountId = binding?.accountId ?? null;
    const [mutationResult, setMutationResult] = React.useState<Readonly<{ queryKey: string; value: PresetMutationResultV1 }> | null>(null);
    const approvalRef = React.useRef(onApprovalPending);
    approvalRef.current = onApprovalPending;
    const client = React.useMemo(() => binding && homeId ? createMachinePresetCollectionClient(binding.scope, homeId) : null,
        [binding, homeId]);
    const read = React.useMemo(() => client ? (options: MachinePresetCollectionOptions<MachinePresetHistoryData>) => client.detail(presetId, options) : null,
        [client, presetId]);
    const { state, setState, queryKey, refresh, refreshRevision } = useMachinePresetQuery({ serverId, homeId, presetId, binding, resolution,
        read, onApprovalPending, includeManagedHistory: true });

    // Archive, restore and the page's in-place edits are one reviewed write of the visible revision.
    const mutate = React.useCallback(async (request: (preset: OpenedManagedMachinePresetV1, homeId: string) => PresetDetailMutation): Promise<MachinePresetCollectionResult<PresetMutationResultV1>> => {
        const preset = state.value?.preset;
        if (!binding?.isCurrent() || !client || !homeId || !preset) return { kind: 'failed', code: 'action_account_scope_changed' };
        const { actionId, input } = request(preset, homeId);
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const settle = (value: PresetMutationResultV1) => {
            if (!binding.isCurrent()) return;
            setMutationResult({ queryKey, value });
            if (value.kind === 'saved') {
                setState(current => current.queryKey === queryKey && current.value
                    ? { ...current, value: { ...current.value, preset: value.preset } } : current);
            } else if (value.kind === 'refused' && isMachinePresetAccessLost(value.code)) {
                setState({ queryKey, value: null, loading: false, error: value.code });
            }
        };
        try {
            const result = await client.execute(actionId, input, {
                    preset,
                    signal: controller.signal, onApprovalPending: approval => approvalRef.current?.(approval),
                    onApprovalSucceeded: value => { retirement.dispose(); settle(value); },
                    onApprovalFailed: code => {
                        retirement.dispose();
                        if (!binding.isCurrent()) return;
                        setState(current => current.queryKey === queryKey
                            ? { ...current, loading: false, error: code, ...(isMachinePresetAccessLost(code) ? { value: null } : {}) }
                            : current);
                    },
                });
            if (result.kind === 'succeeded') settle(result.value);
            // Deferred approval retains this exact credential lifetime until its own retirement.
            if (result.kind !== 'approval_pending') retirement.dispose();
            return result;
        } catch (error) { retirement.dispose(); throw error; }
    }, [binding, client, homeId, queryKey, serverId, state.value?.preset]);
    const archiveOrRestore = React.useCallback(() => mutate((preset, home): PresetDetailMutation => ({
        actionId: preset.archivedAt === undefined ? 'machines.presets.archive' : 'machines.presets.restore',
        input: { homeId: home, id: preset.id, expectedRevision: preset.revision } })), [mutate]);
    /** Writes only the changed fields through the same Action the configurator's Save uses. */
    const update = React.useCallback((patch: MachinePresetUpdateDraftInput['patch']) => mutate((preset, home): PresetDetailMutation => ({
        actionId: 'machines.presets.update', input: { homeId: home, id: preset.id, expectedRevision: preset.revision, patch } })), [mutate]);
    const history = React.useMemo(() => state.value && homeId ? buildManagedPresetHistory({ serverId, homeId, presetId,
        machines: state.value.machines }) : [], [state.value?.machines, homeId, presetId, serverId]);
    return { state, history, refresh, refreshRevision, archiveOrRestore, update, accountId, binding, scope: binding?.scope ?? null,
        mutationResult: mutationResult?.queryKey === queryKey ? mutationResult.value : null };
}
