import type { PluginEventAutomationDeclarationV1 } from '@happier-dev/protocol/automations/event';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { writeInputPath } from '@happier-dev/protocol/inputs';
import { PluginUiOpenAutomationEventRequestV1Schema } from '@happier-dev/protocol/plugins/ui';

import type { PluginEventAutomationSetupSeed } from './pluginEventAutomationSetup';

type AssignmentDeclaration = NonNullable<PluginEventAutomationDeclarationV1['source']['assignment']>;
type AssignmentEligibleEvent = Readonly<{ event: Readonly<{ automation: Readonly<{
    source: Pick<PluginEventAutomationDeclarationV1['source'], 'assignment'>;
}> }> }>;
type ViewerProfile = Pick<QualifiedConnectedAccountProfileV4, 'ref' | 'displayName' | 'providerIdentity'>;

export function projectAssignmentEvents<T extends AssignmentEligibleEvent>(events: readonly T[]): readonly T[] {
    return events.filter(({ event }) => event.automation.source.assignment !== undefined);
}

export function prepareAssignmentAutomationSeed(
    assignment: AssignmentDeclaration,
    seed: PluginEventAutomationSetupSeed,
    profile: ViewerProfile | null,
) {
    const { connectedAccount, initialFilter, setupInput } = seed;
    if (!connectedAccount || !profile?.providerIdentity?.accountId || !sameQualifiedConnectedAccountRef(connectedAccount, profile.ref)) {
        return { kind: 'viewerUnavailable' } as const;
    }
    const id = profile.providerIdentity.accountId;
    const name = profile.displayName ?? id;
    const assignee = assignment.assignee;
    const value = assignee.viewer === 'providerAccountId' ? id
        : assignee.viewer === 'lowercaseDisplayName' ? profile.displayName?.toLowerCase()
            : profile.displayName;
    if (!value) return { kind: 'viewerUnavailable' } as const;

    const boundAccountInput = writeInputPath(setupInput, assignment.connectedAccountInputPath, connectedAccount);
    const boundSetupInput = assignee.kind === 'setupInput'
        ? writeInputPath(boundAccountInput, assignee.path, value)
        : boundAccountInput;
    const filter = assignee.kind === 'filter' ? { v: 1 as const, all: [
        ...(initialFilter?.all.filter(clause => clause.field !== assignee.field || clause.op !== 'eq') ?? []),
        { field: assignee.field, op: 'eq' as const, value },
    ] } : initialFilter;
    const { sourceLabel, heading, requesterConnectedAccountService, allowedObservationTransports, ...request } = seed;
    const parsed = PluginUiOpenAutomationEventRequestV1Schema.safeParse({
        ...request, setupInput: boundSetupInput, ...(filter ? { initialFilter: filter } : {}),
    });
    if (!parsed.success) return { kind: 'invalidSetup' } as const;
    return {
        kind: 'ready',
        viewer: { id, name },
        seed: {
            ...parsed.data,
            ...(sourceLabel === undefined ? {} : { sourceLabel }),
            ...(heading === undefined ? {} : { heading }),
            ...(requesterConnectedAccountService === undefined ? {} : { requesterConnectedAccountService }),
            ...(allowedObservationTransports === undefined ? {} : { allowedObservationTransports }),
        } satisfies PluginEventAutomationSetupSeed,
    } as const;
}
