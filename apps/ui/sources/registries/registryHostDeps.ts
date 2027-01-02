import { appRegistryPackageContent, listAppRegistrySources } from '@/registries/appRegistrySources';
import { readHomeCommunitySource } from '@/registries/homeCommunitySource';
import * as React from 'react';
import { Platform } from 'react-native';
import { digest } from '@/platform/digest';
import { scheduleSearchQuery } from '@happier-dev/plugin-sdk/async';
import { RPC_ERROR_CODES, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import {
    createScopedResolutionSingleFlight,
    type ScopedResolutionSingleFlight,
} from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { checkRegistryAppUpdatesV1, createAppCatalogIndexReadsV1, createRegistryHostV1, isCommunityIndexCatalogUrlV1, RegistryFetchErrorV1,
    RegistryFetchResponseV1Schema, REGISTRY_ACTION_INPUT_SCHEMAS_V1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_FORMAT_ADAPTERS_V1,
    isUserGitHubRegistrySourceV1, registrySourceSupportsKindV1, resolveRegistryFetchPlanV1,
    type RegistrySourceDescriptorV1, type RegistryFetchRequestV1, type RegistryActionIdV1,
    type RegistryFormatAdapterV1, type RegistryHostDepsV1, type RegistryListPageV1, type RegistryUpdateCheckResultV1,
} from '@happier-dev/protocol/registries';
import { readPromptLibraryCatalogRecordV1, updatePromptLibraryRegistrySourcesV1,
    type PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { z } from 'zod/mini';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { REGISTRY_ITEMS_LIST_ACTION_ID_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiRegistryHttpV1 } from './registryHttpV1';
import { readRegistryFailureStatus } from './describeRegistrySourceStatus';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { projectPluginRegistrySources } from './pluginRegistrySources';
import { registrySourceRevision } from './registrySourceRevision';
import { readCurrentAppShellPluginUiProjection, subscribeCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { invalidatePromptLibraryCatalogAfterAcknowledgedMutation } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { storage } from '@/sync/domains/state/storageStore';
import { getServerProfileById, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { isOwnMachine } from '@/sync/store/domains/machines/ownMachines';
import { compareVisibleMachineOrder, resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { useOrderedMachinePresence } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/executionTarget';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areCredentialsEqual } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { BotTemplatePreviewResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getPromptLibraryCatalogValue, subscribePromptLibraryCatalogSnapshots } from '@/sync/store/settings/promptLibraryCatalogSnapshot';

function isCommunityRegistrySource(source: RegistrySourceDescriptorV1): boolean {
    return source.format === 'happier-catalog' && 'url' in source && isCommunityIndexCatalogUrlV1(source.url);
}

function sourceSuppliers(source?: RegistrySourceDescriptorV1 | null) {
    return source?.origin.kind === 'plugin' ? source.origin.suppliers : undefined;
}

/** Only a plugin source's suppliers carry it; among them, as for any source, the Machine the person chose or one of their own. */
function mayCarryRegistrySource(scope: ServerAccountScope, machine: Machine, source: RegistrySourceDescriptorV1 | null | undefined,
    explicit: ActionExecutorContext['externalActionTarget']): boolean {
    return (sourceSuppliers(source)?.includes(machine.id) ?? true)
        && (explicit !== undefined || isOwnMachine(scope, machine));
}

/** What a plain read asks: a built-in public catalog needs no sign-in, so a shared Machine may read it after the person's own. */
function registryReadMachines(scope: ServerAccountScope, machines: readonly Machine[], source: RegistrySourceDescriptorV1 | null | undefined,
    explicit: ActionExecutorContext['externalActionTarget'], plainRead: boolean | undefined): readonly Machine[] {
    const carriers = machines.filter(machine => mayCarryRegistrySource(scope, machine, source, explicit));
    return plainRead && !explicit && source && !('packageContent' in source) && source.origin.kind === 'built_in' && !source.token
        ? [...carriers, ...machines.filter(machine => !carriers.includes(machine))] : carriers;
}

function resolveRegistryCarrier(scope: ServerAccountScope, machine: Machine, explicit?: ActionExecutorContext['externalActionTarget'],
    namedRetry?: boolean): string | null {
    if (explicit && (explicit.kind !== 'machine' || machine.id !== explicit.machineId)) return null;
    if (!isMachineVisibleForSelection(machine)) return null;
    const identity = getServerProfileById(scope.serverId)?.serverIdentityId;
    if (!identity) return null;
    const resolved = resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: identity, machineId: machine.id },
        { accountScope: scope, ...(namedRetry ? { intent: 'retry' } : {}) });
    if (!resolved || (!explicit && !namedRetry && resolved.machine !== machine)) return null;
    return resolved.machine.id;
}

/** Both invocation and recovery consume this exact source's live, supplier-qualified carriers. */
function* registryCarriersForSource(scope: ServerAccountScope, source?: RegistrySourceDescriptorV1 | null,
    options?: Readonly<{ retry?: boolean; target?: ActionExecutorContext['externalActionTarget']; plainRead?: boolean }>) {
    const explicit = options?.target;
    if (explicit && explicit.kind !== 'machine') return;
    const machines = registryReadMachines(scope, resolveVisibleMachinesForActiveServerFromState(storage.getState(), scope),
        source, explicit, options?.plainRead);
    let hasCarrier = false;
    for (const machine of machines) {
        const carrier = resolveRegistryCarrier(scope, machine, explicit);
        if (!carrier) continue;
        hasCarrier = true;
        yield carrier;
    }
    if (!hasCarrier && options?.retry) {
        for (const machine of machines) {
            const carrier = resolveRegistryCarrier(scope, machine, explicit, true);
            if (carrier) {
                yield carrier;
                return;
            }
        }
    }
}

export const RegistryUpdateMachineFailureSchema = z.object({
    machineId: z.string(),
    kind: z.enum(['browserExtension', 'plugin']),
    errorCode: z.string(),
});
export type RegistryUpdateMachineFailure = Readonly<z.infer<typeof RegistryUpdateMachineFailureSchema>>;

/** No polling: a held needs_machine result observes only the carrier owner's recovery inputs. `plainRead`: the held read is an item list or read. */
export function useRegistryCarrierRecovery(needsMachine: boolean, refresh: (sourceIds: readonly string[]) => Promise<void>,
    scope: ServerAccountScope | null, sourceIds?: readonly string[], enabled = true, target?: ActionExecutorContext['externalActionTarget'], plainRead?: boolean): void {
    const idsKey = JSON.stringify(sourceIds);
    const ids = React.useMemo(() => idsKey === undefined ? undefined : JSON.parse(idsKey) as string[], [idsKey]);
    const recovering = enabled && needsMachine && !!scope && (!target || target.kind === 'machine');
    const targets = React.useMemo(() => recovering && scope ? [{ serverId: scope.serverId,
        ...(target?.kind === 'machine' ? { machineIds: [target.machineId] } : {}) }] : [], [recovering, scope, target]);
    const readMachines = React.useCallback(() => recovering && scope
        ? resolveVisibleMachinesForActiveServerFromState(storage.getState(), scope) : [], [recovering, scope]);
    const projectCarrier = React.useCallback((machine: Machine | null, previous: Machine | null | undefined) => {
        if (!scope || !machine || !resolveRegistryCarrier(scope, machine, target)) return null;
        return previous?.id === machine.id && previous.active === machine.active && previous.createdAt === machine.createdAt
            && previous.access?.custodian.accountId === machine.access?.custodian.accountId
            ? previous : machine;
    }, [scope, target]);
    const carrierRows = useOrderedMachinePresence(readMachines, targets, projectCarrier);
    const carriers = React.useMemo(() => carrierRows.flatMap(row => row ? [row] : [])
        .sort(compareVisibleMachineOrder), [carrierRows]);
    const read = React.useCallback(() => {
        if (!scope || !carriers.length) return '';
        const sources = listAppRegistrySources({ record: getPromptLibraryCatalogValue(scope, 'registry-sources').value
            ?? { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: projectPluginRegistrySources(
                readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true })) });
        const ready = sources.filter(source => ids === undefined || ids.includes(source.id)).flatMap(source => {
            const available = registryReadMachines(scope, carriers, source, target, plainRead).map(machine => machine.id);
            return available.length ? [[source.id, available]] : [];
        });
        return ready.length ? JSON.stringify([scope.serverId, scope.accountId, ready]) : '';
    }, [scope, ids, carriers, target, plainRead]);
    const subscribe = React.useCallback((notify: () => void) => {
        if (!enabled || !needsMachine || !scope) return () => {};
        const stop = [subscribePromptLibraryCatalogSnapshots(notify), subscribeCommittedAppShellPluginUiProjection(notify),
            subscribeServerProfiles(notify)];
        return () => { for (const dispose of stop) dispose(); };
    }, [enabled, needsMachine, scope]);
    const ready = React.useSyncExternalStore(subscribe, read, read);
    const attempted = React.useRef('');
    const latest = React.useRef(refresh);
    latest.current = refresh;
    React.useEffect(() => {
        if (!enabled || !needsMachine) return;
        if (!ready) { attempted.current = ''; return; }
        if (attempted.current !== ready) {
            attempted.current = ready;
            const [, , sources] = JSON.parse(ready) as [string, string, [string, string[]][]];
            void latest.current(sources.map(([sourceId]) => sourceId));
        }
    }, [enabled, needsMachine, ready]);
}

type RegistryActionInput = ReturnType<(typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1)[RegistryActionIdV1]['parse']>;
type RegistryActionOutput = ReturnType<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)[RegistryActionIdV1]['parse']>;
type SourceCatalogProjection = Awaited<ReturnType<PromptLibraryStackActionPortV1['readCatalog']>>;
type AppUpdateDemand = Extract<ReturnType<(typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1)['registries.updates.check']['parse']>, { kind: 'app' }>;
type RegistrySessionMemo = { values: Map<string, { revision: string; value: RegistryActionOutput; appDemand?: AppUpdateDemand }>;
    pendingSourceCatalog: ScopedResolutionSingleFlight<SourceCatalogProjection>;
    pendingReads: ScopedResolutionSingleFlight<RegistryActionOutput>;
    refreshReads: Set<string>; rateLimitedUntil: Map<string, number>;
    appCatalogIndexes: ReturnType<typeof createAppCatalogIndexReadsV1>;
    credentials: LazyActionAccountContext['credentials']; endpointUrl: string };
const sessionMemos = new Map<string, RegistrySessionMemo>();

function memoFor(account: Pick<LazyActionAccountContext, 'serverId' | 'accountId' | 'credentials' | 'endpointUrl'>): RegistrySessionMemo {
    const key = JSON.stringify([account.serverId, account.accountId]);
    let memo = sessionMemos.get(key);
    if (!memo || !areCredentialsEqual(memo.credentials, account.credentials) || memo.endpointUrl !== account.endpointUrl) {
        memo = { values: new Map(),
            pendingSourceCatalog: createScopedResolutionSingleFlight<SourceCatalogProjection>(),
            pendingReads: createScopedResolutionSingleFlight<RegistryActionOutput>(),
            refreshReads: new Set(), rateLimitedUntil: new Map(),
            appCatalogIndexes: createAppCatalogIndexReadsV1(),
            credentials: account.credentials, endpointUrl: account.endpointUrl };
        sessionMemos.set(key, memo);
    }
    return memo;
}

function registryReadKey(actionId: RegistryActionIdV1, input: RegistryActionInput, machineId?: string) {
    const key = JSON.stringify([actionId, Object.fromEntries(Object.entries(input)
        .filter(([key, value]) => key !== 'refresh' && !(key === 'query' && value === '')))]);
    return machineId === undefined ? key : `${key}:${JSON.stringify(machineId)}`;
}

/** Sample existing, revision-qualified App checks. Opening a fleet view never runs the registry host. */
export function readMemoizedRegistryAppUpdates(binding: ServerCredentialAccountScopeBinding | null,
    environments: AppUpdateDemand['environments']) {
    const checkedAppEnvironmentIds = new Set<string>();
    const resultsByEnvironment = new Map<string, Readonly<{
        checkedAt: number;
        result?: RegistryUpdateCheckResultV1['results'][number];
    }>>();
    const memo = binding?.isCurrent() && binding.credentialKey
        ? sessionMemos.get(JSON.stringify([binding.scope.serverId, binding.scope.accountId])) : undefined;
    if (memo && binding?.credentialKey === resolveAuthCredentialsScopeKey(memo.credentials)) {
        const revisions = new Map(environments.map(item => [item.environmentId, item.expectedRevision]));
        for (const { value, appDemand } of memo.values.values()) {
            if (!appDemand || !('results' in value) || !('checkedAt' in value)) continue;
            const results = new Map(value.results.filter(item => item.kind === 'app').map(item => [item.key, item]));
            for (const { environmentId, expectedRevision } of appDemand.environments) {
                if (revisions.get(environmentId) !== expectedRevision) continue;
                if ((resultsByEnvironment.get(environmentId)?.checkedAt ?? -1) > value.checkedAt) continue;
                resultsByEnvironment.set(environmentId, { checkedAt: value.checkedAt, result: results.get(environmentId) });
            }
        }
    }
    const results = [...resultsByEnvironment].flatMap(([id, entry]) => {
        checkedAppEnvironmentIds.add(id);
        return entry.result ? [entry.result] : [];
    });
    return { checkedAppEnvironmentIds, results };
}

/** Explicit read refresh is an owner-local memo operation, not an unapproved wire field. */
function invalidateUiRegistryReadMemoV1(scope: Readonly<{ serverId: string; accountId: string }>, actionId: 'registries.items.read' | 'registries.updates.check' | 'registries.sources.list', input: unknown, explicitRefresh = true) {
    const memo = sessionMemos.get(JSON.stringify([scope.serverId, scope.accountId]));
    if (!memo) return;
    const key = registryReadKey(actionId, REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input));
    for (const candidate of memo.values.keys()) {
        if (candidate === key || candidate.startsWith(`${key}:`)) memo.values.delete(candidate);
    }
    memo.pendingReads.invalidate(memo, candidate => candidate === key || candidate.startsWith(`${key}:`) || candidate.startsWith(`${key}\u0000`));
    if (actionId === 'registries.sources.list') memo.pendingSourceCatalog.invalidate(memo);
    if (explicitRefresh) memo.refreshReads.add(key);
}
export function invalidateUiRegistryItemMemoV1(scope: Readonly<{ serverId: string; accountId: string }>, input: unknown, explicitRetry: boolean) {
    invalidateUiRegistryReadMemoV1(scope, 'registries.items.read', input, explicitRetry);
}
export function invalidateUiRegistryUpdateMemoV1(scope: Readonly<{ serverId: string; accountId: string }>, input: unknown) {
    invalidateUiRegistryReadMemoV1(scope, 'registries.updates.check', input);
}
export function invalidateUiRegistrySourcesMemoV1(scope: Readonly<{ serverId: string; accountId: string }>, input: unknown) {
    invalidateUiRegistryReadMemoV1(scope, 'registries.sources.list', input);
}

