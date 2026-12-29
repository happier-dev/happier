import type { PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useOpenManagedMachineStartApprovalId } from '@/hooks/inbox/useOpenManagedMachineStartApprovalId';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readManagedMachineIncludedHours } from '@/sync/ops/machines/managedMachineReadBasis';
import { t } from '@/text';

import { describeManagedCreation } from './managedCreationPresentation';
import { describeManagedLifecycleState } from './managedLifecyclePresentation';
import { useControllableManagedMachine } from './useControllableManagedMachine';
import { useManagedMachineStart } from './useManagedMachineStart';
import { useManagedMachineStartOffer } from './useManagedMachineStartOffer';

/**
 * The machine something on a page waits for while it can't be reached: its name, why it is still off when that is
 * known, and the one step that helps (its Start, the start already waiting for approval, or its page). Null once it
 * answers, and while its presence is unknown: nothing is said to wait on a guess. A page that goes on by itself once the
 * machine is up names what its press does (`goesOn`) in place of Start. `opensPage`: the step leaves for another page.
 */
export function useWaitingMachine(serverId: string | null, machineId: string | null,
    goesOn?: Readonly<{ label: string; onStart(): void }>): PluginUiWaitingMachine & Readonly<{ opensPage?: true }> | null {
    const router = useRouter();
    const presence = useMachinePresenceSummary(serverId, serverId ? machineId : null);
    const off = serverId !== null && machineId !== null && presence.reachability === 'unreachable';
    const { profileId, binding, managed, startTarget } = useControllableManagedMachine(serverId, off ? machineId : null);
    const startAction = useManagedMachineStart({ serverId: serverId ?? '', target: startTarget, binding,
        scopeKey: JSON.stringify([profileId, binding?.accountId, managed?.id, managed?.controller]) });
    const startOffer = useManagedMachineStartOffer(binding ?? null, startTarget,
        startTarget ? readManagedMachineIncludedHours(startTarget) : null);
    const approvalId = useOpenManagedMachineStartApprovalId(managed ? { homeId: managed.homeId, managedId: managed.id } : null);

    if (!off) return null;
    const name = presence.sentenceName ?? presence.name ?? t('common.machine');
    const open = (href: string) => () => { router.push(href as never); };
    const review = startAction?.reviewApproval ?? (approvalId ? open(buildApprovalHref(approvalId, serverId)) : null);
    if (startAction?.pending && !review) return { machineName: name, title: t('managedMachines.creation.starting', { name }), tone: 'neutral' };
    const failure = startAction?.failure ?? null;
    const state = managed ? describeManagedCreation(managed, { startWaiting: approvalId !== null }) : null;
    const blocked = startOffer.blockedWake;
    const start = startOffer.canStart ? startAction : null;
    const reason = failure
        ? resolveActionExecutionFailureMessage({ ...failure, ok: false, errorCode: failure.code }, t('common.requestFailed'))
        : blocked ? describeManagedLifecycleState({ kind: 'stoppedStorage', wake: blocked }).line
        : state && (state.tone === 'warning' || state.tone === 'danger' || approvalId !== null) ? state.line : undefined;
    return {
        machineName: name,
        title: t('managedMachines.controller.waiting', { controller: name }),
        ...(reason ? { reason } : {}),
        tone: failure || state?.tone === 'warning' || state?.tone === 'danger' ? 'warning' : 'neutral',
        ...(review || !start ? { opensPage: true as const } : {}),
        action: review ? { label: t('approvals.details'), onPress: review }
            : start ? { label: goesOn?.label ?? t(failure ? 'common.retry' : 'managedMachines.actions.start'),
                onPress: goesOn ? () => { goesOn.onStart(); start.start(); } : start.start }
                : { label: t('runs.openMachine'), onPress: open(machinePageHref({ door: 'settings', target: { machineId, serverId } })) },
    };
}
