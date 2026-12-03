import * as React from 'react';
import type {
    MachineAdministrationTargetV1,
} from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import {
    areServerProfileIdentifiersEquivalent,
} from '@/sync/domains/server/serverProfiles';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { readMachineInventoryStatus } from '@/sync/domains/machines/machineInventorySnapshots';
import { useAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/useMachineInventorySnapshots';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { MachineInventoryReadStatus, ServerMachineInventorySnapshotV1 } from '@/sync/domains/machines/machineInventorySnapshots';
import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { resolveFleetMachineAvailability } from './fleetUnion';
import {
    type PortableMachineAdministrationTargetResolution,
} from '@/sync/domains/machines/resolveServerScopedMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { Settings } from '@/sync/domains/settings/settings';
import { readMachineAdministrationTargetObservation,
    rememberMachineAdministrationTargetObservation, useMachineAdministrationTargetObservation } from '@/sync/domains/state/machineAdministrationUiState';

import {
    areMachineAdministrationInventoriesKnown,
    isMachineAdministrationCandidateExplicitlySelectable,
    resolveMachineAdministrationTargetState,
    type MachineAdministrationExplicitSelectionPolicy,
    type MachineAdministrationCandidateV1,
    type MachineAdministrationTargetStateV1,
} from './targetSelection';
import {
    buildMachineAdministrationCandidateInventoryRowsFromSnapshots,
    buildMachineAdministrationTargetPickerRows,
    MACHINE_ADMINISTRATION_AUTOMATIC_CHOICE_DEMAND,
    readMachineAdministrationTargetFacts,
    type MachineAdministrationCandidateInventoryRowV1,
} from './targetState';
import { resolveFreshMachineAdministrationExecutionTarget } from './executionTarget';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1, readMachineAdministrationTargetPreference, readSelectedMachineAdministrationTarget } from './selectionPreferences';
export { resolveFreshMachineAdministrationExecutionTarget } from './executionTarget';

export type MachineAdministrationExecutionTargetOptions = Readonly<{
    intent?: 'retry' | 'provider-grant';
    accountScope?: MachineReachabilityScope | null;
}>;

export type FreshMachineAdministrationExecutionTargetV1 = Extract<
    PortableMachineAdministrationTargetResolution<Machine>,
    { kind: 'resolved' }
> & Readonly<{
    /** UI-local fence for selection changes, including A -> B -> A. */
    selectionRevision?: number;
}>;

type MachineAdministrationSelectionRevisionState = Readonly<{
    selectionKey: string;
    target: MachineAdministrationTargetV1 | null;
    revision: number;
}>;

export function advanceMachineAdministrationSelectionRevision(
    previous: MachineAdministrationSelectionRevisionState,
    selectionKey: string,
    target: MachineAdministrationTargetV1 | null,
): MachineAdministrationSelectionRevisionState {
    const unchanged = previous.selectionKey === selectionKey
        && previous.target?.serverIdentityId === target?.serverIdentityId
        && previous.target?.machineId === target?.machineId;
    return unchanged
        ? previous
        : Object.freeze({ selectionKey, target, revision: previous.revision + 1 });
}

/**
 * Presentation-only row for the incumbent grouped selector. The row remains
 * derived from the canonical snapshot owner; its local server id is never a
 * persisted preference or execution authority.
 */
export type MachineAdministrationTargetPickerRowV1 =
    MachineAdministrationCandidateInventoryRowV1<MachineDisplayRenderable>;

export function doesMachineAdministrationTargetMatchActiveAccount(params: Readonly<{
    target: MachineAdministrationTargetV1 | null;
    activeAccountServerId: string | null | undefined;
}>): boolean {
    const activeAccountServerId = String(params.activeAccountServerId ?? '').trim();
    return params.target !== null
        && activeAccountServerId.length > 0
        && areServerProfileIdentifiersEquivalent(
            params.target.serverIdentityId,
            activeAccountServerId,
        );
}

