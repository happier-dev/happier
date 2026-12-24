import * as React from 'react';

import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isMachineProvisionerCredentialPurposeRequiredV1,
    isMachineProvisionerWorkspaceAttachmentV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { readRemoteHostSavedCredentialRefV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { createManagedCredentialSelectionV1, type ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useMachineListForServer } from '@/sync/store/hooks';
import { useManagedControllerScope } from './useManagedControllerScope';
import { launchManagedProvisionerRepair } from './launchManagedProvisionerRepair';
import { readCurrentManagedMachineInventoryMachines } from './managedMachineInventorySnapshotReader';
import { useManagedProvisioners } from './useManagedProvisioners';
import { attachRemoteWorkspace, readAttachableRemoteWorkspaces,
    type AttachableRemoteWorkspaceAccount, type AttachableRemoteWorkspaceRequest,
    type AttachRemoteWorkspaceChoice, type AttachRemoteWorkspaceOutcome } from './attachableRemoteWorkspaceActions';

const attachSelectors = { attachExisting: true } as const;
function bindsSavedRemoteHost({ workspaceAttachment }: AttachableRemoteWorkspaceRequest['descriptor']): boolean {
    return workspaceAttachment?.resourceIdentityPaths?.includes('remoteHostId') === true;
}

type Account = Readonly<{
    bindingId: string;
    title: string;
    workspaceId?: string;
    target?: string | null;
    controller: ManagedControllerV1 & Readonly<{ name: string }>;
    workspaces: AttachableRemoteWorkspaceAccount['workspaces'];
}>;
type AccountChoice = Omit<Account, 'workspaces'> & Readonly<{ needsSavedCredential?: boolean }>;
type Candidate = Readonly<{ account: AccountChoice; request: AttachableRemoteWorkspaceRequest }>;
type Settlement = Readonly<{
    request: AttachableRemoteWorkspaceRequest;
    retryRevision: number;
    result: Awaited<ReturnType<typeof readAttachableRemoteWorkspaces>>;
}>;
type GroupBinding = NonNullable<ReturnType<typeof useManagedProvisioners>['binding']>;
type GroupSettlement = Readonly<{
    binding: GroupBinding;
    requestKey: string;
    retryRevision: number;
    result: Settlement['result'];
}>;
type InFlightGroupRequest = Readonly<{
    abort: AbortController;
    binding: GroupBinding;
    requestKey: string;
    retryRevision: number;
}>;

function attachableRequestFingerprint(request: AttachableRemoteWorkspaceRequest): string {
    return JSON.stringify([
        request.scope.serverId,
        request.scope.accountId,
        request.homeId,
        request.controller.machineId,
        request.controller.installationId,
        request.contribution.pluginId,
        request.contribution.localId,
        request.selectors,
        request.credentials ?? null,
        request.descriptor.schemaVersion ?? null,
    ]);
}
export type AttachableRemoteWorkspaceAccountGroup =
    | Readonly<{
        kind: 'loading';
        bindingId: string;
        title: string;
        controller: ManagedControllerV1 & Readonly<{ name: string }>;
    }>
    | Readonly<{
        kind: 'ready';
        bindingId: string;
        title: string;
        controller: ManagedControllerV1 & Readonly<{ name: string }>;
        workspaces: AttachableRemoteWorkspaceAccount['workspaces'];
    }>
    | Readonly<{
        kind: 'failed';
        bindingId: string;
        title: string;
        controller: ManagedControllerV1 & Readonly<{ name: string }>;
        code: string;
        message: string | null;
        retry(): void;
    }>;
export type AttachableRemoteHostEntry = Readonly<{
    bindingId: string;
    workspaceId: string;
    title: string;
    target: string | null;
    /** Its password or key isn't saved with the host, so no other Machine can sign in there yet. */
    needsSavedCredential?: boolean;
    controller: ManagedControllerV1 & Readonly<{ name: string }>;
}>;
export type AttachableRemoteWorkspaces = Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'choose_account'; accounts: readonly AccountChoice[] }>
    | Readonly<{ kind: 'ready'; accounts: readonly Account[];
        attach(input: AttachRemoteWorkspaceChoice & Readonly<{ bindingId: string }>): Promise<AttachRemoteWorkspaceOutcome> }>
    | Readonly<{ kind: 'groups'; controllerName: string; accounts: readonly AttachableRemoteWorkspaceAccountGroup[];
        remoteHosts: readonly AttachableRemoteHostEntry[];
        attach(input: AttachRemoteWorkspaceChoice & Readonly<{ bindingId: string }>): Promise<AttachRemoteWorkspaceOutcome> }>
    | Readonly<{ kind: 'failed'; code: string; message: string | null; retry(): void }>;

