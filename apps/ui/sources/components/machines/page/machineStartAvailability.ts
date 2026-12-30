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
 * Which header action is the page's one filled primary. The header leads only on Overview, with Start session on an
 * online Machine that needs nothing. A Machine that needs you says so in its amber sentence, and its one action
 * ("Free up space") stands beside it bordered on every tab, so a tab switch never restyles it (review N9); Start
 * session steps back beside it. On every other tab the tab's own review, staged change or form leads its page
 * (Setup's and Network's "Review changes"), so both header actions step back (one primary per view).
 */
export function machineHeaderPrimary(input: Readonly<{ tab: MachinePageTabId; online: boolean; needsYou: boolean }>): 'startSession' | null {
    if (input.tab !== 'overview' || input.needsYou) return null;
    return input.online ? 'startSession' : null;
}

/** Where "Edit roles" opens: the Machine's Security tab, whose Roles section turns Sessions back on. */
export function machineEditRolesHref(door: MachinesDoor, target: MachinePageTarget): string {
    return machinePageHref({ door, target, tab: { id: 'security' } });
}