export type MachineAdministrationTargetSelectionV1 = Readonly<{
    /** Draft fields stay in their editor; scope changes may leave unsaved work. */
    changeIntent?: 'scope' | 'draft';
    candidates: readonly MachineAdministrationCandidateV1[];
    pickerRows: readonly MachineAdministrationTargetPickerRowV1[];
    activeAccountInventoryStatus?: MachineInventoryReadStatus;
    state: MachineAdministrationTargetStateV1;
    selectedTarget: MachineAdministrationTargetV1 | null;
    /**
     * Whether Account-owned settings may be composed with the selected
     * target. Daemon inspection can still address a foreign server, but
     * Account settings, groups, quotas, and Saved Secrets must fail closed.
     */
    selectedTargetServerMatchesActiveAccount: boolean;
    canExecute: boolean;
    selectTarget: (target: MachineAdministrationTargetV1) => void;
    clearTarget: () => void;
    resolveExecutionTarget: (options?: MachineAdministrationExecutionTargetOptions) => FreshMachineAdministrationExecutionTargetV1 | null;
    /** Owner-provided binding so an open chooser acquires `choices` demand and releases it on close. */
    choicesSource?: Readonly<{
        selectionKey: string;
        accountScope?: ServerAccountScope;
        explicitSelection?: MachineAdministrationExplicitSelectionPolicy;
        allowSoleCandidate?: boolean;
        initialTarget?: MachineAdministrationTargetV1 | null;
        onTargetCommitted?: () => void;
    }>;
}>;

export type MachineAdministrationTargetSelectionOptions = Readonly<{
    /** Account-owned input keeps both machine choices and execution in its original Home/Account. */
    accountScope?: ServerAccountScope;
    /** Explicit navigation intent. Unknown targets stay selected and unavailable until admitted. */
    initialTarget?: MachineAdministrationTargetV1 | null;
    /** Defer detailed inventory and execution while the consuming surface is idle. */
    enabled?: boolean;
    /**
     * Permit initial target selection: a sole verified machine for ordinary
     * scopes, or a live online machine in the Account Home for Plugins.
     * Consumers that require a person's explicit choice opt out.
     */
    allowSoleCandidate?: boolean;
    /**
     * Which machines an explicit choice may name (default `live`). Consumers that show a machine's
     * last known state and disable its operations while it is away pass `lastKnown`. Automatic
     * initialization still takes only live online candidates.
     */
    explicitSelection?: MachineAdministrationExplicitSelectionPolicy;
    /**
     * Which inventory rows this consumer reads (default `selected`). Once a target is stored, a
     * `selected` reader observes only that Machine's labels and eligibility, so the rest of the
     * fleet does no work while the chooser is closed. `MachineAdministrationTargetSelector` mounts
     * its own `choices` selection when opened and releases it on close.
     */
    rows?: 'choices' | 'selected';
}>;

function useStoredMachineAdministrationTarget(scope: AccountSettingsScope | null, selectionKey: string): MachineAdministrationTargetV1 | null {
    const observed = useMachineAdministrationTargetObservation(scope, selectionKey);
    const select = React.useCallback((settings: Settings) => (
        readSelectedMachineAdministrationTarget(settings.machineAdministrationTargetsLocalV1, selectionKey, observed)
    ), [selectionKey, observed]);
    return useSettingsSelector(select, ['machineAdministrationTargetsLocalV1']);
}

/** Consume the existing choice without mounting a picker or demanding its inventory. */
export function useMachineAdministrationSelectedTarget(selectionKey: string): MachineAdministrationTargetV1 | null {
    const scope = useAccountSettingsScope();
    return useStoredMachineAdministrationTarget(scope, selectionKey);
}

/**
 * Presentation-only canonical Administration rows, without creating a persisted selection. An Account
 * preference keyed by Machine passes its Account, so only that Account's Machines are offered, and
 * reads them only while its Machine list is shown.
 */
export function useMachineAdministrationTargetPickerRows(choice?: Readonly<{ accountScope?: ServerAccountScope; enabled?: boolean }>,
): readonly MachineAdministrationTargetPickerRowV1[] {
    const accountScope = choice?.accountScope;
    const enabled = choice?.enabled;
    const options = React.useMemo(() => choice ? { accountScope, enabled } : undefined,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- one Account is its server and account identity
        [choice !== undefined, accountScope?.serverId, accountScope?.accountId, enabled]);
    return useMachineAdministrationTargetRows(options).pickerRows;
}