export type RegistryListReadGroup = Readonly<{ signal: AbortSignal; debounce?: () => Promise<void> }>;

export function waitForRegistrySearch(signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const cancel = scheduleSearchQuery(() => {
            signal?.removeEventListener('abort', abort);
            resolve();
        });
        function abort() {
            cancel();
            reject(signal?.reason);
        }
        signal?.addEventListener('abort', abort, { once: true });
    });
}

/** Reads what this App can reach itself; every other source names the missing computer. */
const readLatestInApp: NonNullable<Parameters<typeof checkRegistryAppUpdatesV1>[1]['readLatest']> = async (source, _items, readDirect) => {
    const adapter = (REGISTRY_FORMAT_ADAPTERS_V1 as Partial<Record<typeof source.format, RegistryFormatAdapterV1>>)[source.format];
    if (!adapter) throw new RegistryFetchErrorV1({ state: 'newer_format', found: source.format });
    const placements = resolveRegistryFetchPlanV1({ host: Platform.OS === 'web' ? 'web' : 'native', adapter, source, op: 'read' });
    if (placements[0] !== 'direct') throw new RegistryFetchErrorV1({ state: 'needs_machine' });
    return readDirect();
};

/** Compose the protocol registry owner with the captured Account's existing row CAS and Machine transport. */
async function composeUiRegistryHostV1(account: LazyActionAccountContext, port: PromptLibraryStackActionPortV1,
    context: ActionExecutorContext, options?: Readonly<{ explicitRefresh?: boolean; retrySourceIds?: readonly string[];
        skillMachineFallback?: RegistryHostDepsV1['skillMachineFallback']; registryListRead?: RegistryListReadGroup;
        onReadSources?: Parameters<NonNullable<ActionExecutorDeps['registryActionExecute']>>[0]['onReadSources'] }>) {
    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
    const memo = memoFor(account);
    // The person's own Saved Secret, opened in the App.
    const openToken: NonNullable<Parameters<typeof createUiRegistryHttpV1>[6]> = async (source, signal) => {
        const read = await readSavedSecretReferenceInContext(account, source.token!.secretRef, signal);
        return read.ok ? read.value : null;
    };
    const assertAccountStillCurrent = () => {
        if (typeof account.assertAccountCurrent === 'function') account.assertAccountCurrent();
        else account.assertCurrent();
    };
    const readSourcesWith = async (readSignal: AbortSignal | undefined, fresh = false): Promise<readonly RegistrySourceDescriptorV1[]> => {
        assertAccountStillCurrent(); readSignal?.throwIfAborted();
        const group = fresh ? options?.registryListRead : undefined;
        const projection = await memo.pendingSourceCatalog.run(
            'registry-sources',
            flightSignal => port.readCatalog(flightSignal, 'registry-sources'),
            { scope: group ? [memo, group.signal] : memo, signal: readSignal, fresh: fresh && !group },
        );
        assertAccountStillCurrent(); readSignal?.throwIfAborted();
        const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'registry-sources' });
        if (read.status !== 'ready' || read.record.key !== 'registry-sources') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        const homeCommunitySource = await readHomeCommunitySource(account.serverId, readSignal);
        assertAccountStillCurrent(); readSignal?.throwIfAborted();
        const sources = listAppRegistrySources({ record: read.record.value, homeCommunitySource, pluginSources: projectPluginRegistrySources(
            readCurrentAppShellPluginUiProjection({ scope: account, declarationsOnly: true })) });
        options?.onReadSources?.(sources, homeCommunitySource);
        return sources;
    };
    const carriersForSource = (source?: RegistrySourceDescriptorV1 | null, plainRead?: true) => registryCarriersForSource(account, source,
        { plainRead, retry: source !== undefined && source !== null && options?.retrySourceIds?.includes(source.id),
            target: context.externalActionTarget });
    const carrierForSource = (source?: RegistrySourceDescriptorV1 | null, plainRead?: true) => carriersForSource(source, plainRead).next().value ?? null;
    const jsonScope = options?.explicitRefresh ? undefined : memo;
    const buildRegistryHost = (readSignal: AbortSignal | undefined, admittedSources?: readonly RegistrySourceDescriptorV1[]) => {
        const readSources = admittedSources
            ? async () => {
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                return admittedSources;
            }
            : () => readSourcesWith(readSignal, options?.explicitRefresh === true);
        const executeOnMachine = async (machineId: string, actionId: ActionId, input: unknown, registryThemeContent?: true) => {
            const [{ executeOriginalAccountMachineAction }, { randomUUID }] = await Promise.all([
                import('@/sync/api/externalActionAccountTransport'), import('@/platform/randomUUID'),
            ]);
            assertAccountStillCurrent(); readSignal?.throwIfAborted();
            return executeOriginalAccountMachineAction({ account, machineId, actionId, input,
                ...(registryThemeContent ? { registryThemeContent } : {}),
                requestId: context.actionRequestId ?? randomUUID(), authority: context.authority,
                actionCaller: context.actionCaller, signal: readSignal });
        };
        const executeActionForSource = async (sourceId: string, actionId: ActionId, input: unknown) => {
            const source = (await readSources()).find(source => source.id === sourceId);
            if (!source) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
            const machineId = carrierForSource(source);
            if (!machineId) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
            return executeOnMachine(machineId, actionId, input);
        };
        const http = createUiRegistryHttpV1(runtimeFetch, readSignal, Date.now, memo.rateLimitedUntil, jsonScope, undefined, openToken);
        const admitSource: NonNullable<RegistryHostDepsV1['admitSource']> = async source => ({
            http: isUserGitHubRegistrySourceV1(source) && 'url' in source
                ? createUiRegistryHttpV1(runtimeFetch, readSignal, Date.now, memo.rateLimitedUntil, jsonScope, source.url, openToken) : http,
            signal: readSignal, withAppCatalog: memo.appCatalogIndexes, packageContent: appRegistryPackageContent(source),
        });
        const innerHost = createRegistryHostV1({ host: Platform.OS === 'web' ? 'web' : 'native', signal: readSignal,
            sha256Bytes: bytes => digest('SHA-256', bytes),
            withAppCatalog: memo.appCatalogIndexes,
            http, readSources, skillMachineFallback: options?.skillMachineFallback,
            admitSource,
            readThemeUpdateItems: async () => {
                const { sync } = await import('@/sync/sync');
                return sync.withThemeProfileLibrary(async library => (await library.list()).flatMap(entry =>
                    entry.source.kind === 'store' ? [{ key: entry.id, provenance: entry.source.provenance }] : []),
                { expectedScope: account, signal: readSignal });
            },
            readBotTemplateOnDaemon: async (registryItem, contributionId) => {
                const result = await executeActionForSource(registryItem.sourceId, 'template.preview', {
                    source: { kind: 'plugin', registryItem, contributionId },
                });
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                if (!result.ok) throw Object.assign(new Error(result.error), result, { code: result.errorCode });
                const preview = BotTemplatePreviewResultV1Schema.parse(result.result);
                return { release: preview.release, source: preview.source };
            },
            mutateSources: async mutation => {
                const result = await updatePromptLibraryRegistrySourcesV1(port, mutation, readSignal);
                memo.pendingSourceCatalog.invalidate(memo);
                memo.pendingReads.invalidate(memo);
                return result;
            },
            updates: async (filter, source) => {
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                const carriers = carriersForSource();
                const checkOnMachine = async (target: string, selection: typeof filter) => {
                    const result = await executeOnMachine(target, 'registries.updates.check', selection ?? {});
                    assertAccountStillCurrent(); readSignal?.throwIfAborted();
                    if (!result.ok) throw createActionExecuteFailureError(result);
                    const checked = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(result.result);
                    return { ...checked, results: checked.results.map(item => item.kind === 'browserExtension' || item.kind === 'plugin'
                        ? { ...item, machineId: target } : item) };
                };
                if (filter && ('source' in filter || 'copies' in filter)) {
                    const target = carrierForSource(source);
                    if (!target) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
                    return checkOnMachine(target, filter);
                }
                const kinds = RegistryUpdateMachineFailureSchema.shape.kind.options
                    .filter(kind => filter?.kind === undefined || kind === filter.kind);
                const machineFailures: RegistryUpdateMachineFailure[] = [];
                let firstFailure: { error: unknown; normalized: ReturnType<typeof normalizeActionExecutorThrownError> } | undefined;
                const recordFailure = (machineId: string, failedKinds: readonly RegistryUpdateMachineFailure['kind'][], error: unknown) => {
                    const normalized = normalizeActionExecutorThrownError(error);
                    firstFailure ??= { error, normalized };
                    for (const kind of failedKinds) {
                        machineFailures.push({ machineId, kind, errorCode: normalized.errorCode });
                    }
                };
                const finish = (completed: RegistryUpdateCheckResultV1) => {
                    if (!firstFailure || machineFailures.length === 0) return completed;
                    const { normalized: failure } = firstFailure;
                    throw createActionExecuteFailureError({ ...failure, ok: false, details: {
                        ...readRecord(failure.details), machineFailures, partialUpdateCheck: completed,
                    } });
                };
                // Account-owned catalog kinds need one successful carrier. A refused
                // first carrier must not leave only the native-only sibling replies.
                let first: Awaited<ReturnType<typeof checkOnMachine>> | undefined;
                for (let target = carriers.next(); !target.done; target = carriers.next()) {
                    try {
                        first = await checkOnMachine(target.value, filter);
                        break;
                    } catch (error) {
                        assertAccountStillCurrent(); readSignal?.throwIfAborted();
                        recordFailure(target.value, kinds, error);
                    }
                }
                if (!first) {
                    // Plugins and browser extensions live on a computer; the rest is the Account's own, so a computer
                    // that fails doesn't hold it back. What only a computer knows stays without an answer.
                    if (context.externalActionTarget || filter?.kind === 'plugin' || filter?.kind === 'browserExtension') {
                        throw firstFailure ? firstFailure.error : new RegistryFetchErrorV1({ state: 'needs_machine' });
                    }
                    const { checkAccountHeldUpdates } = await import('./accountUpdateCheck');
                    const held = await checkAccountHeldUpdates(account, { filter, readSources, admitSource, readLatest: readLatestInApp,
                        ctx: { http, signal: readSignal, sha256Bytes: bytes => digest('SHA-256', bytes), withAppCatalog: memo.appCatalogIndexes },
                        registry: { readRegistryItem: innerHost.readRegistryItem, readRegistrySource: innerHost.readRegistrySource,
                            fetchRegistrySkillFiles: innerHost.filesForPointer, readLinkSkills: innerHost.readLinkSkills,
                            fetchLinkSkillFiles: innerHost.fetchLinkSkillFiles } }).catch((error: unknown) => {
                        assertAccountStillCurrent(); readSignal?.throwIfAborted();
                        throw firstFailure ? firstFailure.error : error;
                    });
                    // With nothing of the Account's own to answer for, the computer's failure is the answer.
                    if (firstFailure && held.results.length === 0) throw firstFailure.error;
                    return finish(held);
                }
                // Native plugins and browser profiles are local to each Machine.
                const targets = [...carriers].flatMap(machineId => kinds.map(kind => ({ machineId, kind })));
                const checks = await Promise.all(targets.map(async target => {
                    try {
                        return { checked: await checkOnMachine(target.machineId, { ...filter, kind: target.kind }) };
                    } catch (error) {
                        return { target, error };
                    }
                }));
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                const successful = [first];
                for (const check of checks) {
                    if (check.target) recordFailure(check.target.machineId, [check.target.kind], check.error);
                    else successful.push(check.checked);
                }
                return finish({
                    checkedAt: successful.reduce((oldest, check) => Math.min(oldest, check.checkedAt), first.checkedAt),
                    results: successful.flatMap(check => check.results),
                });
            },
            createSourceOnDaemon: async input => {
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                const machineId = carrierForSource();
                if (!machineId) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
                const result = await executeOnMachine(machineId, 'registries.sources.create', input);
                if (!result.ok) throw createActionExecuteFailureError(result);
                const created = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create'].parse(result.result);
                // The daemon wrote the Account row; a write from this client revalidates its own copy, this one must too.
                await invalidatePromptLibraryCatalogAfterAcknowledgedMutation({ serverId: account.serverId, accountId: account.accountId }, assertAccountStillCurrent);
                memo.pendingSourceCatalog.invalidate(memo);
                memo.pendingReads.invalidate(memo);
                return created;
            },
            daemonFetch: async (request, source) => {
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                // A built-in catalog has no token and is not the person's own source, so it never takes the Action path below.
                const machineId = carrierForSource(source, true);
                if (!machineId) return { op: 'error', status: { state: 'needs_machine' } };
                if (source && ('packageContent' in source || source.token || isUserGitHubRegistrySourceV1(source)) && (request.op === 'list' || request.op === 'read')) {
                    // The Action carrier admits the requester's Account for private source reads.
                    const actionId = request.op === 'list' ? 'registries.items.list' : 'registries.items.read';
                    const input = request.op === 'list' ? { kind: request.kind, sourceIds: [request.sourceId],
                        ...(request.query === undefined ? {} : { query: request.query }), ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
                        ...(request.categoryId === undefined ? {} : { categoryId: request.categoryId }),
                        ...(request.contributionFamily === undefined ? {} : { contributionFamily: request.contributionFamily }) }
                        : { kind: request.kind, sourceId: request.sourceId, itemId: request.itemId,
                            ...(request.version === undefined ? {} : { version: request.version }),
                            ...(request.creatorProfile === undefined ? {} : { creatorProfile: request.creatorProfile }),
                            ...(request.listingDetails === undefined ? {} : { listingDetails: request.listingDetails }),
                            ...(request.appMappingCorrection === undefined ? {} : { appMappingCorrection: request.appMappingCorrection }) };
                    const result = await executeOnMachine(machineId, actionId, input,
                        request.op === 'read' ? request.themeContent : undefined);
                    assertAccountStillCurrent(); readSignal?.throwIfAborted();
                    if (!result.ok) {
                        const status = readRegistryFailureStatus(result.details, result.errorCode);
                        if (status) return { op: 'error', status };
                        throw createActionExecuteFailureError(result);
                    }
                    if (actionId === 'registries.items.list') {
                        const page = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result).pages.find(page => page.sourceId === request.sourceId);
                        if (!page) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
                        return { op: 'list', page: { ...page, machineId } };
                    }
                    return { op: 'read', item: REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result).item };
                }
                if (request.op === 'files') {
                    const { downloadRegistrySkillFiles } = await import('@/sync/domains/transfers/runtime/transferRuntime/families/registryTransfers');
                    const downloaded = await downloadRegistrySkillFiles(machineId, { kind: 'skill', sourceId: request.sourceId,
                        itemId: request.itemId, version: request.version }, { serverId: account.serverId, signal: readSignal });
                    assertAccountStillCurrent(); readSignal?.throwIfAborted();
                    if (!downloaded.ok) {
                        // Older daemons report this refusal in the message field alone.
                        const code = ('errorCode' in downloaded ? downloaded.errorCode : undefined)
                            ?? (downloaded.error === 'too_large' ? 'too_large' : undefined);
                        if (code === 'github_account_required') return { op: 'error', status: { state: code } };
                        if (code) throw createActionExecuteFailureError({ ok: false, errorCode: code, error: downloaded.error });
                        throw new Error(downloaded.error);
                    }
                    return { op: 'files', files: downloaded.payload };
                }
                const method = RPC_METHODS.DAEMON_REGISTRIES_FETCH;
                const readAdmission = request.op === 'list' && source && !options?.explicitRefresh && !context.rpcSessionAuthorization
                    ? createMachineRpcReadAdmission([method, account.serverId, account.accountId, machineId,
                        registrySourceRevision([source]), request])
                    : undefined;
                const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
                const response = await withActionAccountRequestSignal(account, readSignal, signal => machineRpcWithServerScope<unknown, RegistryFetchRequestV1>({ machineId,
                    serverId: account.serverId, accountId: account.accountId, preferScoped: true, method, payload: request,
                    authorization: context.rpcSessionAuthorization, signal, operationTimeoutMs: null, readAdmission,
                    onDispatched: assertAccountStillCurrent })).catch(error => {
                    const code = readRpcErrorCode(error);
                    if (code === RPC_ERROR_CODES.METHOD_NOT_FOUND || code === RPC_ERROR_CODES.UPDATE_REQUIRED) {
                        throw new RegistryFetchErrorV1({ state: 'machine_update_required', rpcCode: code });
                    }
                    throw error;
                });
                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                const parsed = RegistryFetchResponseV1Schema.parse(response);
                return parsed.op === 'list' ? { ...parsed, page: { ...parsed.page, machineId } } : parsed;
            },
        });
        return { host: innerHost, executeActionForSource, executeOnMachine };
    };
    const defaultBound = buildRegistryHost(context.signal);
    const executeAdmitted = async (actionId: RegistryActionIdV1, admitted: RegistryActionInput): Promise<RegistryActionOutput> => {
        if (actionId === REGISTRY_ITEMS_LIST_ACTION_ID_V1) {
            const args = admitted as ReturnType<(typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1)[typeof actionId]['parse']>;
            const allSources = await readSourcesWith(context.signal, args.refresh === true || options?.explicitRefresh === true);
            const sources = allSources.filter(source => source.enabled && registrySourceSupportsKindV1(source, args.kind)
                && (args.sourceIds === undefined || args.sourceIds.includes(source.id)));
            const results = await Promise.all(sources.map(async source => {
                // Views and shelves consume the same source page. A failed sibling
                // must not invalidate healthy rows or spend their upstream budget.
                const projectListQuery = (REGISTRY_FORMAT_ADAPTERS_V1 as Partial<Record<typeof source.format, RegistryFormatAdapterV1>>)[source.format]?.projectListQuery;
                const query = args.query;
                const project = (value: { pages: RegistryListPageV1[] }) => !args.cursor && projectListQuery && query
                    ? { pages: value.pages.map(page => projectListQuery(page, query)) } : value;
                // Only the adapter can promise that its complete page answers a
                // query locally. Remote searches and pagination keep their operands.
                const firstInput = { ...args, cursor: undefined, ...(projectListQuery ? { query: undefined } : {}), sourceIds: [source.id] };
                const input = args.cursor ? { ...args, sourceIds: [source.id] } : firstInput;
                const machineId = context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : undefined;
                const firstKey = registryReadKey(actionId, firstInput, machineId);
                const key = args.cursor ? registryReadKey(actionId, input, machineId) : firstKey;
                const revision = registrySourceRevision([source]);
                const held = memo.values.get(key);
                const cached = held?.revision === revision && 'pages' in held.value ? held.value : null;
                // Community navigation revalidates through HTTP. Keep the prior page
                // for failure recovery, and share any request already in flight.
                const reusable = cached?.pages.every(page => page.status.state === 'ok' || page.status.state === 'unreachable' || page.status.state === 'rate_limited'
                    && (page.status.retryAt === undefined || page.status.retryAt > Date.now()));
                if (cached && !args.refresh && reusable && !isCommunityRegistrySource(source)) return project(cached);
                if (options?.registryListRead?.debounce && source.format === 'open-vsx' && query?.trim() && !input.cursor && !args.refresh) {
                    await options.registryListRead.debounce();
                }
                const runList = async (readSignal: AbortSignal | undefined): Promise<{ pages: RegistryListPageV1[] }> => {
                    const listHost = buildRegistryHost(readSignal, allSources).host;
                    const next = await listHost.execute(actionId, input) as ReturnType<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)[typeof actionId]['parse']>;
                    readSignal?.throwIfAborted();
                    const previous = new Map(cached?.pages.map(page => [page.sourceId, page]));
                    const value = { pages: next.pages.map(page => {
                        const prior = previous.get(page.sourceId);
                        return prior && page.status.state !== 'ok' && page.status.state !== 'invalid_source'
                            ? { ...page, items: prior.items, ...(prior.discovery ? { discovery: prior.discovery } : {}), nextCursor: null }
                            : page;
                    }) };
                    // Remote queries keep their own key, so supplier recovery also
                    // reuses healthy search results without treating them as a full page.
                    if (!input.cursor) memo.values.set(key, { revision, value });
                    return value;
                };
                const value = !input.cursor && !args.refresh && !options?.explicitRefresh
                    ? await memo.pendingReads.run(
                        `${key}\u0000${revision}`,
                        flightSignal => runList(flightSignal),
                        { scope: memo, signal: context.signal },
                    ) as { pages: RegistryListPageV1[] }
                    : await runList(context.signal);
                return project(value);
            }));
            account.assertCurrent(); context.signal?.throwIfAborted();
            return { pages: results.flatMap(result => result.pages) };
        }
        const read = actionId === 'registries.items.read';
        const args = admitted as Record<string, unknown>;
        const appCheck = actionId === 'registries.updates.check' && 'environments' in admitted;
        // Kind-filtered descriptors also acquire Picks to hide a confirmed-empty
        // catalog. Reuse that admitted answer on navigation, just like item reads.
        const memoCandidate = appCheck || read || actionId === 'registries.sources.list';
        const sourceIds = 'sourceId' in admitted ? [admitted.sourceId] : 'sourceIds' in admitted ? admitted.sourceIds : undefined;
        const sources = memoCandidate ? await readSourcesWith(context.signal, args.refresh === true || options?.explicitRefresh === true) : [];
        // A Community exact read must revalidate before disclosing a potentially withdrawn item.
        const cacheable = memoCandidate && !(read && sources.some(source => source.id === args.sourceId && isCommunityRegistrySource(source)));
        const revision = cacheable ? registrySourceRevision(sources, sourceIds) : '';
        const machineId = appCheck ? carrierForSource()
            : context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : undefined;
        const key = registryReadKey(actionId, admitted, machineId ?? undefined);
        const cached = memo.values.get(key);
        if (cacheable && args.refresh !== true && cached?.revision === revision) {
            account.assertCurrent(); context.signal?.throwIfAborted();
            return cached.value;
        }
        const runAction = async (readSignal: AbortSignal | undefined): Promise<RegistryActionOutput> => {
            let result: RegistryActionOutput;
            if (appCheck && !machineId) {
                const appDemand = admitted as AppUpdateDemand;
                const [{ requestHomeDomain }, { DeploymentEnvironmentGetResultV1Schema }, { readDeploymentEnvironmentArtifactV1 }] = await Promise.all([
                    import('@/sync/api/home/homeServerActionTransport'),
                    import('@happier-dev/protocol/deployments/deploymentActionsV1'),
                    import('@happier-dev/deployments'),
                ]);
                const uiHttp = createUiRegistryHttpV1(runtimeFetch, readSignal, Date.now, memo.rateLimitedUntil, undefined, undefined, openToken);
                result = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(
                    await checkRegistryAppUpdatesV1(
                        { http: uiHttp, signal: readSignal, sha256Bytes: bytes => digest('SHA-256', bytes), withAppCatalog: memo.appCatalogIndexes },
                        {
                            environments: appDemand.environments,
                            readSources: async () => {
                                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                                return sources;
                            },
                            readEnvironment: async environmentId => {
                                assertAccountStillCurrent(); readSignal?.throwIfAborted();
                                const detailResult = await requestHomeDomain({
                                    scope: account,
                                    path: `/v1/deployments/environments/${encodeURIComponent(environmentId)}`,
                                    method: 'GET',
                                    input: undefined,
                                    schema: DeploymentEnvironmentGetResultV1Schema,
                                    effect: 'read',
                                    signal: readSignal,
                                    requestAuthority: account,
                                });
                                if (!detailResult.ok || !detailResult.value.ok) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
                                const detail = detailResult.value;
                                const artifact = hasDeploymentArtifactContentV1(detail.environment)
                                    ? await account.readArtifactContent(detail.environment.contentArtifactId, { signal: readSignal })
                                    : null;
                                const opened = readDeploymentEnvironmentArtifactV1(detail.environment, artifact);
                                if (!opened.ok) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
                                return { environment: detail.environment, content: opened.content };
                            },
                            readLatest: readLatestInApp,
                        },
                    ),
                );
            } else {
                const actionHost = readSignal === context.signal && !memoCandidate
                    ? defaultBound.host
                    : buildRegistryHost(readSignal, memoCandidate ? sources : undefined).host;
                result = await actionHost.execute(actionId, admitted) as RegistryActionOutput;
            }
            if (cacheable
                && (!appCheck || 'results' in result && result.results.every(item => item.upstream.state !== 'unchecked'))) {
                memo.values.set(key, { revision, value: result, ...(appCheck ? { appDemand: admitted as AppUpdateDemand } : {}) });
            }
            return result;
        };
        const parsed = cacheable && args.refresh !== true && (!options?.explicitRefresh || appCheck)
            ? await memo.pendingReads.run(
                `${key}\u0000${revision}`,
                flightSignal => runAction(flightSignal),
                { scope: memo, signal: context.signal },
            )
            : await runAction(context.signal);
        // A received source-row mutation ACK survives caller cancellation. Only a
        // read disclosure requires the original caller still to be current here.
        if (read || appCheck || actionId === 'registries.sources.list' || actionId === 'registries.sources.detect') {
            account.assertCurrent(); context.signal?.throwIfAborted();
        }
        return parsed;
    };
    const execute = (actionId: RegistryActionIdV1, input: unknown) => executeAdmitted(actionId,
        REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input));
    return { host: { ...defaultBound.host, execute, executeActionForSource: defaultBound.executeActionForSource, executeOnMachine: defaultBound.executeOnMachine }, executeAdmitted };
}

