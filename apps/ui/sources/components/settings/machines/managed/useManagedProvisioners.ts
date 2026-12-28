import * as React from 'react';
import { projectAccountManagedProvisioners, readMachineProvisionerHostAvailability } from '@happier-dev/cli-common/machines/managed/provisioners';
import type { MachineProvisionerCheckResultV1, MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { MACHINE_MANAGE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createManagedProvisionerClient, readManagedProvisionerFailureCode, type ManagedProvisionerReadResult } from './managedProvisionerClient';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { refreshManagedProvisionerAvailability } from './managedProvisionerAvailability';
import { retainDeep, retainShallow } from '@/sync/domains/state/structuralSharing';
import { readPluginAccountAvailability, usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { BUNDLED_MACHINE_PROVISIONER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { isAccountProvisionerAvailabilityPending, managedProvisionerCatalogReads } from './managedProvisionerCatalogReads';
import { useManagedProvisionerRuntimeHost } from './useManagedProvisionerPresentation';

const BUNDLED_PROVISIONER_KEYS_BY_PLUGIN_ID: ReadonlyMap<string, readonly Readonly<{ key: string; unconditionallyControllerLocal: boolean }>[]> = (() => {
    const byPlugin = new Map<string, Array<Readonly<{ key: string; unconditionallyControllerLocal: boolean }>>>();
    for (const [key, entry] of Object.entries(BUNDLED_MACHINE_PROVISIONER_DECLARATIONS)) {
        const pluginId = entry.contribution.pluginId;
        const list = byPlugin.get(pluginId) ?? [];
        const sp = entry.descriptor.sessionPlacement;
        list.push({ key, unconditionallyControllerLocal: sp?.kind === 'controller-local' && !('when' in sp && sp.when) });
        byPlugin.set(pluginId, list);
    }
    return byPlugin;
})();

function hasUncoveredAccountProvisionerCandidate(
    candidatePluginIds: readonly string[],
    selectedContributionKeys: ReadonlySet<string>,
): boolean {
    for (const pluginId of candidatePluginIds) {
        const bundled = BUNDLED_PROVISIONER_KEYS_BY_PLUGIN_ID.get(pluginId);
        // Any non-bundled (custom/Account-installed) plugin cannot be ruled out from bundled metadata alone.
        if (!bundled || bundled.length === 0) return true;
        if (bundled.some((entry) => !entry.unconditionallyControllerLocal && !selectedContributionKeys.has(entry.key))) {
            return true;
        }
    }
    return false;
}
const EMPTY_PROVISIONERS: MachineProvisionersListResultV1['provisioners'] = [];
const readInitialCatalogRevision = () => 0;
type ProvisionerChecks = Readonly<Record<string, ManagedProvisionerReadResult<MachineProvisionerCheckResultV1>>>;
const EMPTY_CHECKS: ProvisionerChecks = Object.freeze({});
type ProvisionerPresentation = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    binding: ServerCredentialAccountScopeBinding | null; accountId: string | null; requestKey: string;
    provisioners: MachineProvisionersListResultV1['provisioners']; checks: ProvisionerChecks;
    error: string | null; loading: boolean;
    settled: Readonly<{ binding: ServerCredentialAccountScopeBinding; requestKey: string; contributionKeys: ReadonlySet<string> }> | null;
}>;
// Like managed inventory, retain only presentation under the existing Account
// lifetime. Unmount still cancels reads; this grants no execution authority.
const presentations = new WeakMap<ServerAccountScopeLifetime, Map<string, ProvisionerPresentation>>();

function useManagedProvisionerCatalogSource(serverId: string, contributionKey: string | undefined, enabled: boolean, includeAccount: boolean) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const homeId = getServerProfileById(serverId)?.serverIdentityId?.trim() || null;
    const contribution = React.useMemo(() => parseQualifiedPluginContributionKey(contributionKey), [contributionKey]);
    // Account declarations arrive through sync independently of this mounted
    // catalog. Consume their publication so a cold read recovers without Retry.
    const accountReader = usePluginAccountAvailabilityReader(includeAccount ? binding?.scope ?? null : null, contribution?.pluginId,
        { enabled: enabled && includeAccount, exact: contribution?.pluginId !== undefined });
    return { binding, resolution, homeId, contribution, accountReader };
}

/** Demand belongs to the mounted Create surface, and all data retires with its exact Home credential. */
export function useManagedProvisioners(serverId: string, onApprovalPending?: (registration: ActionApprovalRegistration) => void,
    controller?: ManagedControllerV1, demand?: Readonly<{ enabled?: boolean; contributionKey?: string; controllerOnly?: true }>) {
    const enabled = demand?.enabled !== false;
    const includeAccount = !demand?.controllerOnly;
    const source = useManagedProvisionerCatalogSource(serverId, demand?.contributionKey, enabled, includeAccount);
    return useManagedProvisionerCatalog(source, serverId, enabled, includeAccount, demand?.contributionKey, controller, onApprovalPending);
}

function readHostPlacement(host: ReturnType<typeof useManagedProvisionerRuntimeHost>,
    provisioner: Pick<MachineProvisionersListResultV1['provisioners'][number], 'descriptor' | 'acquireExecutionTarget'> | undefined,
    controller: ManagedControllerV1 | undefined) {
    return host && host !== 'unavailable' && provisioner?.acquireExecutionTarget
        ? readMachineProvisionerHostAvailability({ ...host, provisioner: provisioner.descriptor,
            acquireExecutionTarget: provisioner.acquireExecutionTarget, controller }) : null;
}

/** Use the current Account declaration before issuing a Machine read for a one-off launch. */
export function useManagedConfigurationProvisioners(input: Readonly<{
    serverId: string; provisionerKey: string; catalogContributionKey?: string;
    enabled: boolean; presetOnly: boolean; standalone: boolean; pooled: boolean;
    controllerCandidate?: ManagedControllerV1; controllerIsNamed: boolean;
    onApprovalPending: (registration: ActionApprovalRegistration) => void;
}>) {
    const { serverId, provisionerKey, catalogContributionKey, controllerCandidate, presetOnly, standalone, pooled } = input;
    const source = useManagedProvisionerCatalogSource(serverId, catalogContributionKey, input.enabled, true);
    const { accountReader, contribution } = source;
    // A named controller may have its own installed version of the contribution. Only an automatic fallback can be skipped.
    const preferAccount = input.enabled && standalone && !pooled && !input.controllerIsNamed;
    const accountSelection = React.useMemo(() => contribution
        ? accountReader?.readCurrentAccountExecution(contribution.pluginId) : undefined, [accountReader, contribution]);
    const accountExecutionAvailable = accountSelection?.kind === 'available';
    const accountDeclaration = React.useMemo(() => {
        if ((!preferAccount && (!presetOnly || pooled)) || !contribution || accountSelection?.kind !== 'available') return undefined;
        return projectAccountManagedProvisioners([accountSelection]).find(entry => entry.contribution.localId === contribution.localId
            && entry.acquireExecutionTarget === 'account');
    }, [accountSelection, contribution, pooled, preferAccount, presetOnly]);
    const accountHost = useManagedProvisionerRuntimeHost({
        serverId, accountScope: !presetOnly || accountDeclaration ? source.binding?.scope : null,
    });
    const creationDeclaration = preferAccount ? accountDeclaration : undefined;
    const accountPlacement = readHostPlacement(accountHost, creationDeclaration, controllerCandidate);
    const directAccountPlacement = accountPlacement?.executionTarget === 'account' ? accountPlacement : null;
    const hostPlacementPending = !!controllerCandidate && !!creationDeclaration && accountHost === null;
    // Machine discovery can supply a declaration the Account did not expose. A retained card can guide the scope
    // switch, but options wait for the revalidated catalog.
    const [discoveredAccountPlacement, setDiscoveredAccountPlacement] = React.useState(false);
    const accountAcquire = standalone && (directAccountPlacement !== null || discoveredAccountPlacement);
    const requestedController = accountAcquire ? undefined : controllerCandidate;
    // Daemon-only provisioners absent from Account execution availability (e.g. Devcontainer in Add Sandbox)
    // must read their declaration from the present controller during presetOnly authoring.
    const needsControllerForPreset = presetOnly && !accountExecutionAvailable;
    const requestedControllerPresent = useServerScopedMachine((presetOnly && !needsControllerForPreset) || !input.enabled ? '' : serverId, requestedController?.machineId,
        React.useCallback((machine: Machine | null) => !!machine && isMachineVisibleForSelection(machine)
            && machine.installationId === requestedController?.installationId, [requestedController?.installationId]));
    const catalogController = (!presetOnly || needsControllerForPreset) && input.enabled && requestedControllerPresent ? requestedController : undefined;
    const catalogPlacementAvailable = presetOnly || requestedController === undefined || catalogController !== undefined;
    const catalog = useManagedProvisionerCatalog(source, serverId, input.enabled && !hostPlacementPending && catalogPlacementAvailable,
        true, catalogContributionKey, catalogController, input.onApprovalPending);
    const catalogProvisioner = catalog.provisionersByKey.get(provisionerKey);
    const hostAvailability = directAccountPlacement ?? (presetOnly || pooled ? null : readHostPlacement(accountHost, catalogProvisioner, controllerCandidate));
    // A preset is written down, not created, so its page needs no place to create from. It reads the provider's sizes and
    // prices where this device can ask: with the Account's own sign-in, or through the present controller.
    // What a computer would be installed with doesn't matter for reading.
    const presetReads = presetOnly && !pooled && catalogProvisioner !== undefined && (catalogController !== undefined
        || catalogProvisioner.acquireExecutionTarget === 'account' && accountHost !== null && accountHost !== 'unavailable'
        && readMachineProvisionerHostAvailability({ host: accountHost.host, provisioner: catalogProvisioner.descriptor,
            acquireExecutionTarget: 'account' }).available);
    const discoveredTarget = catalogProvisioner?.acquireExecutionTarget === 'daemon' ? 'daemon' : hostAvailability?.executionTarget;
    const adoptDiscovery = standalone && !directAccountPlacement && discoveredTarget !== undefined && accountAcquire !== (discoveredTarget === 'account');
    React.useEffect(() => {
        if (adoptDiscovery) setDiscoveredAccountPlacement(discoveredTarget === 'account');
    }, [adoptDiscovery, discoveredTarget]);
    return { ...catalog, current: catalog.current && !adoptDiscovery, provisioner: catalogProvisioner, accountHost, hostAvailability, presetReads, accountAcquire,
        placementPending: hostPlacementPending || adoptDiscovery, requestedController, catalogController, catalogPlacementAvailable };
}

function useManagedProvisionerCatalog(source: ReturnType<typeof useManagedProvisionerCatalogSource>, serverId: string,
    enabled: boolean, includeAccount: boolean, contributionKey: string | undefined, controller: ManagedControllerV1 | undefined,
    onApprovalPending: ((registration: ActionApprovalRegistration) => void) | undefined) {
    const { binding, resolution, homeId, contribution, accountReader } = source;
    const requestKey = JSON.stringify([homeId, controller?.machineId, controller?.installationId, contributionKey, includeAccount]);
    const lifetime = captureActiveServerAccountScopeLifetime();
    // Controller resolution may still be pending on remount. As on a mounted
    // controller change, keep this Home's last cards while the new request answers.
    const presentationKey = JSON.stringify([serverId, homeId, contributionKey, includeAccount]);
    const retained = lifetime?.isCurrent() ? presentations.get(lifetime)?.get(presentationKey) : undefined;
    const [state, setState] = React.useState<ProvisionerPresentation>(() => retained ?? {
        lifetime, binding: null, accountId: null, requestKey: '', provisioners: EMPTY_PROVISIONERS, checks: EMPTY_CHECKS, error: null, loading: false, settled: null,
    });
    React.useEffect(() => {
        if (!lifetime?.isCurrent() || state.lifetime !== lifetime || state.requestKey !== requestKey || !state.accountId) return;
        const entries = presentations.get(lifetime) ?? new Map<string, ProvisionerPresentation>();
        entries.set(presentationKey, state);
        presentations.set(lifetime, entries);
    }, [lifetime, presentationKey, requestKey, state]);
    const setChecks = React.useCallback((update: React.SetStateAction<ProvisionerChecks>) => setState(current => retainShallow(current, { ...current,
        checks: retainDeep(current.checks, typeof update === 'function' ? update(current.checks) : update),
    })), []);
    // Presence projections may recreate equivalent controller objects. Only the semantic
    // request key changes demand; the ref supplies that render's typed inputs to the effect.
    const controllerRef = React.useRef(controller);
    controllerRef.current = controller;
    const reads = enabled && binding && homeId ? managedProvisionerCatalogReads(binding, homeId, requestKey) : null;
    const approvalRef = React.useRef(onApprovalPending);
    approvalRef.current = onApprovalPending;
    const handlesApproval = onApprovalPending !== undefined;
    const subscribe = React.useCallback((notify: () => void) => reads?.subscribe(notify,
        handlesApproval ? registration => approvalRef.current?.(registration) : undefined) ?? (() => {}), [reads, handlesApproval]);
    const refreshRevision = React.useSyncExternalStore(subscribe, reads?.getRevision ?? readInitialCatalogRevision, readInitialCatalogRevision);
    // Recover from a cold `account_availability_not_loaded` once Account Availability publishes,
    // without aborting or re-issuing controller reads on ordinary bundled declaration loads.
    const awaitingAccountAvailabilityRef = React.useRef(false);
    const [accountAvailabilityRetryRevision, bumpAccountAvailabilityRetry] = React.useReducer(value => value + 1, 0);
    const isAccountAvailabilityReady = React.useCallback((reader: typeof accountReader) => {
        if (!reader) return false;
        // Exact single-plugin readers publish `namedInventoryOnly: true`, so broad
        // family candidate reads stay pending even after the selected plugin is ready.
        const readinessCheck = contribution
            ? reader.readCurrentAccountExecution(contribution.pluginId)
            : reader.readCurrentAccountExecutionCandidatePluginIds?.({ family: 'machineProvisioners' });
        return !(readinessCheck?.kind === 'unavailable' && readinessCheck.code === 'account_availability_not_loaded');
    }, [contribution]);
    React.useEffect(() => {
        if (!awaitingAccountAvailabilityRef.current || !isAccountAvailabilityReady(accountReader)) return;
        awaitingAccountAvailabilityRef.current = false;
        bumpAccountAvailabilityRetry();
    }, [accountReader, isAccountAvailabilityReady]);
    // Async callers (a returned Connect sheet, a finished repair) call refresh after a bearer refresh may have
    // replaced the binding and its reads; refresh always demands the mounted catalog's current read.
    const refreshTarget = React.useRef({ binding, homeId, contribution, controller, includeAccount, reads });
    refreshTarget.current = { binding, homeId, contribution, controller, includeAccount, reads };
    const refresh = React.useCallback(() => {
        const { binding, homeId, contribution, controller, includeAccount, reads } = refreshTarget.current;
        if (binding && homeId) {
            // Publish the read lifecycle with the demand, even when the answer
            // retains the same catalog objects through structural sharing.
            setState(current => retainShallow(current, { ...current, loading: true }));
            refreshManagedProvisionerAvailability(binding, { homeId, ...(controller ? { controller } : {}), includeAccount,
                ...(contribution ? { contribution } : {}) });
        }
        reads?.refresh();
    }, []);
    const client = React.useMemo(() => binding && homeId ? createManagedProvisionerClient(binding.scope, homeId) : null, [binding, homeId]);
    React.useEffect(() => {
        const selectedController = controllerRef.current;
        if (!enabled || !binding || !reads || !homeId) return;
        const abort = new AbortController();
        const isCurrent = () => !abort.signal.aborted && binding.isCurrent() && reads.getRevision() === refreshRevision;
        // A profile refresh retires the binding and replaces it for the same Account: the read stops and the last
        // answer stays until the replacement's read answers. Another Account never sees it.
        const retirement = binding.onRetire(() => abort.abort());
        setState(current => {
            const keepPresentation = current.lifetime === lifetime && current.accountId === binding.accountId;
            return retainShallow(current, { lifetime, binding, accountId: binding.accountId, requestKey,
                provisioners: keepPresentation ? current.provisioners : EMPTY_PROVISIONERS,
                // Cards stay across a new controller; what the last one answered about them doesn't.
                checks: keepPresentation && current.requestKey === requestKey ? current.checks : EMPTY_CHECKS,
                settled: keepPresentation ? current.settled : null,
                // Manage was decided for the previous target. Keep its offers while the next target answers.
                error: keepPresentation && (current.error !== MACHINE_MANAGE_REQUIRED || current.requestKey === requestKey)
                    ? current.error : null, loading: true });
        });
        const publish = (result: ManagedProvisionerReadResult<MachineProvisionersListResultV1>,
            accountResult?: ManagedProvisionerReadResult<MachineProvisionersListResultV1>) => {
            if (!isCurrent()) return;
            setState(current => {
                if (current.binding !== binding || current.requestKey !== requestKey) return current;
                // Account availability that has not loaded yet is readiness, not an answer: the read stays
                // pending and runs again when the Account projection publishes (`accountReader` below).
                if (isAccountProvisionerAvailabilityPending(result)) return retainShallow(current, { ...current, error: null });
                const provisioners = [...(result.kind === 'succeeded' ? result.value.provisioners
                    : current.provisioners.filter(entry => accountResult?.kind !== 'succeeded' || entry.acquireExecutionTarget !== 'account'))];
                const seen = new Set(provisioners.map(entry => buildQualifiedPluginContributionKey(entry.contribution)));
                const contributionKeys = result.kind === 'succeeded' ? new Set(seen) : new Set<string>();
                // The selected daemon owns its installed catalog and OS filtering. Account creation
                // offers are also available when that installation has no copy of their declaration.
                const accountEntries = accountResult?.kind === 'succeeded' ? accountResult.value.provisioners
                    : accountResult?.kind === 'failed' ? current.provisioners : EMPTY_PROVISIONERS;
                for (const entry of accountEntries) {
                    const key = buildQualifiedPluginContributionKey(entry.contribution);
                    if (entry.acquireExecutionTarget !== 'account') continue;
                    if (accountResult?.kind === 'succeeded') contributionKeys.add(key);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    provisioners.push(entry);
                }
                const previousKeys = current.settled?.contributionKeys;
                const settled = retainShallow(current.settled ?? undefined, { binding, requestKey,
                    contributionKeys: previousKeys?.size === contributionKeys.size && [...contributionKeys].every(key => previousKeys.has(key))
                        ? previousKeys : contributionKeys });
                return retainShallow(current, { ...current, settled, loading: false,
                    provisioners: retainDeep(current.provisioners, provisioners),
                    error: result.kind === 'failed' ? readManagedProvisionerFailureCode(result)
                        : accountResult?.kind === 'failed' && !isAccountProvisionerAvailabilityPending(accountResult) ? accountResult.code : null });
            });
        };
        const awaitAccountAvailability = () => {
            // If Account Availability published while this read was in flight, the
            // subscription effect already ran with awaiting=false; retry immediately.
            if (isAccountAvailabilityReady(readPluginAccountAvailability(binding.scope))) {
                awaitingAccountAvailabilityRef.current = false;
                bumpAccountAvailabilityRetry();
                return;
            }
            awaitingAccountAvailabilityRef.current = true;
        };
        const selectedRead = reads.read('selected', selectedController, contribution ?? undefined);
        void selectedRead.then(async result => {
            if (!isCurrent()) return;
            if (isAccountProvisionerAvailabilityPending(result)) awaitAccountAvailability();
            if (!includeAccount || !selectedController || contribution) {
                publish(result);
                return;
            }
            const accountPending: ManagedProvisionerReadResult<MachineProvisionersListResultV1> = {
                kind: 'failed',
                code: 'account_availability_not_loaded',
            };
            if (result.kind === 'succeeded') {
                const candidateCheck = readPluginAccountAvailability(binding.scope)
                    .readCurrentAccountExecutionCandidatePluginIds?.({ family: 'machineProvisioners' });
                if (candidateCheck?.kind === 'unavailable' && candidateCheck.code === 'account_availability_not_loaded') {
                    awaitAccountAvailability();
                    publish(result, accountPending);
                    return;
                }
                const selectedKeys = new Set(result.value.provisioners.map(entry => buildQualifiedPluginContributionKey(entry.contribution)));
                if (candidateCheck?.kind === 'available'
                    && !hasUncoveredAccountProvisionerCandidate(candidateCheck.pluginIds, selectedKeys)) {
                    publish(result);
                    return;
                }
                // Publish controller provisioners immediately while keeping any retained Account
                // offers until the remaining Account declarations settle.
                if (result.value.provisioners.length > 0) {
                    publish(result, accountPending);
                }
            } else {
                publish(result, accountPending);
            }
            const accountResult = await reads.read('account');
            if (!isCurrent()) return;
            if (isAccountProvisionerAvailabilityPending(accountResult)) awaitAccountAvailability();
            publish(result, accountResult);
        });
        return () => { abort.abort(); retirement.dispose(); };
    }, [enabled, binding, reads, homeId, requestKey, contribution, refreshRevision, lifetime, accountAvailabilityRetryRevision, includeAccount, isAccountAvailabilityReady]);
    const boundAccountId = binding?.isCurrent() ? binding.accountId : resolution.kind === 'bound' ? resolution.scope.accountId : null;
    const sameAccount = state.lifetime === lifetime && (boundAccountId !== null ? state.accountId === boundAccountId
        : resolution.kind === 'resolving' && lifetime?.isCurrent() === true && retained === state);
    // The last answer of this Account stays while a re-read runs: a new controller, or a refreshed credential binding.
    const visible = !enabled ? { provisioners: EMPTY_PROVISIONERS, error: null, loading: false }
        : sameAccount && binding?.isCurrent() && state.binding === binding && state.requestKey === requestKey ? state
        : sameAccount ? { provisioners: state.provisioners, error: null, loading: true } : {
        provisioners: EMPTY_PROVISIONERS, error: resolution.kind === 'resolving' || resolution.kind === 'bound' ? null : resolution.kind,
        loading: resolution.kind === 'resolving' || resolution.kind === 'bound',
    };
    const settledCurrent = enabled && sameAccount && homeId !== null && binding?.isCurrent() === true
        && state.settled?.binding === binding && state.settled.requestKey === requestKey;
    const isCurrentFor = React.useCallback((key: string) => settledCurrent && state.settled?.contributionKeys.has(key) === true,
        [settledCurrent, state.settled]);
    const provisionersByKey = React.useMemo(() => {
        const index = new Map<string, MachineProvisionersListResultV1['provisioners'][number]>();
        for (const provisioner of visible.provisioners) {
            const key = buildQualifiedPluginContributionKey(provisioner.contribution);
            if (!index.has(key)) index.set(key, provisioner);
        }
        return index;
    }, [visible.provisioners]);
    return { binding, resolution, homeId, client, accountReader, provisioners: visible.provisioners, provisionersByKey, isCurrentFor,
        checks: enabled && sameAccount ? state.checks : EMPTY_CHECKS, setChecks,
        error: enabled && binding && !homeId ? 'unsupported_action' : visible.error,
        // Read demand and initial presentation are separate: an equal revalidation
        // still refreshes native checks without withdrawing this Account's answer.
        reading: enabled && binding && !homeId ? false : visible.loading,
        loading: enabled && binding && !homeId ? false : visible.loading && (!sameAccount || state.settled === null),
        current: enabled && sameAccount && homeId !== null && binding?.isCurrent() === true
            && state.settled?.binding === binding && state.settled.requestKey === requestKey && state.error === null,
        refresh };
}