/** Retained identities and selectable choices share one inventory projection and explicit resource demand. */
export function useMachineAdministrationTargetRows(options?: Readonly<{
    enabled?: boolean;
    accountScope?: ServerAccountScope;
    onlyMachineId?: string;
    selectedMachineId?: string;
    managedInventoryDemand?: boolean;
}>): Readonly<{
    inventoryRows: readonly MachineAdministrationTargetPickerRowV1[];
    pickerRows: readonly MachineAdministrationTargetPickerRowV1[];
}> {
    const enabled = options?.enabled !== false;
    const onlyMachineId = options?.onlyMachineId;
    const selection = React.useMemo(() => enabled && options?.accountScope
        ? { scope: options.accountScope, machineId: onlyMachineId ?? null } : undefined,
    [enabled, onlyMachineId, options?.accountScope?.serverId, options?.accountScope?.accountId]);
    // A closed named scope keeps its initial choices, but only its selected
    // record's facts can change its presentation. Opening reads the full chooser.
    const selectedMachineId = options?.selectedMachineId;
    const selectFacts = React.useCallback<typeof readMachineAdministrationTargetFacts>((machine, scope, nowMs) =>
        selectedMachineId && machine.id !== selectedMachineId ? [machine.id]
            : readMachineAdministrationTargetFacts(machine, scope, nowMs), [selectedMachineId]);
    const snapshots = useAllProfileMachineInventorySnapshots(enabled, selection, options ? selectFacts : undefined);
    const inventoryRows = useMachineAdministrationInventoryRows(snapshots,
        enabled && options?.managedInventoryDemand !== false, enabled && onlyMachineId === undefined);
    const pickerRows = React.useMemo(() => enabled ? buildMachineAdministrationTargetPickerRows(inventoryRows) : [], [enabled, inventoryRows]);
    return React.useMemo(() => ({ inventoryRows, pickerRows }), [inventoryRows, pickerRows]);
}

const NO_PRESENCE_TARGETS: readonly Readonly<{ serverId: string; machineIds: readonly string[] }>[] = Object.freeze([]);

/** Inventory owns content; the shared presence owner advances only changed availability facts. */
function useMachineAdministrationInventoryRows(snapshots: readonly ServerMachineInventorySnapshotV1[], managedInventoryDemand = true,
    livePresence = true): readonly MachineAdministrationTargetPickerRowV1[] {
    // Keep the resource receipt demanded even when its last choice disappears.
    // The shared list borrows this same loader; it does not issue another census.
    const managedHomes = React.useMemo(() => managedInventoryDemand
        ? snapshots.flatMap(snapshot => snapshot.kind === 'resolved' ? [snapshot.profileId] : []) : [], [managedInventoryDemand, snapshots]);
    const { machinesByEnrolledMachineIdByServerId } = useManagedMachineInventory(managedHomes);
    // Carry the incumbent projection into its next input instead of rebuilding unchanged members.
    const retainedProjection = React.useRef<{
        snapshots: readonly ServerMachineInventorySnapshotV1[];
        rows: readonly MachineAdministrationTargetPickerRowV1[];
    } | null>(null);
    const projection = React.useMemo(() => {
        const current = { snapshots, rows: buildMachineAdministrationCandidateInventoryRowsFromSnapshots({
            snapshots, managedMachinesByServerId: machinesByEnrolledMachineIdByServerId,
            previous: retainedProjection.current ?? undefined,
        }) };
        retainedProjection.current = current;
        return current;
    }, [snapshots, machinesByEnrolledMachineIdByServerId]);
    const targets = React.useMemo(() => livePresence ? snapshots.flatMap(snapshot => snapshot.kind === 'resolved'
        ? [{ serverId: snapshot.profileId, machineIds: snapshot.machines.map(machine => machine.id) }] : []) : NO_PRESENCE_TARGETS,
    [livePresence, snapshots]);
    const readMachines = React.useCallback(() => livePresence ? projection.rows.map(row => row.machine) : [], [livePresence, projection]);
    const readSnapshot = React.useMemo(() => {
        if (!livePresence) return () => projection.rows;
        const scopes = new Map(snapshots.flatMap(snapshot => snapshot.kind === 'resolved'
            ? [[snapshot.profileId, createServerAccountScope(snapshot.serverIdentityId, snapshot.accountId)] as const] : []));
        return (nowMs: number) => {
            const resolveScopeId = captureServerProfileScopeResolver();
            let changed = false;
            const next = projection.rows.map(row => {
                // Presence cannot resurrect a resource the managed owner says is absent.
                if (row.candidate.availability === 'missing') return row;
                const availability = resolveFleetMachineAvailability(scopes.get(row.serverId), row.machine, nowMs, resolveScopeId);
                if (availability === row.candidate.availability) return row;
                changed = true;
                return Object.freeze({ ...row, candidate: Object.freeze({ ...row.candidate, availability }) });
            });
            if (changed) projection.rows = Object.freeze(next);
            return projection.rows;
        };
    }, [livePresence, projection, snapshots]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets);
}

