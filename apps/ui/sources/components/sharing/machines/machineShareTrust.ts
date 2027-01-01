import { presentMachineAuthorityV1, type MachineAuthorityPresentationV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

/** What a sharing request's words need to know about how other people's work runs on the Machine. */
export type MachineShareExecution = Readonly<{
    placement: MachineAuthorityPresentationV1['separateUsers']['placement'];
    isolation: MachineAuthorityPresentationV1['isolation'];
    recipient: boolean;
    hostsHome: boolean;
}>;

/** Those facts from the Machine this device already holds; null while it holds none. */
export function readMachineShareExecution(machine: Machine | null): MachineShareExecution | null {
    if (!machine) return null;
    const { separateUsers, isolation } = presentMachineAuthorityV1({ platform: machine.metadata?.platform,
        isolationPolicy: machine.metadata?.agentIsolation, isolation: machine.daemonState?.agentIsolation });
    const recipient = machine.isShared === true;
    return { placement: separateUsers.placement, isolation, recipient, hostsHome: !recipient && machine.metadata?.hostsHome === true };
}

/**
 * Format the placement owner's result for the sheet and its grant confirmation. `isolation` is the same readiness
 * fact Security reads (`presentMachineAuthorityV1`): set to on but not running reads as pending here too, never as on.
 */
export function describeMachineShareTrust(
    placement: MachineAuthorityPresentationV1['separateUsers']['placement'],
    recipient: boolean,
    machine: string,
    isolation?: MachineAuthorityPresentationV1['isolation'],
    /** This Machine is known to run its Home: working as the owner here then reaches the Home's own files. */
    hostsHome = false,
): Readonly<{ lead: string; detail: string }> {
    if (placement === 'member' && !recipient && isolation != null && isolation.kind !== 'effective') return {
        lead: t('machines.sharing.memberUsersPendingLead', { machine }),
        detail: t('machines.sharing.memberUsersPendingDetail', { machine }),
    };
    if (placement === 'member') return {
        lead: t(recipient ? 'machines.sharing.recipientTrustLead' : 'machines.sharing.memberUsersLead', { machine }),
        detail: t('machines.sharing.memberUsersDetail', { machine }),
    };
    if (placement === null) return {
        lead: t('machines.sharing.recipientTrustLead', { machine }),
        detail: t('machineDetailPage.security.admin.isolationUnknown'),
    };
    // Isolation off (owner ruling 2026-11-23): the share step tells the owner, each time, that the people they add work as them.
    return placement === 'daemon' ? {
        lead: recipient ? t('machines.sharing.recipientTrustLead', { machine })
            : [t('machines.sharing.fallback.ownerLead', { machine }), ...(hostsHome ? [t('machines.sharing.fallback.ownerHome')] : [])].join(' '),
        // Only the owner chooses whom to share it with, so only they read that advice.
        detail: t(recipient ? 'machines.sharing.fallback.lead' : 'machines.sharing.fallback.detail', { machine }),
    } : {
        lead: t(recipient ? 'machines.sharing.recipientTrustLead' : 'machines.sharing.trustedOsLead', { machine }),
        detail: t('machines.sharing.trustedOsDetail', { machine }),
    };
}
