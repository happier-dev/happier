import * as React from 'react';
import {
    buildInboxMachineSignInItems, type InboxMachineSignInItem, type InboxMachineSignInTarget,
} from '@/components/inbox/inboxItems';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { readManagedInstallationPromptSnapshot } from '@/sync/domains/actionOperations/managedMachineOperation';
import {
    readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_MANAGED_INSTALLATION_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { approveManagedMachineEnrollment } from '@happier-dev/protocol/machines/managed/installationResponse';
import {
    MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1, MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1,
    ManagedGetActionOutputV1Schema, ManagedMachineSignInOccurrencesV1Schema, unwrapManagedMachineReadV1,
    type ManagedMachineSignInOccurrenceV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';

const emptyItems: readonly InboxMachineSignInItem[] = Object.freeze([]);
const [managedInstallationRespond] = MACHINE_MANAGED_INSTALLATION_ACTION_IDS;

type ReadOccurrences = (scope: ServerAccountScope, signal: AbortSignal) => Promise<
    { ok: true; value: { occurrences: readonly ManagedMachineSignInOccurrenceV1[] } }
    | { ok: false; failure: { httpStatus?: number } }
>;

const readOccurrences: ReadOccurrences = (scope, signal) => requestHomeDomain({
    scope, path: MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, method: 'GET', input: undefined,
    schema: ManagedMachineSignInOccurrencesV1Schema, effect: 'read', signal,
});

type PublishItems = (items: readonly InboxMachineSignInItem[]) => void;

type OccurrenceSnapshot = Readonly<{
    items: readonly InboxMachineSignInItem[] | null;
    phase: 'reading' | 'current' | 'failed';
    retry?: () => void;
}>;
type PublishOccurrence = (snapshot: OccurrenceSnapshot) => void;

type OccurrenceObservation = {
    snapshot: OccurrenceSnapshot;
    listeners: Set<PublishOccurrence>;
    stop: () => void;
};

const observations = new WeakMap<ServerAccountScopeLifetime, OccurrenceObservation>();

export function observeInboxMachineSignInItems(params: Readonly<{
    binding: ServerAccountScopeLifetime;
    publish: PublishItems;
    read?: ReadOccurrences;
}>): () => void {
    let previous: OccurrenceSnapshot['items'] = null;
    return observeInboxMachineSignInOccurrences({ ...params, publish: ({ items }) => {
        if (items === null || items === previous) return;
        previous = items;
        params.publish(items);
    } });
}

function observeInboxMachineSignInOccurrences(params: Readonly<{
    binding: ServerAccountScopeLifetime;
    publish: PublishOccurrence;
    read?: ReadOccurrences;
}>): () => void {
    const owner = readServerAccountScopeOwnerLifetime(params.binding);
    if (!params.binding.isCurrent() || !owner.isCurrent()) return () => {};
    const listener: PublishOccurrence = snapshot => {
        if (params.binding.isCurrent() || snapshot.items === emptyItems) params.publish(snapshot);
    };
    let observation = observations.get(owner);
    if (observation) {
        observation.listeners.add(listener);
        listener(observation.snapshot);
    } else {
        observation = { snapshot: { items: null, phase: 'reading' }, listeners: new Set([listener]), stop: () => {} };
        observations.set(owner, observation);
        observation.stop = startOccurrenceObservation(owner, observation, params.read ?? readOccurrences);
    }
    const observed = observation;
    const stop = () => {
        observed.listeners.delete(listener);
        if (observed.listeners.size === 0) observed.stop();
    };
    if (params.binding === owner) return stop;
    const retirement = params.binding.onRetire(stop);
    return () => {
        retirement.dispose();
        stop();
    };
}

function startOccurrenceObservation(
    owner: ServerAccountScopeLifetime,
    observation: OccurrenceObservation,
    read: ReadOccurrences,
): () => void {
    const { scope } = owner;
    const controller = new AbortController();
    let reading = false;
    let invalidated = false;
    const publish = (items: OccurrenceSnapshot['items'], phase: OccurrenceSnapshot['phase']) => {
        if (observation.snapshot.items === items && observation.snapshot.phase === phase) return;
        const next = { items, phase, retry: phase === 'failed' ? invalidate : undefined };
        observation.snapshot = next;
        for (const listener of observation.listeners) listener(next);
    };
    const invalidate = () => {
        invalidated = true;
        if (reading || controller.signal.aborted) return;
        reading = true;
        if (observation.snapshot.phase !== 'current') publish(observation.snapshot.items, 'reading');
        fireAndForget((async () => {
            try {
                while (invalidated && !controller.signal.aborted) {
                    invalidated = false;
                    const response = await read(scope, controller.signal);
                    if (controller.signal.aborted || !owner.isCurrent()) return;
                    if (invalidated) continue;
                    if (response.ok) {
                        publish(buildInboxMachineSignInItems(scope, response.value.occurrences, observation.snapshot.items ?? emptyItems), 'current');
                    } else if (response.failure.httpStatus === 404) {
                        publish(emptyItems, 'current');
                    } else {
                        publish(observation.snapshot.items, 'failed');
                    }
                }
            } catch (error) {
                if (!controller.signal.aborted) {
                    publish(observation.snapshot.items, 'failed');
                    throw error;
                }
            } finally {
                reading = false;
            }
        })(), { tag: 'Inbox.machineSignIn.refresh' });
    };
    const unsubscribe = subscribeHomeAccountChange(event => {
        if (event.source === 'snapshot' || event.source === 'connected'
            || (event.entityIds && event.changeKinds?.includes('account') && event.entityIds.some(
                id => id.startsWith(MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1)))
            || (event.changeKinds === undefined && event.entityIds === undefined)) invalidate();
    }, {
        serverIds: [scope.serverId], includeCatchUpPending: 'recovery',
        reconnect: { readNotCurrent: () => observation.snapshot.phase !== 'current' },
    });
    const stop = () => {
        controller.abort();
        unsubscribe();
        if (observations.get(owner) === observation) observations.delete(owner);
    };
    const retirement = owner.onRetire(() => {
        stop();
        if (observation.snapshot.items !== null) publish(emptyItems, 'current');
        observation.listeners.clear();
    });
    invalidate();
    return () => {
        retirement.dispose();
        stop();
    };
}

/** Reads each occurrence from its bound Home and follows the existing Account wake. */
export function useInboxMachineSignInItems(binding: ServerAccountScopeLifetime | null): readonly InboxMachineSignInItem[] {
    const [snapshot, setSnapshot] = React.useState<Readonly<{ binding: ServerAccountScopeLifetime;
        items: readonly InboxMachineSignInItem[] }> | null>(null);
    React.useEffect(() => binding ? observeInboxMachineSignInItems({
        binding,
        publish: items => setSnapshot({ binding, items }),
    }) : undefined, [binding]);
    return snapshot && snapshot.binding === binding && binding.isCurrent() ? snapshot.items : emptyItems;
}

export function useInboxMachineSignInRead(binding: ServerAccountScopeLifetime | null): Readonly<{
    items: readonly InboxMachineSignInItem[];
    phase: OccurrenceSnapshot['phase'];
    retry?: () => void;
}> {
    const [snapshot, setSnapshot] = React.useState<Readonly<{ binding: ServerAccountScopeLifetime; value: OccurrenceSnapshot }> | null>(null);
    React.useEffect(() => binding ? observeInboxMachineSignInOccurrences({
        binding,
        publish: value => setSnapshot({ binding, value }),
    }) : undefined, [binding]);
    if (!binding?.isCurrent()) return { items: emptyItems, phase: 'current' };
    const value = snapshot?.binding === binding ? snapshot.value : null;
    return { items: value?.items ?? emptyItems, phase: value?.phase ?? 'reading', retry: value?.retry };
}

export async function openInboxMachineSignInTarget(params: Readonly<{
    target: InboxMachineSignInTarget;
    binding: ServerAccountScopeLifetime;
    executeAction?: FrontDoorActionExecute;
}>): Promise<ActionExecuteResult> {
    const { target, binding } = params;
    const { serverId, requesterAccountId, homeId, managedId, operationId, taskId } = target;
    const fail = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode });
    if (binding.scope.serverId !== serverId || binding.scope.accountId !== requesterAccountId || !binding.isCurrent()) {
        return fail('action_account_scope_changed');
    }
    const execute = params.executeAction ?? createFrontDoorActionExecute();
    const context = { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: requesterAccountId } as const;
    const managed = { homeId, managedId };
    const read = await execute(MANAGED_GET_ACTION_ID_V1, managed, context);
    if (!read.ok) return read;
    const parsedMachine = ManagedGetActionOutputV1Schema.safeParse(read.result);
    if (!parsedMachine.success) return fail('managed_response_invalid');
    const machine = unwrapManagedMachineReadV1(parsedMachine.data);
    if (machine.id !== managedId || machine.homeId !== homeId || !machine.controller) return fail('no_prompt');
    const response = await execute(ACTION_OPERATION_GET_ACTION_ID_V1, {
        serverId, machineId: machine.controller.machineId, managed, operationId,
    }, context);
    if (!response.ok) return response;
    const parsed = ActionOperationGetV1ResponseSchema.safeParse(response.result);
    if (!parsed.success) return fail('managed_response_invalid');
    if (parsed.data.kind !== 'found') return fail('no_prompt');
    const snapshot = parsed.data.operation;
    // Preset rows can be opaque. The existing answering client opens the
    // private resource and enforces the current installation binding.
    if (snapshot.operationId !== operationId || snapshot.scope.accountId !== requesterAccountId
        || snapshot.scope.machineId !== machine.controller.machineId
        || snapshot.domainRef?.kind !== 'managedMachine' || snapshot.domainRef.id !== managedId) return fail('no_prompt');
    const question = readManagedInstallationPromptSnapshot(snapshot);
    if (question?.kind !== 'auth.approveRemoteProvisioning' || question.taskId !== taskId) return fail('no_prompt');
    if (!binding.isCurrent()) return fail('action_account_scope_changed');
    const { taskId: _, ...prompt } = question;
    return approveManagedMachineEnrollment({
        prompt, correlation: { ...managed, serverId, operationId, taskId },
        respond: answer => execute(managedInstallationRespond, answer, context),
    });
}