/**
 * Administration's device-local exact target controller. It consumes the raw
 * all-profile machine producer plus its presentation-only warm fallback; it
 * never derives authority from launch lists or presentation row order.
 */
export function useMachineAdministrationTargetSelection(
    selectionKey: string,
    options: MachineAdministrationTargetSelectionOptions = {},
): MachineAdministrationTargetSelectionV1 {
    const enabled = options.enabled !== false;
    const explicitSelection = options.explicitSelection ?? 'live';
    const expectedSettingsScope = useAccountSettingsScope();
    const writeSetting = useSettingActionWriter();
    const selectedTarget = useStoredMachineAdministrationTarget(expectedSettingsScope, selectionKey);
    const activeAccountScope = useActiveServerAccountScope();
    const requestedInitialTarget = options.initialTarget ?? null;
    const initialTargetKey = options.initialTarget === undefined ? undefined : JSON.stringify(requestedInitialTarget);
    // A route overrides this presentation until the person explicitly changes the target.
    const [initialTargetIntentState, setInitialTargetIntentState] = React.useState({ key: initialTargetKey, applied: false, target: requestedInitialTarget });
    let currentInitialTargetIntent = initialTargetIntentState;
    if (currentInitialTargetIntent.key !== initialTargetKey) {
        currentInitialTargetIntent = { key: initialTargetKey, applied: false, target: requestedInitialTarget };
        setInitialTargetIntentState(currentInitialTargetIntent);
    }
    const initialTargetIntent = React.useRef(currentInitialTargetIntent);
    initialTargetIntent.current = currentInitialTargetIntent;
    const initialTarget = currentInitialTargetIntent.target;
    const releaseInitialTarget = React.useCallback(() => {
        const current = initialTargetIntent.current;
        if (current.key !== initialTargetKey || initialTargetKey === undefined || current.applied) return;
        const released = { ...current, applied: true };
        initialTargetIntent.current = released;
        setInitialTargetIntentState(released);
    }, [initialTargetKey]);
    const initialTargetPending = initialTargetKey !== undefined && !initialTargetIntent.current.applied;
    const storedTarget = initialTargetPending ? initialTarget : selectedTarget;
    const selectionRevisionRef = React.useRef<MachineAdministrationSelectionRevisionState>({
        selectionKey,
        target: storedTarget,
        revision: 0,
    });
    selectionRevisionRef.current = advanceMachineAdministrationSelectionRevision(
        selectionRevisionRef.current,
        selectionKey,
        storedTarget,
    );
    const selectedTargetServerMatchesActiveAccount = doesMachineAdministrationTargetMatchActiveAccount({
        target: storedTarget,
        activeAccountServerId: activeAccountScope?.serverId,
    });
    const accountScope = options.accountScope;
    const rowsMode = options.rows ?? 'selected';
    // A selected-row reader reads its stored Machine's row; until one is stored, only every candidate's eligibility to initialize one.
    const selectedRow = rowsMode === 'selected' ? storedTarget : null;
    const inventorySelection = React.useMemo(() => selectedRow
        ? { scope: { serverId: selectedRow.serverIdentityId }, machineId: selectedRow.machineId }
        : accountScope ? { scope: accountScope, machineId: null } : undefined,
    [selectedRow?.serverIdentityId, selectedRow?.machineId, accountScope?.serverId, accountScope?.accountId]);
    const inventorySnapshots = useAllProfileMachineInventorySnapshots(enabled, inventorySelection,
        rowsMode === 'selected' && !storedTarget ? MACHINE_ADMINISTRATION_AUTOMATIC_CHOICE_DEMAND
            : selectionKey === MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers || rowsMode === 'selected'
                ? readMachineAdministrationTargetFacts : undefined);
    // The inventory hook subscribes to saved profiles as well as Machine rows.
    const activeAccountInventoryStatus = activeAccountScope
        ? readMachineInventoryStatus(inventorySnapshots, activeAccountScope.serverId)
        : undefined;
    const snapshots = React.useMemo(() => accountScope ? inventorySnapshots.filter(snapshot => snapshot.kind === 'resolved'
        && snapshot.accountId === accountScope.accountId
        && areServerProfileIdentifiersEquivalent(snapshot.profileId, accountScope.serverId)) : inventorySnapshots,
    [inventorySnapshots, accountScope?.serverId, accountScope?.accountId]);
    const bindings = useServerCredentialAccountScopeBindings(snapshots.flatMap(snapshot => snapshot.kind === 'resolved' ? [snapshot.profileId] : []));
    const resolveScopedTarget = React.useCallback((target: MachineAdministrationTargetV1 | null, options?: MachineAdministrationExecutionTargetOptions) => {
        const binding = [...bindings.values()].find(value => value.isCurrent()
            && target && areServerProfileIdentifiersEquivalent(value.serverId, target.serverIdentityId)
            && (!accountScope || value.scope.accountId === accountScope.accountId
                && areServerProfileIdentifiersEquivalent(value.scope.serverId, accountScope.serverId)));
        return resolveFreshMachineAdministrationExecutionTarget(target, { ...options, accountScope: binding?.scope ?? null });
    }, [bindings, accountScope?.serverId, accountScope?.accountId]);
    // A selected-row reader's snapshot already re-reads its demanded presence; managed inventory and per-row presence belong to the open chooser.
    const inventoryRows = useMachineAdministrationInventoryRows(snapshots, rowsMode !== 'selected', rowsMode !== 'selected');
    const pickerRows = React.useMemo(() => buildMachineAdministrationTargetPickerRows(inventoryRows), [inventoryRows]);
    const candidates = React.useMemo(
        () => Object.freeze(inventoryRows.map((row) => row.candidate)),
        [inventoryRows],
    );
    const allowSoleCandidate = enabled && areMachineAdministrationInventoriesKnown(snapshots)
        && options.allowSoleCandidate !== false && !initialTargetPending;
    const targetInventoryStatus = storedTarget ? readMachineInventoryStatus(snapshots, storedTarget.serverIdentityId) : undefined;
    const targetState = React.useMemo(() => resolveMachineAdministrationTargetState({
        storedTarget,
        candidates,
        allowSoleCandidate,
        readInventoryStatus: () => targetInventoryStatus,
    }), [allowSoleCandidate, candidates, storedTarget, targetInventoryStatus]);
    React.useEffect(() => {
        if (storedTarget || !allowSoleCandidate || targetState.kind !== 'online') return;
        const current = storage.getState();
        if (!expectedSettingsScope || !areAccountSettingsScopesEqual(expectedSettingsScope, current.settingsScope)) return;
        if (readMachineAdministrationTargetPreference(current.settings.machineAdministrationTargetsLocalV1, selectionKey)) return;
        rememberMachineAdministrationTargetObservation(expectedSettingsScope, selectionKey, targetState.target);
    }, [allowSoleCandidate, expectedSettingsScope, selectionKey, storedTarget, targetState]);

    const selectTarget = React.useCallback((target: MachineAdministrationTargetV1) => {
        const candidate = candidates.find((item) => (
            item.target.serverIdentityId === target.serverIdentityId
            && item.target.machineId === target.machineId
        ));
        if (!candidate || !isMachineAdministrationCandidateExplicitlySelectable(candidate, explicitSelection)) return;
        const current = storage.getState();
        if (!expectedSettingsScope || !areAccountSettingsScopesEqual(expectedSettingsScope, current.settingsScope)) return;
        const operation = writeSetting({ anchor: 'machines.administrationTarget', key: selectionKey }, candidate.target)
            .then(result => { if (result.ok) releaseInitialTarget(); });
        fireAndForget(operation, { tag: 'administration.target.select' });
        return operation;
    }, [candidates, expectedSettingsScope, explicitSelection, releaseInitialTarget, selectionKey, writeSetting]);

    const clearTarget = React.useCallback(() => {
        const current = storage.getState();
        if (!expectedSettingsScope || !areAccountSettingsScopesEqual(expectedSettingsScope, current.settingsScope)) return;
        const operation = writeSetting({ anchor: 'machines.administrationTarget', key: selectionKey }, null)
            .then(result => { if (result.ok) releaseInitialTarget(); });
        fireAndForget(operation, { tag: 'administration.target.clear' });
        return operation;
    }, [expectedSettingsScope, releaseInitialTarget, selectionKey, writeSetting]);

    const resolveExecutionTarget = React.useCallback((options?: MachineAdministrationExecutionTargetOptions) => {
        if (!enabled) return null;
        if (initialTargetIntent.current.key !== initialTargetKey) return null;
        const target = initialTargetKey !== undefined && !initialTargetIntent.current.applied
            ? initialTarget : readSelectedMachineAdministrationTarget(storage.getState().settings.machineAdministrationTargetsLocalV1, selectionKey,
                readMachineAdministrationTargetObservation(expectedSettingsScope, selectionKey));
        selectionRevisionRef.current = advanceMachineAdministrationSelectionRevision(
            selectionRevisionRef.current,
            selectionKey,
            target,
        );
        const resolved = resolveScopedTarget(target, options);
        return resolved === null
            ? null
            : Object.freeze({
                ...resolved,
                selectionRevision: selectionRevisionRef.current.revision,
            });
    }, [enabled, expectedSettingsScope, initialTarget, initialTargetKey, selectionKey, resolveScopedTarget]);

    const choicesSource = React.useMemo(() => (
        rowsMode === 'selected'
            ? Object.freeze({
                selectionKey,
                accountScope,
                explicitSelection,
                allowSoleCandidate: options.allowSoleCandidate,
                initialTarget: options.initialTarget,
                onTargetCommitted: releaseInitialTarget,
            })
            : undefined
    ), [
        accountScope,
        explicitSelection,
        options.allowSoleCandidate,
        options.initialTarget,
        releaseInitialTarget,
        rowsMode,
        selectionKey,
    ]);

    return React.useMemo(() => ({
        candidates,
        pickerRows,
        activeAccountInventoryStatus,
        state: targetState,
        selectedTarget: storedTarget,
        selectedTargetServerMatchesActiveAccount,
        canExecute: enabled && resolveScopedTarget(storedTarget) !== null,
        selectTarget,
        clearTarget,
        resolveExecutionTarget,
        ...(choicesSource ? { choicesSource } : {}),
    }), [
        enabled,
        activeAccountInventoryStatus,
        candidates,
        choicesSource,
        clearTarget,
        pickerRows,
        resolveExecutionTarget,
        selectTarget,
        selectedTargetServerMatchesActiveAccount,
        storedTarget,
        targetState,
        resolveScopedTarget,
    ]);
}

