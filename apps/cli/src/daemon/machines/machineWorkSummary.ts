import { MachineWorkSummaryV1Schema, type MachineWorkSummaryV1 } from '@happier-dev/protocol/machines/machineWorkSummaryV1';
import type { AccessibleMachineAccessV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import type { LiveWorkCategoryV1, LiveWorkInventoryV1 } from '../lifecycle/managedActivity';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';

const countColumn = {
    session: 'sessions', finite: 'tasks', terminal: 'terminals',
    execution_run: 'tasks', workflow_run: 'tasks',
    service: null, transfer: null, handoff: null, sync: null, setup: null, input: null, automation_assignment: null,
    // These are work facts for the same hosted Session, already counted above.
    agents: null, attention: null,
} as const satisfies Record<LiveWorkCategoryV1, 'sessions' | 'tasks' | 'terminals' | null>;

type WorkSummaryInventory = Readonly<{
    inventory: LiveWorkInventoryV1;
    target: Omit<RequesterWorkAttributionV1, 'accountId'>;
    custodianAccountId: string;
}>;
type RequesterIdentities = ReadonlyMap<string, AccessibleMachineAccessV1['custodian']>;
const unavailable = { kind: 'unavailable' } as const;

/** Count admitted work once and request labels for the Accounts that contribute to it. */
export function prepareMachineWorkSummary(params: WorkSummaryInventory) {
    if (params.inventory.coverage !== 'complete') return null;

    const requesters = new Map<string, {
        sessions: Set<unknown>; tasks: Set<unknown>; terminals: Set<unknown>; taskTerminals: Set<unknown>;
    }>();
    for (const item of params.inventory.items) {
        const column = countColumn[item.category];
        // The Session producer includes only actual hosted processes. Its settled
        // state means runtime-idle for retention, not a closed retained Session.
        if (!column || (item.state === 'settled' && column !== 'sessions')) continue;
        if ('kind' in item.attribution) return null;
        const attribution = item.attribution;
        if (attribution.serverId !== params.target.serverId
            || attribution.machineId !== params.target.machineId
            || attribution.installationId !== params.target.installationId) return null;
        if (attribution.accountId === params.custodianAccountId) continue;
        if (item.state === 'unknown' || item.ownerRef === undefined || item.ownerRef === null) return null;
        let requester = requesters.get(attribution.accountId);
        if (!requester) {
            requester = { sessions: new Set(), tasks: new Set(), terminals: new Set(), taskTerminals: new Set() };
            requesters.set(attribution.accountId, requester);
        }
        // Opaque canonical references have identity, not consumer-defined
        // structural equality. A repeated occurrence is counted once.
        requester[column].add(item.ownerRef);
        if (column === 'tasks' && item.associatedTerminal !== undefined) {
            requester.taskTerminals.add(item.associatedTerminal);
        }
    }

    return { requesterAccountIds: [...requesters.keys()], project(identities: RequesterIdentities): MachineWorkSummaryV1 {
        const rows = [];
        for (const [accountId, requester] of requesters) {
            const identity = identities.get(accountId);
            if (!identity || identity.accountId !== accountId) return unavailable;
            rows.push({ accountId, displayName: identity.displayName, sessions: requester.sessions.size, tasks: requester.tasks.size,
                terminals: [...requester.terminals].filter(terminal => !requester.taskTerminals.has(terminal)).length });
        }
        const result = MachineWorkSummaryV1Schema.safeParse({ kind: 'current', requesters: rows });
        return result.success ? result.data : unavailable;
    } };
}

export function projectMachineWorkSummary(params: WorkSummaryInventory & Readonly<{ requesterIdentities: RequesterIdentities }>): MachineWorkSummaryV1 {
    return prepareMachineWorkSummary(params)?.project(params.requesterIdentities) ?? unavailable;
}
