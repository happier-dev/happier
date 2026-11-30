import { readInputPath } from '@happier-dev/protocol/inputs';
import type { DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import type { PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { projectPluginWidgetMetric } from '@/sync/domains/plugins/ui/widgetMetrics';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import type { HomeWidgetSubject } from './homeWidgetData';

export type HomeWidgetMetricAction = Pick<PluginUiActionProjection, 'pluginId' | 'id' | 'widgetMetric'>;
export type HomeWidgetReadAction = (action: { pluginId: string; localId: string }, input: unknown, machineId?: string) => Promise<unknown>;

export type WorkbenchProjectRead = Readonly<{ machineId: string; input: DatabaseTargetsListInputV1 }>;

export function projectHomeWidgetDatabaseProjectReads(scope: ServerAccountScope, refs: readonly WorkspaceRefV1[],
    installations: ReadonlyMap<string, string>): WorkbenchProjectRead[] {
    const reads = new Map<string, WorkbenchProjectRead>();
    for (const ref of refs) {
        if (!areServerProfileIdentifiersEquivalent(ref.serverId, scope.serverId)) continue;
        const controller = isManagedWorkspaceRefV2(ref) ? ref.controller : undefined;
        const machineId = controller?.machineId ?? ref.machineId;
        if (!machineId) continue;
        const installationId = installations.get(machineId);
        if (!installationId || (controller && controller.installationId !== installationId)) continue;
        const { projectKey } = projectWorkspaceRefV1(ref);
        reads.set(JSON.stringify([machineId, projectKey]), { machineId, input: { scope: {
            kind: 'project', accountId: scope.accountId, installationId, projectKey,
        } } });
    }
    return [...reads.values()];
}

export function projectHomeWidgetMetricPin(input: {
    scope: ServerAccountScope; action: HomeWidgetMetricAction; key: readonly unknown[]; title: string; source: string;
    privacy: HomeWidgetSubject['privacy']; machineId?: string; readInput: (now: number) => unknown;
}) {
    const { scope, action, key, title, source, privacy, machineId, readInput } = input;
    const subject: HomeWidgetSubject = {
        kind: 'metric', id: activityItemInstanceKey(scope, JSON.stringify(['metric', action.pluginId, action.id, ...key])),
        title: privacy === 'status_only' ? source : title, subtitle: source, source, glyph: 'chart.xyaxis.line',
        state: 'stale', recency: 0, window: { start: 0, end: 0, label: '' }, privacy,
        unit: { kind: 'count' }, data: { template: 'figure', value: null },
    };
    return { subject, action, machineId, readInput };
}

export type HomeWidgetMetricPin = ReturnType<typeof projectHomeWidgetMetricPin>;

export async function readHomeWidgetMetricSnapshot(pin: HomeWidgetMetricPin, now: number, invoke: HomeWidgetReadAction): Promise<HomeWidgetSubject> {
    const { action, machineId, subject } = pin;
    const result = await invoke({ pluginId: action.pluginId, localId: action.id }, pin.readInput(now), machineId);
    const failure = readInputPath(result, 'failure.class');
    const refused = readInputPath(result, 'kind') === 'unavailable';
    const state = refused ? failure === 'permission' || failure === 'authentication' ? 'noAccess' : 'unreachable'
        : readInputPath(result, 'ok') === false ? 'unreachable' : undefined;
    const metric = projectPluginWidgetMetric({ action, result, now, state });
    return metric ? { ...subject, ...metric } : subject;
}
