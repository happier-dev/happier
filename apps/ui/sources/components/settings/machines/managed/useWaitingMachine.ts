import * as React from 'react';
import type { PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useOpenManagedMachineStartApprovalId } from '@/hooks/inbox/useOpenManagedMachineStartApprovalId';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { canPresentManagedMachineControl, describeManagedCreation } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';
import { useManagedMachineStart } from './useManagedMachineStart';

const NO_HOMES: readonly string[] = [];

/**
 * The machine something on a page waits for while it can't be reached: its name, why it is still off when that is
 * known, and the one step that helps (its Start, the start already waiting for approval, or its page). Null once it
 * answers, and while its presence is unknown: nothing is said to wait on a guess.
 */
export function useWaitingMachine(serverId: string | null, machineId: string | null): PluginUiWaitingMachine | null {
    const router = useRouter();
    const presence = useMachinePresenceSummary(serverId, serverId ? machineId : null);
    const off = serverId !== null && machineId !== null && presence.reachability === 'unreachable';
    const inventory = useManagedMachineInventory(React.useMemo(() => off ? [serverId] : NO_HOMES, [off, serverId]),
        undefined, undefined, false, off ? machineId : undefined);
    const profileId = serverId ? resolveServerProfileScopeIdForIdentifier(serverId) || serverId : '';
    const binding = inventory.bindings.get(profileId);
    const managed = off && inventory.entries[profileId]?.status === 'ready'
        ? inventory.machinesByServerId[serverId]?.find(machine => machine.enrolledMachineId === machineId) ?? null : null;
    const controller = useServerScopedMachine(serverId, managed?.controller?.machineId ?? '');
    const target = managed && binding?.isCurrent() && managed.archivedAt === undefined
        && canPresentManagedMachineControl(binding.accountId, managed, controller) ? managed : null;
    const start = useManagedMachineStart({ serverId: serverId ?? '', target, binding,
        scopeKey: JSON.stringify([profileId, binding?.accountId, managed?.id, managed?.controller]) });
    const approvalId = useOpenManagedMachineStartApprovalId(managed ? { homeId: managed.homeId, managedId: managed.id } : null);

    if (!off) return null;
    const name = presence.sentenceName ?? presence.name ?? t('common.machine');
    if (start?.pending) return { title: t('managedMachines.creation.starting', { name }), tone: 'neutral' };
    const open = (href: string) => () => { runGuardedNavigation(() => router.push(href as never)); };
    const failure = start?.failure ?? null;
    const state = managed ? describeManagedCreation(managed, { startWaiting: approvalId !== null }) : null;
    const reason = failure
        ? resolveActionExecutionFailureMessage({ ...failure, ok: false, errorCode: failure.code }, t('common.requestFailed'))
        : state && (state.tone === 'warning' || state.tone === 'danger' || approvalId !== null) ? state.line : undefined;
    const review = start?.reviewApproval ?? (approvalId ? open(buildApprovalHref(approvalId, serverId)) : null);
    return {
        title: t('managedMachines.controller.waiting', { controller: name }),
        ...(reason === undefined ? {} : { reason }),
        tone: failure || state?.tone === 'warning' || state?.tone === 'danger' ? 'warning' : 'neutral',
        action: review ? { label: t('approvals.details'), onPress: review }
            : start ? { label: t(failure ? 'common.retry' : 'managedMachines.actions.start'), onPress: start.start }
                : { label: t('runs.openMachine'), onPress: open(machinePageHref({ door: 'settings', target: { machineId, serverId } })) },
    };
}
