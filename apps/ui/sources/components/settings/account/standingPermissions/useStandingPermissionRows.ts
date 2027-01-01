import * as React from 'react';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { formatAutomationScheduleLabel } from '@/components/automations/list/automationListFormatting';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { useWorkflowInlineLabelsById } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineDisplayNamesById } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';
import { joinList } from '@/utils/text/joinList';

import { readPermissionTrigger, type StandingPermission } from './pausedPermissions';
import type { SavedSignIns } from './savedSignInNames';

export type StandingPermissionRow = Readonly<{ key: string; permission: StandingPermission; title: string; subtitle: string }>;

/** An Action's own name; null when it only has the word for any Action. */
function readActionName(actionIds: readonly string[]): string | null {
    const anyAction = t('workflows.page.blocks.menuAction');
    const names = actionIds.map(id => resolveActionTitle(id, findActionSpec(id) ?? null)).filter(name => name !== anyAction);
    return names.length ? joinList([...new Set(names)]) : null;
}

/**
 * Each standing permission in plain words: what it is for, when it starts, and the sign-ins it uses. What it may do comes
 * from the permission itself; the names beside it are this Home's.
 */
export function useStandingPermissionRows(permissions: readonly StandingPermission[], { lifetime, signIns }: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    signIns: SavedSignIns;
}>): readonly StandingPermissionRow[] {
    const serverId = lifetime?.scope.serverId;
    const automationIds = React.useMemo(() => permissions.flatMap(permission => readPermissionTrigger(permission)?.automationId ?? []), [permissions]);
    const machineIds = React.useMemo(() => permissions.flatMap(({ permission: { subject } }) =>
        subject.kind === 'machine' ? [subject.binding.machineId] : subject.kind === 'repair' ? [subject.machineId] : []), [permissions]);
    const people = React.useMemo(() => permissions.flatMap(({ permission: { subject } }): PrincipalRefV1[] =>
        subject.kind === 'person' ? [{ kind: 'account', accountId: subject.accountId }] : []), [permissions]);
    const workflowNames = useWorkflowInlineLabelsById(automationIds, { demanded: automationIds.length > 0, accountLifetime: lifetime });
    const machineNames = useMachineDisplayNamesById(machineIds, { serverId });
    const { names: peopleNames } = useSharePrincipalNames(people.length ? people : null, serverId ?? null);
    return React.useMemo(() => permissions.map(item => {
        const { permission } = item;
        const { subject } = permission;
        const used = permission.entries.filter(entry => subject.kind !== 'event' || entry.entryDigest !== subject.verifierEntryDigest);
        const names = used.flatMap(entry => signIns.get(entry.entryDigest)?.name ?? []);
        const usedNames = used.length === 0 ? null
            : names.length === used.length ? joinList([...new Set(names)]) : t('standingPermissions.savedSignIn');
        const uses = usedNames && t('standingPermissions.uses', { signIns: usedNames });
        const trigger = readPermissionTrigger(item);
        const workflowName = trigger && workflowNames.get(trigger.automationId);
        const does = 'actions' in permission ? readActionName(permission.actions.map(action => action.actionId)) : null;
        const words = (): Readonly<{ title: string; subtitle: string }> => {
            switch (subject.kind) {
                case 'schedule': return {
                    title: workflowName || does || t('standingPermissions.anyWorkflow'),
                    subtitle: joinHappierFacts(formatAutomationScheduleLabel({ schedule: subject.schedule }),
                        'computer' in permission && permission.computer ? t('standingPermissions.startsComputer') : null, uses),
                };
                case 'event': return {
                    title: workflowName || does || t('standingPermissions.anyEvent'),
                    subtitle: joinHappierFacts(t('standingPermissions.whenEventArrives'), uses),
                };
                case 'machine': return {
                    title: machineNames[subject.binding.machineId] ?? t('standingPermissions.anyComputer'),
                    subtitle: t('standingPermissions.renews', { signIns: usedNames ?? t('standingPermissions.savedSignIn') }),
                };
                case 'repair': return {
                    title: machineNames[subject.machineId] ?? t('standingPermissions.anyComputer'),
                    subtitle: joinHappierFacts(t('machineMaintenance.grantServiceRestart'), t('machineMaintenance.windowTitle')),
                };
                case 'apiKey': {
                    const name = used.map(entry => signIns.get(entry.entryDigest)?.apiKeyNames.get(subject.tokenId)).find(Boolean);
                    return { title: name ? t('standingPermissions.apiKey', { name }) : t('standingPermissions.anyApiKey'),
                        subtitle: joinHappierFacts(t('standingPermissions.anyTime'), uses) };
                }
                case 'person': return {
                    title: peopleNames?.get(sharePrincipalKey({ kind: 'account', accountId: subject.accountId })) ?? t('standingPermissions.anyPerson'),
                    subtitle: joinHappierFacts(t('standingPermissions.anyTime'),
                        'computerStart' in permission && permission.computerStart ? t('standingPermissions.startsComputer') : null, uses),
                };
            }
        };
        return { key: item.permissionDigest, permission: item, ...words() };
    }), [machineNames, peopleNames, permissions, signIns, workflowNames]);
}
