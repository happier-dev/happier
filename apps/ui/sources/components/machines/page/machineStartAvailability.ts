import type { MachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { t } from '@/text';

import type { MachinePageTabId } from './machinePageTabQuery';
import { machinePageHref, type MachinePageTarget } from './machinePageHref';
import type { MachinesDoor } from './machinesDoor';

export function describeMachineSessionsOff(machine = t('machine.thisMachineInSentence')): string {
    return t('machineDetailPage.startUnavailable.sessionsOff', { machine });
}

/**
 * Why the Machine page's Start session is disabled, in words, from the canonical spawn readiness (MR6: a disabled
 * control names its reason at the control). Nothing while a start is possible or the Machine is still being read.
 */
export function describeMachineStartUnavailable(readiness: MachineSpawnReadiness, machine: string): string | undefined {
    switch (readiness.status) {
        case 'offline': return t('machineDetailPage.startUnavailable.offline', { machine });
        case 'keyUnavailable': return t('machineDetailPage.startUnavailable.locked', { machine });
        case 'rpcUnavailable': return t('machineDetailPage.startUnavailable.notAnswering', { machine });
        case 'revoked': return t('machineDetailPage.startUnavailable.removed', { machine });
        case 'replaced': return t('machineDetailPage.startUnavailable.replaced', { machine });
        case 'roleInactive': return describeMachineSessionsOff(machine);
        case 'ready':
        case 'unknown':
        case 'missing':
            return undefined;
    }
}

/**
 * Which header action is the page's one filled primary (lab machine-surfaces-1204 `head`), the same on every tab: the
 * action a Machine that needs you asks for ("Free up space"), with Start session beside it bordered, or else Start
 * session on an online Machine. Setup's review and a plugin's own form lead their page, so there both step back.
 */
export function machineHeaderPrimary(input: Readonly<{ tab: MachinePageTabId; online: boolean; needsYou: boolean }>): 'needsYou' | 'startSession' | null {
    if (input.tab === 'setup' || input.tab === 'plugin') return null;
    if (input.needsYou) return 'needsYou';
    return input.online ? 'startSession' : null;
}

/** Where "Edit roles" opens: the Machine's Security tab, whose Roles section turns Sessions back on. */
export function machineEditRolesHref(door: MachinesDoor, target: MachinePageTarget): string {
    return machinePageHref({ door, target, tab: { id: 'security' } });
}
