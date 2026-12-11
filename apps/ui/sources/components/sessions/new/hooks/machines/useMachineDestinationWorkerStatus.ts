import * as React from 'react';
import type { ProjectWorkerStatusInputV1, ProjectWorkerStatusResultV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';
import type { MachineDestinationPurposeV1 } from '@happier-dev/protocol/machines/pools';

import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { executeProjectWorkerActionV1 } from '@/sync/ops/actions/projectWorkerActions';
import { resolveMachinePickerPresence } from '@/components/sessions/new/components/resolveMachinePickerPresence';
import type { MachineDestinationPlacementFacts } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachineWakeStateV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { useProjectWorkerCopyStatusRevisions } from '@/sync/domains/workspaces/projectAccountRows';

export type MachineDestinationWorkerPlacement = Readonly<Pick<ProjectWorkerStatusInputV1, 'workspace' | 'memoryDemand'>>;
type WorkerStatusMachine = MachineDisplayRenderable & Partial<Pick<Machine, 'daemonStateVersion' | 'operationProtocolCapabilitiesRevision'>>;
type WorkerStatusProjection = Readonly<{
    demandKey: string;
    worker?: ProjectWorkerStatusResultV1;
    failed?: boolean;
}>;

/** List and dropdown share demand-local status, not a global load cache or an eligibility fallback. */
export function useMachineDestinationWorkerStatus(params: Readonly<{
    purpose: MachineDestinationPurposeV1;
    workerPlacement?: MachineDestinationWorkerPlacement;
    /** Only the current, successfully read Home inventory may authorize a wake offer. */
    managedMachines?: readonly ManagedMachineV1[];
    groups: readonly Readonly<{
        serverId: string;
        machines: readonly WorkerStatusMachine[];
        loading: boolean;
        signedOut: boolean;
        error?: boolean;
    }>[];
}>) {
    const purpose = params.purpose === 'finite' || params.purpose === 'service-start' ? params.purpose : null;
    const request = purpose ? params.workerPlacement : undefined;
    const { binding } = useServerCredentialAccountScopeBinding(request?.workspace.serverId);
    const bindingRef = React.useRef(binding);
    bindingRef.current = binding;
    const bindingKey = binding ? `${binding.serverId}\u0000${binding.accountId}\u0000${binding.revision}` : '';
    const scope = binding?.isCurrent() ? binding.scope : null;
    const scopeRef = React.useRef(scope);
    scopeRef.current = scope;
    const scopeKey = scope ? `${scope.serverId}\u0000${scope.accountId}` : '';
    const machines = params.groups.flatMap(group => request && group.serverId === request.workspace.serverId
        && !group.loading && !group.signedOut && !group.error ? group.machines : []);
    const machinesById = new Map<string, WorkerStatusMachine>();
    for (const machine of machines) machinesById.set(machine.id, machine);
    const controllerIds = new Set<string>();
    if (purpose === 'finite' && params.managedMachines) {
        for (const managed of params.managedMachines) {
            if (managed.enrolledMachineId && machinesById.has(managed.enrolledMachineId)
                && managed.wakeOnAcceptedMessage && managed.controller) {
                controllerIds.add(managed.controller.machineId);
            }
        }
    }
    const controllers = useMachineListForServer(request?.workspace.serverId ?? '', purpose === 'finite' && controllerIds.size > 0);
    const controllersById = new Map<string, Machine>();
    if (controllers) {
        for (const controller of controllers) {
            if (controllerIds.has(controller.id)) controllersById.set(controller.id, controller);
        }
    }
    const presenceMachines = new Map<string, MachineDisplayRenderable>();
    for (const [id, machine] of machinesById) presenceMachines.set(id, machine);
    for (const [id, controller] of controllersById) presenceMachines.set(id, controller);
    const presenceIds = [...presenceMachines.keys()].sort();
    const presenceIdsKey = presenceIds.join('\u0000');
    const [presenceIdSetRef] = React.useState<{ current: ReadonlySet<string> }>(() => ({ current: new Set() }));
    presenceIdSetRef.current = new Set(presenceIds);
    const subscribePresence = React.useCallback((listener: () => void) => {
        const currentScope = scopeRef.current;
        if (!currentScope || presenceIdsKey.length === 0) return () => {};
        const ids = presenceIdSetRef.current;
        return subscribeMachineRequestReachability(change => {
            if (change && (change.scope.serverId !== currentScope.serverId || change.scope.accountId !== currentScope.accountId
                || change.machineIds && !change.machineIds.some(id => ids.has(id)))) return;
            listener();
        });
    }, [scopeKey, presenceIdsKey]);
    let renderedSelectableById: Map<string, boolean> | null = null;
    const readPresence = () => {
        const nextSelectable = renderedSelectableById === null ? new Map<string, boolean>() : null;
        let signature = '';
        for (const [id, machine] of presenceMachines) {
            const selectable = resolveMachinePickerPresence(machine, undefined, scope).selectable;
            nextSelectable?.set(id, selectable);
            signature += `${id}:${selectable ? '1' : '0'}|`;
        }
        if (nextSelectable !== null) renderedSelectableById = nextSelectable;
        return signature;
    };
    // Request observations are qualified by this demand. A global revision is
    // not a change to any candidate's admission facts.
    React.useSyncExternalStore(subscribePresence, readPresence, readPresence);
    const isSelectableInRender = (id: string, machine: MachineDisplayRenderable): boolean => {
        const cached = renderedSelectableById?.get(id);
        if (cached !== undefined) return cached;
        return resolveMachinePickerPresence(machine, undefined, scope).selectable;
    };
    const wakes = new Map<string, 'asleep' | 'starting'>();
    if (purpose === 'finite' && binding?.isCurrent() && params.managedMachines) {
        for (const managed of params.managedMachines) {
            const controllerPair = managed.controller;
            if (!controllerPair || !managed.enrolledMachineId || !managed.wakeOnAcceptedMessage) continue;
            const guest = machinesById.get(managed.enrolledMachineId);
            if (!guest || isSelectableInRender(managed.enrolledMachineId, guest)) continue;
            const candidateController = controllersById.get(controllerPair.machineId);
            const controller = candidateController
                && candidateController.installationId === controllerPair.installationId
                && !candidateController.revokedAt && !candidateController.replacedByMachineId
                && isSelectableInRender(candidateController.id, candidateController)
                && (candidateController.isShared !== true
                    || candidateController.access?.role === 'manage' && candidateController.access.accessState === 'ready')
                ? candidateController
                : undefined;
            const state = controller && resolveManagedMachineWakeStateV1(managed, managed.enrolledMachineId);
            if (state) wakes.set(managed.enrolledMachineId, state);
        }
    }
    // A Machine the person doesn't own is never status-read in the background: its status route is
    // custodian-only, and the Move or Run's own admission and review decide at the point of effect.
    const candidates = new Map<string, WorkerStatusMachine>();
    for (const [id, machine] of machinesById) {
        if (machine.isShared !== true && isSelectableInRender(id, machine)) {
            candidates.set(id, machine);
        }
    }
    const candidateIds = [...candidates.keys()].sort();
    const candidateIdsKey = candidateIds.length === 0 ? '[]' : JSON.stringify(candidateIds);
    const candidateIdsRef = React.useRef<readonly string[]>(candidateIds);
    candidateIdsRef.current = candidateIds;
    const hasRequest = Boolean(request);
    const subscribeOperations = React.useCallback((listener: () => void) => {
        const currentScope = scopeRef.current;
        return currentScope && hasRequest
            ? actionOperationStore.subscribeWorkerStatus(currentScope, candidateIdsRef.current, listener) : () => {};
    }, [scopeKey, hasRequest, candidateIdsKey]);
    const readOperationRevision = () => scope
        ? candidateIds.reduce((sum, id) => sum + actionOperationStore.readWorkerStatusRevision(scope, id), 0) : 0;
    React.useSyncExternalStore(subscribeOperations, readOperationRevision, readOperationRevision);
    const copyRevisions = useProjectWorkerCopyStatusRevisions(scope, request?.workspace.refId ?? null, candidateIdsKey);
    const demandPrefix = JSON.stringify([purpose, request ?? null,
        binding ? [binding.serverId, binding.accountId, binding.revision] : null]);
    const demandKeys = new Map<string, string>();
    const demandKeyParts: string[] = [];
    for (const id of candidateIds) {
        const machine = candidates.get(id)!;
        // These are admitted producer revisions/access hints, not load or
        // eligibility. Heartbeat activeAt never causes another status demand.
        const key = `${demandPrefix}|${JSON.stringify([
            machine.metadataVersion, machine.daemonStateVersion ?? null,
            machine.operationProtocolCapabilitiesRevision ?? null, machine.isShared ?? false,
            machine.access ?? null, machine.availability ?? null,
            scope ? actionOperationStore.readWorkerStatusRevision(scope, id) : 0, copyRevisions.get(id) ?? 0,
        ])}`;
        demandKeys.set(id, key);
        demandKeyParts.push(`${id}=${key}`);
    }
    const demandKey = demandKeyParts.join('\u0000');
    const [projection, setProjection] = React.useState<ReadonlyMap<string, WorkerStatusProjection>>(() => new Map());
    const requests = React.useRef(new Map<string, { demandKey: string; cancel: () => void }>());

    React.useEffect(() => {
        const currentBinding = bindingRef.current;
        const cancel = () => {
            for (const activeRequest of requests.current.values()) activeRequest.cancel();
            requests.current.clear();
        };
        const retirement = currentBinding?.onRetire(() => { cancel(); setProjection(new Map()); });
        return () => { cancel(); retirement?.dispose(); };
    }, [bindingKey]);

    React.useEffect(() => {
        const currentBinding = bindingRef.current;
        for (const [machineId, activeRequest] of requests.current) {
            if (activeRequest.demandKey === demandKeys.get(machineId)) continue;
            activeRequest.cancel();
            requests.current.delete(machineId);
        }
        setProjection(previous => {
            const retained = new Map([...previous].filter(([id, status]) => status.demandKey === demandKeys.get(id)));
            return retained.size === previous.size ? previous : retained;
        });
        if (!purpose || !request || !currentBinding || !currentBinding.isCurrent()) return;
        for (const [machineId, machineDemandKey] of demandKeys) {
            if (requests.current.get(machineId)?.demandKey === machineDemandKey) continue;
            let current = true;
            const controller = new AbortController();
            requests.current.set(machineId, {
                demandKey: machineDemandKey,
                cancel: () => {
                    current = false;
                    controller.abort();
                },
            });
            void executeProjectWorkerActionV1('projects.worker.status', {
                ...request, destination: { kind: 'machine', machineId }, purpose,
            }, { expectedAccountId: currentBinding.accountId, signal: controller.signal }).then(worker => {
                if (!current || !currentBinding.isCurrent()) return;
                setProjection(previous => {
                    const statuses = new Map(previous);
                    statuses.set(machineId, { demandKey: machineDemandKey, worker });
                    return statuses;
                });
            }).catch(() => {
                // Failed reads establish neither eligibility nor zero load. The
                // canonical model retains its status-unavailable refusal and
                // stops saying it is still checking.
                if (!current || !currentBinding.isCurrent()) return;
                setProjection(previous => {
                    const statuses = new Map(previous);
                    statuses.set(machineId, { demandKey: machineDemandKey, failed: true });
                    return statuses;
                });
            });
        }
        // Domain values and the exact credential revision, not wrapper identities, own a demand.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [demandKey, bindingKey]);

    const wakeKey = JSON.stringify([...wakes]);
    return React.useCallback((machine: MachineDisplayRenderable, serverId: string): MachineDestinationPlacementFacts => {
        const currentBinding = bindingRef.current;
        const status = projection.get(machine.id);
        const current = currentBinding?.isCurrent() && request?.workspace.serverId === serverId
            && status?.demandKey === demandKeys.get(machine.id) ? status : null;
        const managedWake = currentBinding?.isCurrent() && request?.workspace.serverId === serverId && !resolveMachinePickerPresence(machine, undefined, scope).selectable
            ? wakes.get(machine.id) : undefined;
        const worker = current?.worker;
        const failed = current?.failed === true;
        return { ownership: machine.isShared === true ? 'shared' : 'owned', ...(managedWake ? { managedWake } : {}),
            ...(worker ? { worker } : failed ? { workerStatusFailed: true } : {}) };
        // Exact semantic power/controller changes, not inventory array identities, refresh the callback.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bindingKey, demandKey, projection, request?.workspace.serverId, scopeKey, wakeKey]);
}
