import type { MachinesDoor } from './machinesDoor';
import type { MachinePageTabParams } from './machinePageTabQuery';
import type { MachineSubPageId } from './machineSubPages';
import { machinePageTabQuery } from './machinePageTabQuery';
import type { MachineVitalsNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { ComputerTargetV1 } from '@happier-dev/protocol/computer/v1';
import type { MachineResourceReasonV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { resolveMachineVitalsNextStepsV1, type MachineVitalsNavigationStepV1 } from '@happier-dev/protocol/machines/vitals/resolveMachineVitalsNextStepsV1';

export const MACHINES_COLLECTION_ROOT = '/settings/machines';
export const MACHINES_RAIL_ROOT = '/machines';
export const machineLegacyInstallablesTab = { id: 'setup', page: 'tools' } as const;

/**
 * Where a 0.2 `/machine/<id>[/installables]` link leads: the same machine in the rail door, keeping its Home and the
 * tab the link names (`?tab=security&page=network`), or the tab that now holds a moved page (Tools: Setup › Tools).
 */
export function machineLegacyRouteHref(params: Readonly<Record<string, string | string[] | undefined>>, tab?: MachinePageTabParams): string {
    const machineId = typeof params.id === 'string' ? params.id : '';
    if (!machineId) return '/machines';
    const serverId = typeof params.serverId === 'string' && params.serverId.trim() ? params.serverId.trim() : undefined;
    const href = machinePageHref({ door: 'rail', target: { machineId, serverId }, tab });
    if (tab) return href;
    // The page reads its own tab params tolerantly, so the link's query is carried as it is.
    const rest = Object.entries(params).filter((entry): entry is [string, string] =>
        entry[0] !== 'id' && entry[0] !== 'serverId' && typeof entry[1] === 'string');
    if (rest.length === 0) return href;
    const query = rest.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    return `${href}${href.includes('?') ? '&' : '?'}${query}`;
}

export function machinesIndexHref(door: MachinesDoor): typeof MACHINES_RAIL_ROOT | typeof MACHINES_COLLECTION_ROOT {
    return door === 'rail' ? MACHINES_RAIL_ROOT : MACHINES_COLLECTION_ROOT;
}

/**
 * The fleet pages (pfc-redesign fUpd, fAct) live in the Machines destination beside its column, whichever door
 * opened them (UI refinements RULING 2026-11-14 20:24Z): Settings → Machines leads there too, never into a Settings
 * copy of the page.
 */
export function machineFleetPageHref(page: 'updates' | 'activity' | 'presets'): `/machines/${string}` {
    return `${MACHINES_RAIL_ROOT}/${page}`;
}

export type MachinePageTarget = Readonly<{ machineId: string; serverId?: string }>;

/** Local navigation for the next step already decided by the Vitals owner. */
export function machineVitalsStepTab(step: MachineVitalsNavigationStepV1, kind: MachineResourceReasonV1['kind'] | MachineVitalsNotificationV1['kind'], volumeId?: string | null): MachinePageTabParams {
    if (step === 'free_up_space') return volumeId ? { id: 'storage', prepare: 'lowDisk', volumeId } : { id: 'storage' };
    return { id: 'processes', sort: kind === 'cpu_busy' ? 'cpu' : 'memory' };
}

export function machineResourceAlertTab(
    kind: MachineVitalsNotificationV1['kind'], phase: MachineVitalsNotificationV1['phase'] | undefined, volumeId?: string | null,
): MachinePageTabParams {
    if (kind === 'disk_nearly_full' && phase !== 'started') {
        return volumeId ? { id: 'storage', volumeId } : { id: 'storage' };
    }
    return machineVitalsStepTab(resolveMachineVitalsNextStepsV1({ kind })[0], kind, volumeId);
}

export function machineVitalsNoticeTab(notice: MachineVitalsNotificationV1): MachinePageTabParams {
    return machineResourceAlertTab(notice.kind, notice.phase, notice.kind === 'disk_nearly_full' ? notice.volumeId : null);
}

/** Notice rows, generic Inbox details and push links share the Machine page's tab selection. */
export function machineVitalsNoticeHref(notice: MachineVitalsNotificationV1, serverId?: string): string {
    return machinePageHref({ door: 'rail', target: { machineId: notice.machineId, ...(serverId ? { serverId } : {}) }, tab: machineVitalsNoticeTab(notice) });
}

/** One route owner for both Machines doors, their tabs and pushed sub-pages. */
export function machinePageHref(input: Readonly<{
    door: MachinesDoor;
    target: MachinePageTarget;
    tab?: MachinePageTabParams;
    page?: MachineSubPageId;
    /** The Agent the Agents page opens on. */
    agentId?: string;
    voiceSummon?: ComputerTargetV1['kind'];
    arrival?: boolean;
}>): `/settings/machines/${string}` | `/machines/${string}` {
    const path = `${machinesIndexHref(input.door)}/${encodeURIComponent(input.target.machineId)}${input.page ? `/${input.page}` : ''}` as const;
    const query: string[] = [];
    const serverId = input.target.serverId?.trim();
    if (serverId) query.push(`serverId=${encodeURIComponent(serverId)}`);
    if (input.agentId) query.push(`agentId=${encodeURIComponent(input.agentId)}`);
    if (input.voiceSummon) query.push(`voiceSummon=${input.voiceSummon}`);
    if (input.arrival) query.push('arrival=1');
    if (input.tab) {
        for (const [key, value] of Object.entries(machinePageTabQuery(input.tab))) query.push(`${key}=${encodeURIComponent(value)}`);
    }
    return query.length > 0 ? `${path}?${query.join('&')}` : path;
}
