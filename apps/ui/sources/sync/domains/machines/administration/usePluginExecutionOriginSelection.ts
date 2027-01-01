import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import * as React from 'react';
import { t } from '@/text';
import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { CurrentUiContextPluginExecutionOriginCommand } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { arePluginMachineExecutionOriginsEqual, getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { type PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { type ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginExecutionOriginActionOutputSchemas, type PluginExecutionOriginActionId, type PluginExecutionOriginUnavailableResult } from '@happier-dev/protocol/actions/pluginExecutionOriginActionFamily';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { captureServerProfileScopeResolver, getServerProfileById, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { useAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/useMachineInventorySnapshots';
import { useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { classifyUnavailablePluginRelease, usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { storage } from '@/sync/domains/state/storageStore';
import {
    type OneShotAccountSettingsMutationResult,
} from '@/sync/engine/settings/syncSettings';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useActiveServerAccountScope, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';

import {
    resolvePluginMachineMaterializationValidation,
    readPluginMachineMaterializations,
    combinePluginMachineExecutionOriginCandidates,
    resolvePluginMachineExecutionOriginState,
    resolvePluginMachineProjectionTarget,
    getPluginExecutionOriginCandidateOrigin,
    getPluginExecutionOriginCandidateVersion,
    isPluginMachineExecutionOriginCandidateSelectable,
    type PluginMachineExecutionOriginStateV1,
    type PluginMachineExecutionOriginRejectionV1,
    type PluginMachineReleaseClassificationV1,
    type PluginMachineSourceExecutionOriginCandidateV1,
    type PluginExecutionOriginCandidateV1,
    type PluginExecutionOriginContextualTarget,
} from './pluginExecutionOrigin';
import { executionOriginMachineSnapshotPublication, EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION,
    type ExecutionOriginMachineSnapshotSelection, type ExecutionOriginMachineSnapshotConnection,
    type PluginExecutionOriginDescriptiveInputs } from './pluginExecutionOriginMachineSnapshots';
import { readPluginExecutionOriginAutomaticHints } from './pluginExecutionOriginAutomaticHints';
export { readPluginExecutionOriginAutomaticHints } from './pluginExecutionOriginAutomaticHints';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readCurrentPluginMachineExecutionTargetPreference, readPluginMachineExecutionLastUsedTarget, readPluginMachineExecutionTargetPreference,
    rememberPluginMachineExecutionOriginUse, usePluginMachineExecutionTargetPreference } from './selectionPreferences';
import { readMachineRequestReachabilityRevision } from '@/sync/domains/machines/reachability/machineReachability';
import { readMachinePresenceRevision } from '@/sync/domains/machines/machineActivity';
import { useMachineAdministrationTargetObservation } from '@/sync/domains/state/machineAdministrationUiState';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { readLocalDaemonSharedState, subscribeLocalDaemonSharedState } from '@/components/settings/machines/localControl/localDaemonSharedState';
import type { LocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { buildMachineAdministrationCandidatesFromSnapshots } from './targetState';
import type { MachineAdministrationCandidateV1 } from './targetSelection';
import {
    resolveFreshMachineAdministrationExecutionTarget,
    type FreshMachineAdministrationExecutionTargetV1,
} from './useTargetSelection';

export type FreshPluginMachineExecutionOriginV1 = Readonly<{
    origin: PluginMachineExecutionOriginV1;
    materialization?: PluginMachineMaterializationV1;
    source?: PluginMachineSourceExecutionOriginCandidateV1['source'];
    machineTarget: FreshMachineAdministrationExecutionTargetV1;
    /** UI-local fence for origin selection changes, including A -> B -> A. */
    selectionRevision?: number;
}>;

type PluginExecutionOriginSelectionRevisionState = Readonly<{
    pluginId: string;
    origin: PluginMachineExecutionOriginV1 | null;
    target?: MachineAdministrationTargetV1 | null;
    revision: number;
}>;

const EMPTY_EXECUTION_ORIGIN_MATERIALIZATIONS: readonly PluginMachineMaterializationV1[] = Object.freeze([]);
const EMPTY_EXECUTION_ORIGIN_SOURCES: readonly PluginMachineSourceExecutionOriginCandidateV1[] = Object.freeze([]);
const EMPTY_PLUGIN_EXECUTION_CANDIDATES: readonly PluginExecutionOriginCandidateV1[] = Object.freeze([]);
const EMPTY_PLUGIN_EXECUTION_STATE: PluginMachineExecutionOriginStateV1 = Object.freeze({ kind: 'selectionRequired', candidates: EMPTY_PLUGIN_EXECUTION_CANDIDATES });
const EMPTY_MACHINE_CANDIDATES: readonly MachineAdministrationCandidateV1[] = Object.freeze([]);
const EMPTY_RELEVANT_HOMES: readonly (string | null | undefined)[] = Object.freeze([]);
const EMPTY_BINDING_LIFETIMES: readonly ServerCredentialAccountScopeBinding[] = Object.freeze([]);

function sameStringList(left: readonly (string | null | undefined)[], right: readonly (string | null | undefined)[]): boolean {
    return left === right || (left.length === right.length && left.every((value, index) => value === right[index]));
}

function sameAccountScopeMap(
    left: ReadonlyMap<string, Readonly<{ serverId: string; accountId: string }>>,
    right: ReadonlyMap<string, Readonly<{ serverId: string; accountId: string }>>,
): boolean {
    if (left === right) return true;
    if (left.size !== right.size) return false;
    for (const [key, value] of left) {
        const other = right.get(key);
        if (!other || other.serverId !== value.serverId || other.accountId !== value.accountId) return false;
    }
    return true;
}

function sameBindingLifetimes(
    left: readonly ServerCredentialAccountScopeBinding[],
    right: readonly ServerCredentialAccountScopeBinding[],
): boolean {
    return left === right || (left.length === right.length && left.every((value, index) => value === right[index]));
}

function observedOrigin(snapshot: ExecutionOriginMachineSnapshotSelection): PluginMachineExecutionOriginV1 | null {
    const state = snapshot.selection?.state;
    return state?.kind === 'selected' ? state.origin : state?.kind === 'unavailable' ? state.storedOrigin : null;
}

function sameObservedOrigins(left: ExecutionOriginMachineSnapshotSelection, right: ExecutionOriginMachineSnapshotSelection): boolean {
    if ((left.selection?.loading ?? true) !== (right.selection?.loading ?? true)) return false;
    const beforeTarget = left.selection?.projectionTarget;
    const afterTarget = right.selection?.projectionTarget;
    if (beforeTarget?.serverIdentityId !== afterTarget?.serverIdentityId || beforeTarget?.machineId !== afterTarget?.machineId) return false;
    const leftOrigin = observedOrigin(left);
    const rightOrigin = observedOrigin(right);
    if (leftOrigin === null ? rightOrigin !== null : rightOrigin === null || !arePluginMachineExecutionOriginsEqual(leftOrigin, rightOrigin)) return false;
    const selectable = (snapshot: ExecutionOriginMachineSnapshotSelection) => (snapshot.selection?.candidates ?? EMPTY_PLUGIN_EXECUTION_CANDIDATES)
        .filter(isPluginMachineExecutionOriginCandidateSelectable).map(getPluginExecutionOriginCandidateOrigin);
    const before = selectable(left);
    const after = selectable(right);
    return before.length === after.length && before.every((origin, index) => arePluginMachineExecutionOriginsEqual(origin, after[index]!));
}

function usePluginExecutionOriginMachineSnapshots(params: Readonly<{
    enabled: boolean;
    pluginId: string;
    materializations: readonly PluginMachineMaterializationV1[];
    sources: readonly PluginMachineSourceExecutionOriginCandidateV1[];
    readinessServerIdentityId?: string;
    selection?: PluginExecutionOriginDescriptiveInputs;
    observeOriginsOnly?: boolean;
    accountLifetime?: ServerAccountScopeLifetime;
}>): ExecutionOriginMachineSnapshotSelection {
    const { observeOriginsOnly = false } = params;
    const focusedServerId = useActiveServerSnapshot().serverId;
    const activeServerId = params.accountLifetime?.scope.serverId ?? focusedServerId;
    const focusedAccountScope = useActiveServerAccountScope(params.accountLifetime ? null : activeServerId);
    const activeAccountScope = params.accountLifetime?.scope ?? focusedAccountScope;
    const profilesGeneration = useServerProfilesGeneration();
    const profiles = React.useMemo(() => listServerProfiles(), [profilesGeneration]);
    const activeHome = activeAccountScope && getServerProfileById(activeAccountScope.serverId)?.serverIdentityId;
    // Only a supplying or explicitly remembered Home can affect this plugin's
    // execution. Unrelated credential resolutions must not wake every reporter.
    // The active Home already uses Sync's admitted Account below.
    const rememberedHome = params.accountLifetime ? undefined
        : readPluginMachineExecutionTargetPreference(activeAccountScope, params.pluginId)?.serverIdentityId;
    const relevantHomesRef = React.useRef<readonly (string | null | undefined)[]>(EMPTY_RELEVANT_HOMES);
    const relevantHomes = React.useMemo(() => {
        if (!params.enabled) {
            relevantHomesRef.current = EMPTY_RELEVANT_HOMES;
            return EMPTY_RELEVANT_HOMES;
        }
        const relevantServerIdentityIds = new Set([
            params.readinessServerIdentityId
                ?? rememberedHome
                ?? getServerProfileById(activeServerId)?.serverIdentityId,
            ...readPluginMachineMaterializations(params.materializations, params.pluginId).map(entry => entry.serverIdentityId),
            ...params.sources.filter(entry => getPluginMachineExecutionOriginRef(entry.source.origin).pluginId === params.pluginId).map(entry => entry.source.origin.serverIdentityId),
        ]);
        const next = (params.accountLifetime ? [] : profiles)
            .filter(profile => profile.serverIdentityId !== activeHome && relevantServerIdentityIds.has(profile.serverIdentityId))
            .map(profile => profile.serverIdentityId);
        const normalized = next.length === 0 ? EMPTY_RELEVANT_HOMES : next;
        if (sameStringList(relevantHomesRef.current, normalized)) return relevantHomesRef.current;
        relevantHomesRef.current = normalized;
        return normalized;
    }, [params.accountLifetime, params.enabled, params.pluginId, params.readinessServerIdentityId, params.materializations, params.sources,
        rememberedHome, activeServerId, activeHome, profiles]);
    const bindings = useServerCredentialAccountScopeBindings(relevantHomes);
    const accountScopesRef = React.useRef<Map<string, Readonly<{ serverId: string; accountId: string }>>>(new Map());
    const accountScopesByServerId = React.useMemo(() => {
        const scopes = new Map([...bindings].flatMap(([serverId, binding]) =>
            binding.isCurrent() ? [[serverId, binding.scope] as const] : []));
        // The focused Account is already admitted by Sync, just as invocation
        // uses it. A page remount must not withdraw that authority while its
        // separate credential/picker readers initialize. Other Homes still
        // require their own current credential bindings.
        const currentActiveHome = activeAccountScope && getServerProfileById(activeAccountScope.serverId)?.serverIdentityId;
        if (activeAccountScope && currentActiveHome) scopes.set(currentActiveHome, { serverId: currentActiveHome, accountId: activeAccountScope.accountId });
        if (sameAccountScopeMap(accountScopesRef.current, scopes)) return accountScopesRef.current;
        accountScopesRef.current = scopes;
        return scopes;
    }, [activeAccountScope, bindings, profiles]);
    const accountLifetime = params.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    const bindingLifetimesRef = React.useRef<readonly ServerCredentialAccountScopeBinding[]>(EMPTY_BINDING_LIFETIMES);
    const bindingLifetimes = React.useMemo(() => {
        const next = bindings.size === 0 ? EMPTY_BINDING_LIFETIMES : [...bindings.values()];
        if (sameBindingLifetimes(bindingLifetimesRef.current, next)) return bindingLifetimesRef.current;
        bindingLifetimesRef.current = next;
        return next;
    }, [bindings]);
    const snapshots = React.useMemo(() => {
        let connection: ExecutionOriginMachineSnapshotConnection | null = null;
        const listeners = new Set<() => void>();
        // Account capture may retire an incumbent while a sibling renders.
        // The owner withdraws synchronously; only React notification is deferred.
        const notify = () => {
            for (const listener of listeners) queueMicrotask(() => { if (listeners.has(listener)) listener(); });
        };
        // An origins-only observer reads readiness, the selected origin, and the
        // selectable origins. React wakes it only when that projection changes.
        let delivered: ExecutionOriginMachineSnapshotSelection | null = null;
        let deliveredFrom: ExecutionOriginMachineSnapshotSelection | null = null;
        const getDelivered = () => {
            const snapshot = connection?.getSnapshot() ?? EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION;
            if (!observeOriginsOnly) return snapshot;
            if (snapshot === deliveredFrom && delivered) return delivered;
            deliveredFrom = snapshot;
            if (delivered && sameObservedOrigins(delivered, snapshot)) return delivered;
            delivered = snapshot;
            return snapshot;
        };
        return {
            get: getDelivered,
            read: () => connection?.readCurrent() ?? EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION,
            subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
            publish(inputs: Parameters<typeof executionOriginMachineSnapshotPublication.connect>[0] | null) {
                if (inputs) {
                    if (connection) connection.updateInputs(inputs);
                    else connection = executionOriginMachineSnapshotPublication.connect(inputs, notify);
                } else {
                    const previous = connection?.getSnapshot() ?? EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION;
                    connection?.dispose(); connection = null;
                    if (previous !== EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION) notify();
                }
            },
            dispose() { connection?.dispose(); connection = null; },
        };
    }, [params.pluginId, params.readinessServerIdentityId, activeServerId, observeOriginsOnly]);
    React.useLayoutEffect(() => {
        snapshots.publish(params.enabled ? { ...params, activeServerId, profiles, profilesGeneration,
            accountScopesByServerId, accountLifetime, bindings: bindingLifetimes } : null);
    }, [snapshots, activeServerId, params.accountLifetime, params.enabled, params.materializations, params.pluginId, params.sources,
        params.readinessServerIdentityId, params.selection, profiles, profilesGeneration, accountScopesByServerId, accountLifetime, bindingLifetimes]);
    React.useLayoutEffect(() => () => snapshots.dispose(), [snapshots]);
    React.useSyncExternalStore(snapshots.subscribe, snapshots.get, snapshots.get);
    return params.enabled ? snapshots.read() : EMPTY_EXECUTION_ORIGIN_MACHINE_SELECTION;
}

export function advancePluginExecutionOriginSelectionRevision(
    previous: PluginExecutionOriginSelectionRevisionState,
    pluginId: string,
    origin: PluginMachineExecutionOriginV1 | null,
    target: MachineAdministrationTargetV1 | null = null,
): PluginExecutionOriginSelectionRevisionState {
    const unchanged = previous.pluginId === pluginId
        && previous.target?.serverIdentityId === target?.serverIdentityId
        && previous.target?.machineId === target?.machineId
        && (
            previous.origin === null
                ? origin === null
                : origin !== null && arePluginMachineExecutionOriginsEqual(previous.origin, origin)
        );
    return unchanged
        ? previous
        : Object.freeze({ pluginId, origin, target, revision: previous.revision + 1 });
}

type FreshPluginExecutionOriginParams = Readonly<{
    pluginId: string;
    origin: PluginMachineExecutionOriginV1 | null;
    accountLifetime?: ServerAccountScopeLifetime;
    storedTarget?: MachineAdministrationTargetV1 | null;
    reader: PluginAccountAvailabilityReader | null;
    classifyRelease: (materialization: PluginMachineMaterializationV1) => PluginMachineReleaseClassificationV1;
    sourceCandidates?: readonly PluginMachineSourceExecutionOriginCandidateV1[];
    machineRejections?: readonly PluginMachineExecutionOriginRejectionV1[];
    declaredDefaultOrigins?: readonly PluginMachineExecutionOriginV1[];
    autoPick?: boolean;
    renderedVersion?: string;
    contextualTarget?: PluginExecutionOriginContextualTarget | null;
}>;

/** Invocation-time candidates over the same Availability and raw machine owners. */
export function readFreshPluginMachineExecutionOriginCandidates(params: FreshPluginExecutionOriginParams): readonly PluginExecutionOriginCandidateV1[] {
    const admission = params.reader?.readMaterializations(params.pluginId);
    const options = params.accountLifetime ? { accountScope: params.accountLifetime.scope } : undefined;
    const materializationCandidates = admission?.kind === 'available'
        ? readPluginMachineMaterializations(admission.materializations, params.pluginId).map((materialization) => {
            const release = params.classifyRelease(materialization);
            const machineRejection = !resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: materialization.serverIdentityId, machineId: materialization.machineId }, options)
                ? 'offline' : params.machineRejections?.find(entry => entry.serverIdentityId === materialization.serverIdentityId
                    && entry.machineId === materialization.machineId)?.reason ?? null;
            return { materialization, ...release, validation: resolvePluginMachineMaterializationValidation({ materialization, release, machineRejection }) };
        }) : [];
    const sourceCandidates = (params.sourceCandidates ?? []).filter(candidate => getPluginMachineExecutionOriginRef(candidate.source.origin).pluginId === params.pluginId)
        .map((candidate): PluginMachineSourceExecutionOriginCandidateV1 => {
        const origin = candidate.source.origin;
        const machineTarget = resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: origin.serverIdentityId, machineId: getPluginMachineExecutionOriginRef(origin).machineId }, options);
        return machineTarget ? candidate : { ...candidate, validation: { kind: 'rejected', reason: 'offline' } };
    });
    return combinePluginMachineExecutionOriginCandidates(materializationCandidates, sourceCandidates);
}

/**
 * Every input the election and its Machine admission read, as the owners' current objects and revisions:
 * inventory rows (lock, revocation, replacement), list status, profiles, Account scope, request
 * reachability and presence. Equal entries mean both would answer the same. Presence enters as the
 * presence owner's revision, which also publishes a client-side grace lapse.
 */
function readFreshPluginExecutionOriginInputs(params: FreshPluginExecutionOriginParams,
    lifetime: unknown, settingsScope: unknown): readonly unknown[] {
    const state = storage.getState();
    const scope = params.accountLifetime?.scope ?? getActiveServerAccountScope();
    return [lifetime, settingsScope, params.accountLifetime ? null : state.settingsScope,
        params.accountLifetime ? null : readPluginMachineExecutionTargetPreference(scope, params.pluginId),
        params.pluginId, params.origin, params.reader, params.reader?.readMaterializations(params.pluginId), params.reader?.readInstalledPlugins(),
        params.classifyRelease, params.sourceCandidates, params.machineRejections, params.declaredDefaultOrigins,
        params.autoPick, params.renderedVersion, params.contextualTarget, scope, captureServerProfileScopeResolver(),
        executionOriginMachineSnapshotPublication.readAutomaticOrigin(params.pluginId, params.accountLifetime ?? captureActiveServerAccountScopeLifetime()),
        state.machines, state.machineListByServerId, state.machineListStatusByServerId,
        readMachineRequestReachabilityRevision(), readMachinePresenceRevision(),
        readLocalDaemonSharedState<LocalDaemonStatusData>(getSystemTasksRunner()).status,
        JSON.stringify(readPluginMachineExecutionLastUsedTarget(scope, params.pluginId))];
}

function sameFreshPluginExecutionOriginInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
    return left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

const readInstallationId = (machine: Machine | null) => machine?.installationId;
const CONTEXTUAL_TARGET_UNAVAILABLE = Object.freeze({ code: 'contextual_target_unavailable', phase: 'selection',
    retryable: false } as const satisfies PluginExecutionOriginUnavailableResult['reason']);

function matchesContextualInstallation(target: PluginExecutionOriginContextualTarget | null | undefined,
    installationId: ReturnType<typeof readInstallationId>): boolean {
    return target?.installationId === undefined || target.installationId === installationId;
}

function readFreshPluginExecutionOriginElection(params: FreshPluginExecutionOriginParams): Parameters<typeof resolvePluginMachineExecutionOriginState>[0] {
    const candidates = readFreshPluginMachineExecutionOriginCandidates(params);
    const admission = params.reader?.readMaterializations(params.pluginId);
    return { pluginId: params.pluginId, storedOrigin: params.origin,
        automaticOrigin: executionOriginMachineSnapshotPublication.readAutomaticOrigin(params.pluginId, params.accountLifetime ?? captureActiveServerAccountScopeLifetime()),
        storedTarget: params.storedTarget, homeServerIdentityId: getServerProfileById(params.accountLifetime?.scope.serverId ?? getActiveServerAccountScope()?.serverId ?? '')?.serverIdentityId,
        candidates, declaredDefaultOrigins: params.declaredDefaultOrigins, contextualTarget: params.contextualTarget,
        autoPick: params.autoPick, renderedVersion: params.renderedVersion,
        ...readPluginExecutionOriginAutomaticHints(params.pluginId, candidates, undefined,
            admission?.kind === 'available' ? admission.materializations : [], params.reader?.readInstalledPlugins()) };
}

/** Invocation-time closure over the current Availability and raw machine owners. */
export function resolveFreshPluginMachineExecutionOrigin(params: FreshPluginExecutionOriginParams): FreshPluginMachineExecutionOriginV1 | null {
    if (params.accountLifetime?.isCurrent() === false) return null;
    const state = resolvePluginMachineExecutionOriginState(readFreshPluginExecutionOriginElection(params));
    if (state.kind !== 'selected') return null;
    const origin = state.origin;
    const machineTarget = resolveFreshMachineAdministrationExecutionTarget({
        serverIdentityId: origin.serverIdentityId,
        machineId: getPluginMachineExecutionOriginRef(origin).machineId,
    }, params.accountLifetime ? { accountScope: params.accountLifetime.scope } : undefined);
    if (!machineTarget || !matchesContextualInstallation(params.contextualTarget, readInstallationId(machineTarget.machine))) return null;
    return Object.freeze({ origin, ...('source' in state.candidate ? { source: state.candidate.source } : { materialization: state.candidate.materialization }), machineTarget });
}

export type PluginMachineExecutionOriginSelectionV1 = Readonly<{
    candidates: readonly PluginExecutionOriginCandidateV1[];
    machineCandidates?: readonly MachineAdministrationCandidateV1[];
    state: PluginMachineExecutionOriginStateV1;
    selectedOrigin: PluginMachineExecutionOriginV1 | null;
    /** Descriptive acquisition intent; this grants no execution authority. */
    projectionTarget?: MachineAdministrationTargetV1 | null;
    readActionProjectionTarget: () => MachineAdministrationTargetV1 | null;
    /** Explicit device/Home Machine intent survives an unavailable current source. */
    storedTarget?: MachineAdministrationTargetV1 | null;
    /** A route fixed to an exact installation could not establish that installation. */
    contextualTargetRefusal?: typeof CONTEXTUAL_TARGET_UNAVAILABLE;
    /** Account availability has not been read yet: "no Machine" is not yet an answer. */
    loading: boolean;
    canExecute: boolean;
    selectOrigin: (origin: PluginMachineExecutionOriginV1) => Promise<PluginExecutionOriginSelectionMutationResult>;
    clearOrigin: () => Promise<PluginExecutionOriginSelectionMutationResult>;
    /** Currentness inspection uses recordUse:false; invocation records the existing last-use hint. */
    resolveExecutionOrigin: (options?: Readonly<{ recordUse?: boolean }>) => FreshPluginMachineExecutionOriginV1 | null;
}>;

export type PluginExecutionOriginSelectionMutationResult =
    | OneShotAccountSettingsMutationResult<void>
    | Readonly<{ status: 'applied'; value: void }>
    | Readonly<{ status: 'unavailable' }>
    /** The front door refused the save; the owner's typed code reaches the presenter unchanged. */
    | Readonly<{ status: 'refused'; errorCode: string }>
    | PluginExecutionOriginPreferenceApproval;

export type PluginExecutionOriginPreferenceApproval = Readonly<{
    status: 'approvalPending';
    scope: AccountSettingsScope;
    input: unknown;
    approval: ActionApprovalRequestCreatedResult & Readonly<{
        actionId: Exclude<PluginExecutionOriginActionId, 'plugins.execution_origin.list'>;
    }>;
}>;

/**
 * Exact plugin-origin selection over the canonical Account Availability
 * reader. Artifact release classification is a required dependency, keeping
 * immutable-content and compatibility authority out of Administration.
 */
export function usePluginMachineExecutionOriginSelection(params: Readonly<{
    pluginId: string;
    accountLifetime?: ServerAccountScopeLifetime;
    classifyRelease?: (materialization: PluginMachineMaterializationV1) => PluginMachineReleaseClassificationV1;
    enabled?: boolean;
    sourceCandidates?: readonly PluginMachineSourceExecutionOriginCandidateV1[];
    readSourceCandidates?: () => readonly PluginMachineSourceExecutionOriginCandidateV1[];
    /** Known installations whose canonical runtime describe has not answered yet. */
    establishingTargets?: readonly MachineAdministrationTargetV1[];
    machineRejections?: readonly PluginMachineExecutionOriginRejectionV1[];
    readMachineRejections?: () => readonly PluginMachineExecutionOriginRejectionV1[];
    declaredDefaultOrigins?: readonly PluginMachineExecutionOriginV1[];
    autoPick?: boolean;
    renderedVersion?: string;
    readDeclaredDefaultOrigins?: () => readonly PluginMachineExecutionOriginV1[];
    /** Renderless app-shell consumers do not subscribe to machine labels or heartbeat timestamps. */
    includeMachineCandidates?: boolean;
    /** Notify the consumer of readiness, the selected origin, and selectable origin changes. */
    observeOriginsOnly?: boolean;
    contextualTarget?: PluginExecutionOriginContextualTarget | null;
    /** Exact placement supplied by the open data source. Null while its placement is being read. */
    automaticPlacement?: PluginExecutionOriginContextualTarget | null;
}>): PluginMachineExecutionOriginSelectionV1 {
    const enabled = params.enabled !== false;
    const observeOriginsOnly = params.observeOriginsOnly === true;
    const addressed = params.accountLifetime;
    const reader = usePluginAccountAvailabilityReader(addressed?.scope, params.pluginId, { enabled, exact: true });
    const classifyRelease = params.classifyRelease ?? reader?.classifyRelease ?? classifyUnavailablePluginRelease;
    const availabilityRevision = reader?.getObservationSnapshot(params.pluginId) ?? null;
    const materializationAdmission = React.useMemo(
        () => enabled ? reader?.readMaterializations(params.pluginId) ?? null : null,
        [enabled, reader, params.pluginId, availabilityRevision],
    );
    const availabilityNotLoaded = enabled && (reader === null || (materializationAdmission?.kind === 'unavailable'
        && materializationAdmission.code === 'account_availability_not_loaded'));
    const includeMachineCandidates = params.includeMachineCandidates !== false;
    const materializations = materializationAdmission?.kind === 'available'
        ? materializationAdmission.materializations : EMPTY_EXECUTION_ORIGIN_MATERIALIZATIONS;
    const sources = params.sourceCandidates ?? EMPTY_EXECUTION_ORIGIN_SOURCES;
    const presentationMachineSnapshots = useAllProfileMachineInventorySnapshots(enabled && includeMachineCandidates && !addressed);
    const machineCandidates = React.useMemo(() => enabled && includeMachineCandidates && !addressed
        ? buildMachineAdministrationCandidatesFromSnapshots({ snapshots: presentationMachineSnapshots })
        : EMPTY_MACHINE_CANDIDATES, [addressed, enabled, includeMachineCandidates, presentationMachineSnapshots]);
    const focusedSettingsScope = useAccountSettingsScope();
    const expectedSettingsScope = addressed ? null : focusedSettingsScope;
    const storedTarget = usePluginMachineExecutionTargetPreference(
        params.contextualTarget === undefined ? expectedSettingsScope : null,
        params.pluginId,
    );
    const expectedAccountLifetime = addressed ?? captureActiveServerAccountScopeLifetime();
    const homeServerIdentityId = getServerProfileById(addressed?.scope.serverId ?? expectedSettingsScope?.serverId ?? '')?.serverIdentityId;
    // `pluginExecutionOriginMachineSnapshots` already subscribes to `plugin.lastRunOn:${pluginId}`
    // and filters through `sameObservedOrigins`. Origins-only reporters never read `canExecute`
    // and must not re-render on last-used-target writes that leave observed origins unchanged.
    const lastUsedTarget = useMachineAdministrationTargetObservation(
        enabled && !observeOriginsOnly ? expectedSettingsScope : null,
        `plugin.lastRunOn:${params.pluginId}`,
    );
    const localRunner = getSystemTasksRunner();
    const localStatus = React.useSyncExternalStore(
        React.useCallback(listener => enabled ? subscribeLocalDaemonSharedState(localRunner, listener) : () => {}, [enabled, localRunner]),
        React.useCallback(() => enabled ? readLocalDaemonSharedState<LocalDaemonStatusData>(localRunner).status : null, [enabled, localRunner]),
    );
    const [contextualChoice, setContextualChoice] = React.useState<Readonly<{
        pluginId: string;
        target: PluginExecutionOriginContextualTarget;
        accountLifetime: typeof expectedAccountLifetime;
        origin: PluginMachineExecutionOriginV1;
    }> | null>(null);
    const automaticPlacement = params.automaticPlacement;
    const choosePlacement = React.useCallback((pin: MachineAdministrationTargetV1 | null | undefined) => {
        if (params.contextualTarget !== undefined) return params.contextualTarget;
        if (automaticPlacement === null) return null;
        // A deliberate pin to another computer takes precedence. A pin to
        // this computer still requires the source's installation.
        return !pin || (pin.serverIdentityId === automaticPlacement?.serverIdentityId
            && pin.machineId === automaticPlacement?.machineId) ? automaticPlacement : undefined;
    }, [automaticPlacement, params.contextualTarget]);
    const placement = choosePlacement(storedTarget);
    const fixedTarget = enabled && placement?.installationId !== undefined ? placement : null;
    const installationId = useServerScopedMachine(fixedTarget?.serverIdentityId, fixedTarget?.machineId, readInstallationId);
    const hasContextualChoice = Boolean(params.contextualTarget && params.contextualTarget.installationId === undefined && contextualChoice
        && contextualChoice.pluginId === params.pluginId
        && contextualChoice.accountLifetime === expectedAccountLifetime
        && contextualChoice.target.serverIdentityId === params.contextualTarget.serverIdentityId
        && contextualChoice.target.machineId === params.contextualTarget.machineId);
    const contextualChoiceRef = React.useRef(contextualChoice);
    contextualChoiceRef.current = contextualChoice;
    const storedOrigin = params.contextualTarget !== undefined
        ? hasContextualChoice ? contextualChoice!.origin : null
        : null;
    const contextualTarget = hasContextualChoice ? undefined
        : matchesContextualInstallation(fixedTarget, installationId) ? placement : null;
    const contextualTargetRefusal = fixedTarget && contextualTarget === null ? CONTEXTUAL_TARGET_UNAVAILABLE : undefined;
    const selectionRevisionRef = React.useRef<PluginExecutionOriginSelectionRevisionState>({
        pluginId: params.pluginId,
        origin: storedOrigin,
        revision: 0,
    });
    selectionRevisionRef.current = advancePluginExecutionOriginSelectionRevision(
        selectionRevisionRef.current,
        params.pluginId,
        storedOrigin,
        storedTarget,
    );
    const installedPlugins = React.useMemo(() => reader?.readInstalledPlugins(), [reader, availabilityRevision]);
    const descriptiveInputs = React.useMemo<PluginExecutionOriginDescriptiveInputs>(() => ({
        availabilityRevision, installedPlugins, classifyRelease, storedOrigin, contextualTarget,
        homeServerIdentityId, useFocusedPreference: !addressed,
        machineRejections: params.machineRejections, declaredDefaultOrigins: params.declaredDefaultOrigins,
        establishingTargets: params.establishingTargets, autoPick: params.autoPick, renderedVersion: params.renderedVersion,
        availabilityNotLoaded, localStatus,
    }), [availabilityRevision, installedPlugins, classifyRelease, storedOrigin, contextualTarget, addressed, homeServerIdentityId,
        params.machineRejections, params.declaredDefaultOrigins, params.establishingTargets, params.autoPick,
        params.renderedVersion, availabilityNotLoaded, localStatus]);
    const semanticMachineSelection = usePluginExecutionOriginMachineSnapshots({ enabled, pluginId: params.pluginId,
        materializations, sources, accountLifetime: addressed,
        readinessServerIdentityId: placement?.serverIdentityId ?? (addressed ? homeServerIdentityId ?? undefined : undefined), selection: descriptiveInputs,
        observeOriginsOnly: params.observeOriginsOnly });
    const machineFactsKey = semanticMachineSelection.key;
    const selectedMachineContentPending = semanticMachineSelection.selection?.selectedMachineContentPending === true;
    const candidates = semanticMachineSelection.selection?.candidates ?? EMPTY_PLUGIN_EXECUTION_CANDIDATES;
    const state = semanticMachineSelection.selection?.state ?? EMPTY_PLUGIN_EXECUTION_STATE;
    const projectionTarget = enabled ? semanticMachineSelection.selection?.projectionTarget ?? null : null;
    const loading = enabled && (placement === null && automaticPlacement === null
        || (semanticMachineSelection.selection?.loading ?? true));
    const currentParamsRef = React.useRef(params);
    currentParamsRef.current = params;
    const contextualFacts = React.useRef({ params, enabled, reader, classifyRelease, expectedAccountLifetime, expectedSettingsScope });
    contextualFacts.current = { params, enabled, reader, classifyRelease, expectedAccountLifetime, expectedSettingsScope };
    const contextualCommand = React.useMemo<CurrentUiContextPluginExecutionOriginCommand | null>(() => {
        const target = params.contextualTarget;
        const account = expectedAccountLifetime;
        if (!target || target.installationId !== undefined || !account || !enabled) return null;
        const facts = () => {
            const latest = contextualFacts.current;
            if (!latest.enabled || latest.expectedAccountLifetime !== account || !account.isCurrent()
                || latest.params.pluginId !== params.pluginId
                || latest.params.contextualTarget?.installationId !== undefined
                || latest.params.contextualTarget?.serverIdentityId !== target.serverIdentityId
                || latest.params.contextualTarget?.machineId !== target.machineId
                || !areAccountSettingsScopesEqual(latest.expectedSettingsScope, storage.getState().settingsScope)) return null;
            return { pluginId: params.pluginId, origin: null, reader: latest.reader, classifyRelease: latest.classifyRelease,
                sourceCandidates: latest.params.readSourceCandidates?.() ?? latest.params.sourceCandidates,
                machineRejections: latest.params.readMachineRejections?.() ?? latest.params.machineRejections,
                declaredDefaultOrigins: latest.params.readDeclaredDefaultOrigins?.() ?? latest.params.declaredDefaultOrigins,
                autoPick: latest.params.autoPick, renderedVersion: latest.params.renderedVersion };
        };
        return {
            kind: 'pluginExecutionOrigin', pluginId: params.pluginId, account, target,
            read: () => {
                const current = facts();
                if (!current) return { status: 'unavailable', reason: CONTEXTUAL_TARGET_UNAVAILABLE };
                const choice = contextualChoiceRef.current;
                const storedOrigin = choice?.accountLifetime === account && choice.pluginId === params.pluginId
                    && choice.target.serverIdentityId === target.serverIdentityId && choice.target.machineId === target.machineId
                    ? choice.origin : null;
                const candidates = readFreshPluginMachineExecutionOriginCandidates(current);
                const selection = resolvePluginMachineExecutionOriginState({ ...current, storedOrigin, candidates,
                    contextualTarget: storedOrigin ? undefined : target });
                return { status: 'available', storedOrigin, selectedOrigin: selection.kind === 'selected' ? selection.origin : null,
                    selectionSource: selection.kind === 'selected' ? selection.selectionSource : storedOrigin ? 'pinned' : null,
                    candidates: candidates.map(candidate => ({ origin: getPluginExecutionOriginCandidateOrigin(candidate),
                        version: getPluginExecutionOriginCandidateVersion(candidate), selectable: isPluginMachineExecutionOriginCandidateSelectable(candidate) })) };
            },
            apply: origin => {
                const current = facts();
                if (!current) return { status: 'unavailable' };
                if (origin) {
                    const admitted = resolveFreshPluginMachineExecutionOrigin({ ...current, origin });
                    if (!admitted || !arePluginMachineExecutionOriginsEqual(admitted.origin, origin)) return { status: 'unavailable' };
                }
                const choice = origin ? { pluginId: params.pluginId, target, accountLifetime: account, origin } : null;
                contextualChoiceRef.current = choice;
                setContextualChoice(choice);
                return { status: 'applied' };
            },
        };
    }, [enabled, expectedAccountLifetime, params.pluginId, params.contextualTarget?.serverIdentityId,
        params.contextualTarget?.machineId, params.contextualTarget?.installationId]);
    const readContextualCommandId = useCurrentUiContextMountedCommand(contextualCommand, t('settingsPlugins.executionOriginTitle'));

    const executePreference = React.useCallback(async (
        origin: PluginMachineExecutionOriginV1 | null,
    ): Promise<PluginExecutionOriginSelectionMutationResult> => {
        const isCurrent = () => enabled && expectedAccountLifetime?.isCurrent() === true
            && areAccountSettingsScopesEqual(expectedSettingsScope, expectedAccountLifetime.scope)
            && areAccountSettingsScopesEqual(expectedSettingsScope, storage.getState().settingsScope);
        const contextual = params.contextualTarget !== undefined;
        const commandId = contextual ? readContextualCommandId() : null;
        if (!expectedSettingsScope || !isCurrent() || (contextual && !commandId)) return { status: 'unavailable' };
        const actionId = origin === null ? 'plugins.execution_origin.clear' : 'plugins.execution_origin.set';
        const input = { pluginId: params.pluginId,
            ...(contextual ? { contextualTarget: { commandId } } : {}),
            ...(origin === null ? {} : { origin }) };
        // Resolve the canonical policy/provenance owner only on intent. Idle
        // plugin selectors do not construct Action dependencies or approval subscriptions.
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        if (!isCurrent()) return { status: 'unavailable' };
        const result = await createFrontDoorActionExecute()(actionId, input, {
            surface: 'ui', serverId: expectedSettingsScope.serverId, expectedAccountId: expectedSettingsScope.accountId,
        });
        if (!isCurrent()) return { status: 'unavailable' };
        if (!result.ok) return { status: 'refused', errorCode: result.errorCode };
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (approval.success && approval.data.actionId === actionId) {
            return { status: 'approvalPending', scope: expectedSettingsScope, input,
                approval: { ...approval.data, actionId } };
        }
        const settled = PluginExecutionOriginActionOutputSchemas[actionId].safeParse(result.result);
        if (!settled.success) return { status: 'unavailable' };
        return settled.data.status === 'applied' ? { ...settled.data, value: undefined } : settled.data;
    }, [enabled, expectedAccountLifetime, expectedSettingsScope, params.contextualTarget, params.pluginId, readContextualCommandId]);

    const selectOrigin = React.useCallback((origin: PluginMachineExecutionOriginV1) => executePreference(origin), [executePreference]);
    const clearOrigin = React.useCallback(() => executePreference(null), [executePreference]);

    const readFreshParams = React.useCallback((): FreshPluginExecutionOriginParams | null => {
        if (!enabled || expectedAccountLifetime?.isCurrent() !== true
            || (!addressed && !areAccountSettingsScopesEqual(expectedSettingsScope, storage.getState().settingsScope))) return null;
        const pin = addressed || params.contextualTarget !== undefined ? null : readCurrentPluginMachineExecutionTargetPreference(params.pluginId);
        return {
            pluginId: params.pluginId,
            origin: params.contextualTarget !== undefined ? storedOrigin : null,
            accountLifetime: addressed,
            storedTarget: pin,
            reader,
            classifyRelease,
            sourceCandidates: currentParamsRef.current.readSourceCandidates?.() ?? currentParamsRef.current.sourceCandidates,
            machineRejections: currentParamsRef.current.readMachineRejections?.() ?? currentParamsRef.current.machineRejections,
            declaredDefaultOrigins: currentParamsRef.current.readDeclaredDefaultOrigins?.() ?? currentParamsRef.current.declaredDefaultOrigins,
            autoPick: currentParamsRef.current.autoPick, renderedVersion: currentParamsRef.current.renderedVersion,
            contextualTarget: hasContextualChoice ? undefined : choosePlacement(pin),
        };
    }, [addressed, enabled, expectedAccountLifetime, expectedSettingsScope, choosePlacement, hasContextualChoice,
        params.contextualTarget, classifyRelease, params.pluginId, reader, storedOrigin]);
    const readActionProjectionTarget = React.useCallback(() => {
        const fresh = readFreshParams();
        if (!fresh) return null;
        const inputs = readFreshPluginExecutionOriginElection(fresh);
        const state = resolvePluginMachineExecutionOriginState(inputs);
        // A stored or contextual address does not itself admit an Action read.
        // Auto can ask a known installation for its projection before the source is ready.
        if (state.kind !== 'selected' && (fresh.origin || fresh.storedTarget || fresh.contextualTarget !== undefined)) return null;
        const target = resolvePluginMachineProjectionTarget({ ...inputs, state });
        if (!target || fresh.contextualTarget?.installationId === undefined) return target;
        const machine = resolveFreshMachineAdministrationExecutionTarget(target,
            fresh.accountLifetime ? { accountScope: fresh.accountLifetime.scope } : undefined);
        return matchesContextualInstallation(fresh.contextualTarget, readInstallationId(machine?.machine ?? null)) ? target : null;
    }, [readFreshParams]);
    const resolveExecutionOrigin = React.useCallback((options?: Readonly<{ recordUse?: boolean }>) => {
        const freshParams = readFreshParams();
        if (!freshParams) return null;
        selectionRevisionRef.current = advancePluginExecutionOriginSelectionRevision(
            selectionRevisionRef.current,
            freshParams.pluginId,
            freshParams.origin,
            freshParams.storedTarget,
        );
        // Decided once at admission: host isCurrent/context reads return the held decision until one of its
        // inputs publishes a change (inventory, presence, reachability, Account scope, profiles, preference).
        // Invocation is still refused at the daemon for a stale occurrence.
        const inputs = readFreshPluginExecutionOriginInputs(freshParams, expectedAccountLifetime, expectedSettingsScope);
        const admitted = admittedOriginRef.current;
        const resolved = admitted && sameFreshPluginExecutionOriginInputs(admitted.inputs, inputs)
            ? admitted.resolved : resolveFreshPluginMachineExecutionOrigin(freshParams);
        admittedOriginRef.current = resolved ? { inputs, resolved } : null;
        if (resolved && expectedSettingsScope && params.contextualTarget === undefined && options?.recordUse !== false) {
            rememberPluginMachineExecutionOriginUse(params.pluginId, resolved.origin, expectedSettingsScope);
        }
        return resolved === null
            ? null
            : Object.freeze({
                ...resolved,
                selectionRevision: selectionRevisionRef.current.revision,
            });
    }, [expectedAccountLifetime, expectedSettingsScope, params.contextualTarget, params.pluginId, readFreshParams]);
    const admittedOriginRef = React.useRef<Readonly<{ inputs: readonly unknown[]; resolved: FreshPluginMachineExecutionOriginV1 }> | null>(null);

    // The app shell consumes candidates/origin without asking to execute.
    // Reopen fresh release and Machine authority only when a consumer reads
    // execution availability, rather than repeating that work on every render.
    const readCanExecute = React.useMemo(() => {
        // Keep the existing memo's exact inputs and lifetime for repeated reads.
        let canExecute: boolean | undefined;
        return () => canExecute ??= enabled && !selectedMachineContentPending && resolveFreshPluginMachineExecutionOrigin({
            pluginId: params.pluginId,
            origin: storedOrigin,
            accountLifetime: addressed,
            storedTarget,
            reader,
            classifyRelease,
            sourceCandidates: params.sourceCandidates,
            machineRejections: params.machineRejections,
            declaredDefaultOrigins: params.declaredDefaultOrigins,
            autoPick: params.autoPick, renderedVersion: params.renderedVersion,
            contextualTarget,
        }) !== null;
    }, [addressed, enabled, machineFactsKey, classifyRelease, params.pluginId, params.sourceCandidates, params.machineRejections,
        contextualTarget, params.declaredDefaultOrigins, params.autoPick, params.renderedVersion, lastUsedTarget, localStatus, reader,
        selectedMachineContentPending, storedOrigin, storedTarget]);

    return React.useMemo(() => ({
        candidates,
        machineCandidates,
        state,
        storedTarget,
        projectionTarget,
        readActionProjectionTarget,
        contextualTargetRefusal,
        loading,
        selectedOrigin: enabled ? state.kind === 'selected' ? state.origin : state.kind === 'unavailable' ? state.storedOrigin : storedOrigin : null,
        get canExecute() { return readCanExecute(); },
        selectOrigin,
        clearOrigin,
        resolveExecutionOrigin,
    }), [
        candidates,
        readCanExecute,
        machineCandidates,
        enabled,
        clearOrigin,
        resolveExecutionOrigin,
        selectOrigin,
        state,
        storedOrigin,
        storedTarget,
        projectionTarget,
        readActionProjectionTarget,
        contextualTargetRefusal,
        loading,
    ]);
}