export function useAttachableRemoteWorkspaces(input: Readonly<{
    serverId: string;
    open: boolean;
    bindingId?: string;
    /** List all connected accounts and saved Remote Hosts in parallel with per-provider failure isolation (Add menu). */
    listAll?: boolean;
    /**
     * A saved Remote Host (Remote Hosts "Use folders here"): the provisioners that attach it by id are the choices,
     * with no connected-account step; the controller binds the host's own saved credential.
     */
    remoteHost?: Readonly<{ id: string; name: string }>;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
}>): AttachableRemoteWorkspaces {
    const approval = React.useRef(input.onApprovalPending);
    approval.current = input.onApprovalPending;
    const onApprovalPending = React.useCallback((registration: ActionApprovalRegistration) => approval.current?.(registration), []);
    const controllerScope = useManagedControllerScope({ serverId: input.serverId, disabled: !input.open,
        observeThisComputer: false, testIDPrefix: 'project-remote-workspace.controller' });
    const controller = controllerScope.controller;
    const machineId = controller?.machineId;
    const installationId = controller?.installationId;
    const controllerNames = useMachineListForServer(input.serverId, input.open && Boolean(machineId), true, 'name');
    const controllerName = machineId
        ? getMachineDisplayName(controllerScope.machine ?? { id: machineId, absence: 'unlisted' }, controllerNames ?? [])
        : null;
    const catalog = useManagedProvisioners(input.serverId, onApprovalPending, controller, {
        enabled: input.open && !!controller,
        controllerOnly: true,
    });
    const { binding, current, homeId, provisioners, isCurrentFor } = catalog;
    const remoteHostId = input.remoteHost?.id;
    const remoteHostName = input.remoteHost?.name;
    const available = React.useMemo(() => current ? provisioners.filter(({ contribution }) =>
        isCurrentFor(buildQualifiedPluginContributionKey(contribution))) : [], [current, provisioners, isCurrentFor]);
    const readSavedHosts = !remoteHostId && available.some(({ descriptor }) => bindsSavedRemoteHost(descriptor));
    const hostCatalog = useRemoteHostCatalogSnapshot(readSavedHosts ? binding?.scope : null);
    const savedHosts = hostCatalog?.data;
    const candidates = React.useMemo<readonly Candidate[]>(() => {
        if (!input.open || !binding?.isCurrent() || !current || !homeId || !machineId || !installationId || !controllerName) return [];
        const selectedController = { machineId, installationId };
        return available.flatMap<Candidate>(({ descriptor, contribution, occurrenceId, credentialPurposes }) => {
            const request = { scope: binding.scope, homeId, controller: selectedController, contribution, descriptor };
            const controller = { ...selectedController, name: controllerName };
            if (bindsSavedRemoteHost(descriptor)) {
                const hosts = remoteHostId && remoteHostName !== undefined
                    ? [{ id: remoteHostId, name: remoteHostName, target: null, needsSavedCredential: false }]
                    : (savedHosts ?? []).map((host) => ({ id: host.id, name: host.name, target: host.ssh?.target ?? null,
                        needsSavedCredential: readRemoteHostSavedCredentialRefV1(host.ssh) === null }));
                return hosts.flatMap(({ id, name, target, needsSavedCredential }) => {
                    const selectors = { remoteHostId: id };
                    if (!isMachineProvisionerWorkspaceAttachmentV1(descriptor, selectors, 'options')
                        || credentialPurposes?.some(({ purpose }) =>
                            isMachineProvisionerCredentialPurposeRequiredV1(descriptor, purpose.purpose, selectors))) return [];
                    return [{
                        account: { bindingId: JSON.stringify([selectedController, occurrenceId, id]), title: name, target, needsSavedCredential, controller, workspaceId: id },
                        request: { ...request, selectors, savedHost: { id, name } },
                    }];
                });
            }
            if (remoteHostId || !isMachineProvisionerWorkspaceAttachmentV1(descriptor, attachSelectors, 'options')) return [];
            const required = credentialPurposes?.filter(({ purpose }) =>
                isMachineProvisionerCredentialPurposeRequiredV1(descriptor, purpose.purpose, attachSelectors));
            // The attachment listing is for a person's own connected Account.
            // F8 authorizes the exact selected binding on each Home Action.
            if (required?.length !== 1) return [];
            const { purpose, options } = required[0]!;
            return options.flatMap(({ label, value }) => {
                if (!('accountId' in value)) return [];
                return [{
                    account: {
                        bindingId: JSON.stringify([selectedController, occurrenceId, purpose, value]),
                        title: label, controller,
                    },
                    request: { ...request,
                        credentials: [createManagedCredentialSelectionV1(purpose, value)], selectors: attachSelectors },
                }];
            });
        });
    }, [binding, current, homeId, input.open, installationId, machineId, controllerName, available, remoteHostId, remoteHostName, savedHosts]);

    const listAll = input.listAll === true;
    const candidate = !listAll && input.bindingId ? candidates.find(({ account }) => account.bindingId === input.bindingId) : undefined;
    const request = candidate?.request;
    const [settlement, setSettlement] = React.useState<Settlement>();
    const [retryRevision, retry] = React.useReducer(value => value + 1, 0);
    React.useEffect(() => {
        if (listAll || !binding || !request) return;
        const abort = new AbortController();
        const retirement = binding.onRetire(() => abort.abort());
        const publish = (result: Settlement['result']) => {
            if (!abort.signal.aborted && binding.isCurrent()) setSettlement({ request, retryRevision, result });
        };
        void readAttachableRemoteWorkspaces({ ...request, signal: abort.signal,
            onApprovalPending: approval.current ? onApprovalPending : undefined })
            .then(publish, () => publish({ kind: 'failed', code: 'provider_unavailable', message: null }));
        return () => { abort.abort(); retirement.dispose(); };
    }, [binding, listAll, request, onApprovalPending, retryRevision]);

    // Multi-provider flat listing (`listAll`): each connected account lists in parallel with its own
    // AbortController so retrying one failed provider never aborts sibling in-flight accounts, and
    // settlements are keyed by active binding + stable request fingerprint rather than ephemeral object identity.
    const accountCandidates = React.useMemo(
        () => (listAll ? candidates.filter(({ account }) => !account.workspaceId) : []),
        [candidates, listAll],
    );
    const remoteHostCandidates = React.useMemo(
        () => (listAll ? candidates.filter(({ account }) => Boolean(account.workspaceId)) : []),
        [candidates, listAll],
    );
    const accountEntries = React.useMemo(
        () => accountCandidates.map((item) => ({
            candidate: item,
            requestKey: attachableRequestFingerprint(item.request),
        })),
        [accountCandidates],
    );
    const [groupSettlements, setGroupSettlements] = React.useState<Readonly<Record<string, GroupSettlement>>>({});
    const [groupRetryRevisions, setGroupRetryRevisions] = React.useState<Readonly<Record<string, number>>>({});
    const retryGroup = React.useCallback((bindingId: string) => {
        setGroupRetryRevisions((current) => ({ ...current, [bindingId]: (current[bindingId] ?? 0) + 1 }));
    }, []);
    const groupDemandKey = React.useMemo(
        () => accountEntries
            .map(({ candidate: item, requestKey }) => `${item.account.bindingId}:${requestKey}:${groupRetryRevisions[item.account.bindingId] ?? 0}`)
            .join('|'),
        [accountEntries, groupRetryRevisions],
    );
    const currentGroupSettlements = React.useRef(groupSettlements);
    currentGroupSettlements.current = groupSettlements;
    const currentBindingRef = React.useRef(binding);
    currentBindingRef.current = binding;
    const currentCandidatesRef = React.useRef(candidates);
    currentCandidatesRef.current = candidates;
    const accountEntriesRef = React.useRef(accountEntries);
    accountEntriesRef.current = accountEntries;
    const groupRetryRevisionsRef = React.useRef(groupRetryRevisions);
    groupRetryRevisionsRef.current = groupRetryRevisions;
    const [inFlightGroupsRef] = React.useState<{ current: Map<string, InFlightGroupRequest> }>(() => ({ current: new Map() }));
    const abortAllInFlightGroups = React.useCallback(() => {
        for (const entry of inFlightGroupsRef.current.values()) {
            entry.abort.abort();
        }
        inFlightGroupsRef.current.clear();
    }, []);

    React.useEffect(() => {
        if (!listAll || !input.open || !binding) {
            abortAllInFlightGroups();
            currentGroupSettlements.current = {};
            setGroupSettlements((prev) => (Object.keys(prev).length === 0 ? prev : {}));
            return;
        }
        const retirement = binding.onRetire(() => {
            abortAllInFlightGroups();
        });
        return () => {
            retirement.dispose();
            abortAllInFlightGroups();
            currentGroupSettlements.current = {};
            setGroupSettlements((prev) => (Object.keys(prev).length === 0 ? prev : {}));
        };
    }, [abortAllInFlightGroups, binding, input.open, listAll]);

    React.useEffect(() => {
        if (!listAll || !input.open || !binding) return;
        const currentEntries = accountEntriesRef.current;
        const revisions = groupRetryRevisionsRef.current;
        const activeIds = new Set(currentEntries.map(({ candidate: item }) => item.account.bindingId));
        for (const [id, entry] of inFlightGroupsRef.current.entries()) {
            if (!activeIds.has(id) || entry.binding !== binding) {
                entry.abort.abort();
                inFlightGroupsRef.current.delete(id);
            }
        }
        for (const { candidate: item, requestKey } of currentEntries) {
            const id = item.account.bindingId;
            const rev = revisions[id] ?? 0;
            const existing = currentGroupSettlements.current[id];
            if (
                existing
                && existing.binding === binding
                && existing.requestKey === requestKey
                && existing.retryRevision === rev
            ) {
                continue;
            }
            const inFlight = inFlightGroupsRef.current.get(id);
            if (
                inFlight
                && inFlight.binding === binding
                && inFlight.requestKey === requestKey
                && inFlight.retryRevision === rev
            ) {
                continue;
            }
            if (inFlight) {
                inFlight.abort.abort();
                inFlightGroupsRef.current.delete(id);
            }
            const abort = new AbortController();
            const entry: InFlightGroupRequest = { abort, binding, requestKey, retryRevision: rev };
            inFlightGroupsRef.current.set(id, entry);
            const publish = (result: Settlement['result']) => {
                if (inFlightGroupsRef.current.get(id) === entry) {
                    inFlightGroupsRef.current.delete(id);
                }
                if (abort.signal.aborted || !binding.isCurrent() || currentBindingRef.current !== binding) return;
                setGroupSettlements((prev) => ({
                    ...prev,
                    [id]: { binding, requestKey, retryRevision: rev, result },
                }));
            };
            void readAttachableRemoteWorkspaces({
                ...item.request,
                signal: abort.signal,
                onApprovalPending: approval.current ? onApprovalPending : undefined,
            }).then(publish, () => publish({ kind: 'failed', code: 'provider_unavailable', message: null }));
        }
    }, [binding, groupDemandKey, input.open, listAll, onApprovalPending]);

    const selection = settlement?.request === request && settlement?.retryRevision === retryRevision ? settlement : undefined;
    const currentSelection = React.useRef<Settlement | undefined>(undefined);
    currentSelection.current = selection;
    const repairable = (outcome: AttachRemoteWorkspaceOutcome, request: AttachableRemoteWorkspaceRequest,
        choice: AttachRemoteWorkspaceChoice): AttachRemoteWorkspaceOutcome => {
        const action = outcome.kind === 'failed' ? outcome.repairAction : undefined;
        if (outcome.kind !== 'failed' || !action || !binding) return outcome;
        return { ...outcome, repair: signal => launchManagedProvisionerRepair({ action, controller: request.controller,
            serverId: input.serverId, binding, signal, isCurrent: () => binding.isCurrent() && !signal.aborted,
            onApprovalPending: choice.onApprovalPending }) };
    };
    React.useEffect(() => () => { currentSelection.current = undefined; }, []);
    if (!input.open) return { kind: 'loading' };
    const controllerOffline = controllerScope.machineList === 'settled'
        && controllerScope.hasCandidates && !controllerScope.hasOnlineCandidate;
    if (!controller && (controllerScope.machineList === 'unavailable' || controllerOffline)) {
        return { kind: 'failed', code: 'target_unavailable',
            message: controllerOffline ? t('errors.machineNotAnswering') : null,
            retry: () => { void getSyncSingleton().refreshMachines({ serverId: input.serverId }).catch(() => {}); } };
    }
    if (catalog.error) return { kind: 'failed', code: catalog.error, message: null, retry: catalog.refresh };
    if (!controller && controllerScope.machineList === 'settled') return { kind: 'choose_account', accounts: [] };
    if (!binding || !current) return { kind: 'loading' };
    // Wait to choose a source until the host catalog answers, so an Account cannot auto-open ahead of its hosts.
    const loadingHosts = readSavedHosts && !savedHosts && (!hostCatalog || hostCatalog.catalog.status === 'loading');
    if (listAll) {
        if (catalog.loading || loadingHosts) return { kind: 'loading' };
        if (accountCandidates.length === 0 && remoteHostCandidates.length === 0) {
            return { kind: 'choose_account', accounts: [] };
        }
        const accounts: AttachableRemoteWorkspaceAccountGroup[] = accountEntries.map(({ candidate: { account }, requestKey }) => {
            const rev = groupRetryRevisions[account.bindingId] ?? 0;
            const settled = groupSettlements[account.bindingId];
            if (
                !settled
                || settled.binding !== binding
                || settled.requestKey !== requestKey
                || settled.retryRevision !== rev
            ) {
                return { kind: 'loading', bindingId: account.bindingId, title: account.title, controller: account.controller };
            }
            if (settled.result.kind === 'failed') {
                return {
                    kind: 'failed',
                    bindingId: account.bindingId,
                    title: account.title,
                    controller: account.controller,
                    code: settled.result.code,
                    message: settled.result.message,
                    retry: () => retryGroup(account.bindingId),
                };
            }
            return {
                kind: 'ready',
                bindingId: account.bindingId,
                title: account.title,
                controller: account.controller,
                workspaces: settled.result.workspaces,
            };
        });
        const remoteHosts: AttachableRemoteHostEntry[] = remoteHostCandidates.map(({ account }) => ({
            bindingId: account.bindingId,
            workspaceId: account.workspaceId!,
            title: account.title,
            target: account.target ?? null,
            needsSavedCredential: account.needsSavedCredential === true,
            controller: account.controller,
        }));
        return {
            kind: 'groups',
            controllerName: controllerName ?? '',
            accounts,
            remoteHosts,
            attach: async (choice) => {
                if (!binding.isCurrent() || currentBindingRef.current !== binding) {
                    return { kind: 'failed', code: 'target_unavailable', message: null };
                }
                const retired = new AbortController();
                const retirement = binding.onRetire(() => retired.abort());
                const cancellation = mergeAbortSignals([choice.signal, retired.signal]);
                const signal = cancellation.signal ?? choice.signal;
                try {
                    const activeCandidate = currentCandidatesRef.current.find(({ account }) => account.bindingId === choice.bindingId);
                    if (!activeCandidate) return { kind: 'failed', code: 'target_unavailable', message: null };
                    if (!activeCandidate.account.workspaceId) {
                        const activeRequestKey = attachableRequestFingerprint(activeCandidate.request);
                        const activeRev = groupRetryRevisionsRef.current[choice.bindingId] ?? 0;
                        const settled = currentGroupSettlements.current[choice.bindingId];
                        if (
                            !settled
                            || settled.binding !== binding
                            || settled.requestKey !== activeRequestKey
                            || settled.retryRevision !== activeRev
                            || settled.result.kind !== 'ready'
                        ) {
                            return { kind: 'failed', code: 'target_unavailable', message: null };
                        }
                        const existingMachines = readCurrentManagedMachineInventoryMachines(
                            settled.result.request.scope,
                            settled.result.request.homeId,
                        );
                        return repairable(await attachRemoteWorkspace({
                            ...choice,
                            account: settled.result,
                            ...(existingMachines ? { existingMachines } : {}),
                            signal,
                        }), settled.result.request, choice);
                    }
                    const listed = await readAttachableRemoteWorkspaces({
                        ...activeCandidate.request,
                        signal,
                        onApprovalPending: choice.onApprovalPending,
                    });
                    if (listed.kind === 'failed') return listed;
                    const existingMachines = readCurrentManagedMachineInventoryMachines(
                        listed.request.scope,
                        listed.request.homeId,
                    );
                    return repairable(await attachRemoteWorkspace({
                        ...choice,
                        account: listed,
                        ...(existingMachines ? { existingMachines } : {}),
                        signal,
                    }), listed.request, choice);
                } finally {
                    cancellation.dispose();
                    retirement.dispose();
                }
            },
        };
    }
    if (!candidate && (catalog.loading || loadingHosts)) return { kind: 'loading' };
    if (!candidate) return { kind: 'choose_account', accounts: candidates.map(({ account }) => account) };
    if (!selection) return { kind: 'loading' };
    const { result } = selection;
    if (result.kind === 'failed') return { ...result, retry };
    return {
        kind: 'ready',
        accounts: [{ ...candidate.account, workspaces: result.workspaces }],
        attach: async choice => {
            if (choice.bindingId !== candidate.account.bindingId || currentSelection.current !== selection || !binding.isCurrent()) {
                return { kind: 'failed', code: 'target_unavailable', message: null };
            }
            const retired = new AbortController();
            const retirement = binding.onRetire(() => retired.abort());
            const cancellation = mergeAbortSignals([choice.signal, retired.signal]);
            try {
                const existingMachines = readCurrentManagedMachineInventoryMachines(result.request.scope, result.request.homeId);
                return repairable(await attachRemoteWorkspace({
                    ...choice,
                    account: result,
                    ...(existingMachines ? { existingMachines } : {}),
                    signal: cancellation.signal ?? choice.signal,
                }), result.request, choice);
            } finally {
                cancellation.dispose();
                retirement.dispose();
            }
        },
    };
}