/**
 * Acquire `choices` demand only while a chooser is actually open, through the canonical
 * selection owner, and release it when the chooser closes. Callers that already supply
 * `rows: 'choices'` or a custom selection object keep it without attaching a second hook.
 */
export function useOpenTargetSelectionChoices(
    selection: MachineAdministrationTargetSelectionV1,
    options?: Readonly<{ enabled: boolean; accountScope?: ServerAccountScope }>,
): MachineAdministrationTargetSelectionV1 {
    const source = options?.enabled === false ? undefined : selection.choicesSource;
    const accountScope = options?.accountScope ?? source?.accountScope;
    const opened = useMachineAdministrationTargetSelection(source?.selectionKey ?? '', {
        enabled: source !== undefined,
        rows: 'choices',
        ...(accountScope !== undefined ? { accountScope } : {}),
        ...(source?.explicitSelection !== undefined ? { explicitSelection: source.explicitSelection } : {}),
        ...(source?.allowSoleCandidate !== undefined ? { allowSoleCandidate: source.allowSoleCandidate } : {}),
        ...(source?.initialTarget !== undefined ? { initialTarget: source.initialTarget } : {}),
    });
    const onTargetCommitted = source?.onTargetCommitted;
    const selectFromChoices = opened.selectTarget;
    const selectTarget = React.useCallback((target: MachineAdministrationTargetV1) => {
        const result = selectFromChoices(target) as unknown;
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
            void (result as PromiseLike<unknown>).then(() => onTargetCommitted?.());
        } else {
            onTargetCommitted?.();
        }
    }, [onTargetCommitted, selectFromChoices]);
    return React.useMemo(() => (
        source === undefined
            ? selection
            : {
                ...opened,
                selectTarget,
            }
    ), [opened, selectTarget, selection, source]);
}
