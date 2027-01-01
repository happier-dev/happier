import * as React from 'react';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import type { ManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { buildManagedSessionDefaultsContext, LEVELED_SETTING_IDS_V1, projectStoredAccountLeveledSettingsV1, resolveManagedSessionDefaultsTeamId } from '@happier-dev/protocol/teams/managedDefaults';
import { useProjectSessionDefaults } from '@/hooks/projects/useProjectSessionDefaults';

import { useTeamBinding } from './useTeamBinding';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useHomeSessionDefaultsSnapshot } from '@/hooks/home/useHomeSessionDefaultsSnapshot';
import { readRetainedAccountSettingsRaw, subscribeRawAccountSettingsKeys } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import {
    readManagedSessionDefaults,
    type ManagedSessionDefaultsReadInput,
} from '@/sync/ops/teams/managedSessionDefaults';

/** Existing scoped projection demand owns first load, Account qualification and pushed updates. */
export function useManagedSessionDefaults(input: Omit<ManagedSessionDefaultsReadInput, 'memberAccountId'> & Readonly<{
    enabled?: boolean;
    access?: SessionInitialAccessDraftV1 | null;
    sharedTeamIds?: readonly string[];
    memberDefaults?: ManagedSessionDefaultsV1 | null;
    projectContext?: ProjectSessionDefaultsContextSelectionV1 | null;
}>) {
    const enabled = input.enabled !== false;
    const { serverId, agentTargetKey, explicitChoices } = input;
    const hasProject = Boolean(input.projectContext?.projectRef || input.projectContext?.sourceRef);
    const sharedTeamIds = React.useMemo(() => [...input.sharedTeamIds ?? new Set(input.access?.grants.flatMap(({ subject }) =>
        subject.kind === 'account' ? [] : [subject.teamId]))], [input.access, input.sharedTeamIds]);
    const projectRead = useProjectSessionDefaults({ ...input.projectContext,
        primaryTeamId: input.teamId, sharedTeamIds, demanded: enabled && hasProject });
    // Sharing does not change the Session's primary Team or its creation policy.
    // A sole shared Team nevertheless supplies member defaults. Several shared
    // Teams need an explicit context; their order is not a precedence rule.
    const teamId = React.useMemo(() => resolveManagedSessionDefaultsTeamId({
        primaryTeamId: input.teamId, sharedTeamIds,
    }), [input.teamId, sharedTeamIds]);
    const binding = useTeamBinding(enabled ? serverId : '', hasProject ? '' : teamId ?? '');
    const personalResolution = useServerCredentialAccountScopeResolution(enabled ? serverId : null);
    const personalScope = personalResolution.kind === 'bound' ? personalResolution.scope : null;
    const homeSnapshot = useHomeSessionDefaultsSnapshot(hasProject || teamId !== null ? null : personalScope);
    const subscribeRaw = React.useCallback((listener: () => void) => personalScope
        ? subscribeRawAccountSettingsKeys(personalScope, LEVELED_SETTING_IDS_V1, listener)
        : () => {}, [personalScope]);
    const readRaw = React.useCallback(() => personalScope ? readRetainedAccountSettingsRaw(personalScope) : undefined, [personalScope]);
    const raw = React.useSyncExternalStore(subscribeRaw, readRaw, readRaw);
    const capturedMember = input.memberDefaults ?? projectRead.data?.context.memberDefaults;
    const memberDefaults = React.useMemo(() => {
        if (raw === undefined) return capturedMember;
        const settings = projectStoredAccountLeveledSettingsV1(raw);
        return settings || capturedMember ? { ...capturedMember, settings } : undefined;
    }, [capturedMember, raw]);
    const read = React.useMemo(() => !enabled || (hasProject && !projectRead.data)
        ? { status: 'unavailable' as const, reason: 'unobserved' as const,
            context: buildManagedSessionDefaultsContext({ memberDefaults }) }
        : readManagedSessionDefaults({
        serverId: personalScope?.serverId ?? serverId,
        teamId,
        agentTargetKey,
        explicitChoices,
        memberDefaults,
        creationMachineApprovalProfileId: input.creationMachineApprovalProfileId,
        ...(hasProject && projectRead.data ? { context: projectRead.data.context,
            repairRequired: projectRead.data.repairRequired } : {}),
        memberAccountId: personalScope?.accountId ?? (binding.kind === 'bound' ? binding.scope.accountId : null),
    }), [enabled, serverId, teamId, agentTargetKey, explicitChoices, memberDefaults, binding, personalScope, homeSnapshot,
        hasProject, projectRead.data, input.creationMachineApprovalProfileId]);
    return { read, binding: teamId === null ? personalResolution : binding, projectRead };
}