export async function createUiRegistryHostV1(account: LazyActionAccountContext, port: PromptLibraryStackActionPortV1,
    context: ActionExecutorContext, options?: Readonly<{ explicitRefresh?: boolean; skillMachineFallback?: RegistryHostDepsV1['skillMachineFallback'] }>) {
    return (await composeUiRegistryHostV1(account, port, context, options)).host;
}

export function createUiRegistryActionExecuteV1(account: LazyActionAccountContext,
    port: PromptLibraryStackActionPortV1, registryListRead?: RegistryListReadGroup): NonNullable<ActionExecutorDeps['registryActionExecute']> {
    return async ({ actionId, input, context, onReadSources }) => {
        const list = actionId === REGISTRY_ITEMS_LIST_ACTION_ID_V1
            ? REGISTRY_ACTION_INPUT_SCHEMAS_V1[REGISTRY_ITEMS_LIST_ACTION_ID_V1].parse(input) : undefined;
        const item = actionId === REGISTRY_ITEMS_READ_ACTION_ID_V1
            ? REGISTRY_ACTION_INPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(input) : undefined;
        const admitted = list ?? item ?? REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const memo = memoFor(account), key = registryReadKey(actionId, admitted);
        const itemRefresh = memo.refreshReads.delete(key);
        const listRefresh = list?.refresh === true;
        const retrySourceIds = listRefresh ? list.sourceIds : itemRefresh && item ? [item.sourceId] : undefined;
        return (await composeUiRegistryHostV1(account, port, context, {
            explicitRefresh: itemRefresh || actionId === 'registries.updates.check' || listRefresh,
            retrySourceIds, registryListRead, onReadSources,
        })).executeAdmitted(actionId, admitted);
    };
}
