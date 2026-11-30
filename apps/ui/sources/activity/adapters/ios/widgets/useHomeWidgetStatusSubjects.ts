import * as React from 'react';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { useAccountConfiguredChecks } from '@/components/store/inventory/managedOperationalInventory';
import { readServiceCheckFacts, serviceCheckHistoryStrip } from '@/components/projects/deployments/serviceCheckPresentation';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveMachineFacts } from '@/sync/store/hooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { projectHomeWidgetStatus } from './homeWidgetAccountData';
import type { HomeWidgetSubject } from './homeWidgetData';

const emptyIds: readonly string[] = [];

/** Machine presence and saved Checks share their existing exact-Account read owners. */
export function useHomeWidgetStatusSubjects(binding: ServerCredentialAccountScopeBinding | null,
    privacy: HomeWidgetSubject['privacy'], pinned: ReadonlySet<string>): readonly HomeWidgetSubject[] {
    const scope = binding?.scope ?? null;
    const machines = useActiveMachineFacts(scope !== null);
    const checks = useAccountConfiguredChecks(scope, scope !== null);
    const machineRows = React.useMemo(() => scope ? machines.map(machine => ({
        machine, id: activityItemInstanceKey(scope, JSON.stringify(['status', 'machine', machine.id])),
    })) : [], [scope, machines]);
    const pinnedMachines = React.useMemo(() => {
        const ids = machineRows.flatMap(({ machine, id }) => pinned.has(`status:${id}`) ? [machine.id] : []);
        return ids.length ? ids : emptyIds;
    }, [machineRows, pinned]);
    const summaries = useMachinePresenceSummaries(scope?.serverId, pinnedMachines, binding);

    return React.useMemo(() => {
        if (!scope) return [];
        const presence = new Map(pinnedMachines.map((id, index) => [id, summaries[index]]));
        const machineTitle = t('systemStatus.machine.unknownHost');
        const checkTitle = t('projects.deployments.monitoring.columnCheck');
        return [
            ...machineRows.map(({ machine, id }): HomeWidgetSubject => {
                const summary = presence.get(machine.id);
                const reachability = summary?.reachability;
                const recency = summary?.lastSeenAt ?? 0;
                return {
                    kind: 'status', id, title: privacy === 'status_only' ? machineTitle : getMachineDisplayName(machine),
                    subtitle: '', source: '', glyph: 'waveform.path.ecg', recency, privacy, unit: { kind: 'count' },
                    state: reachability === 'reachable' ? 'ok' : reachability === 'unreachable' ? 'unreachable' : 'empty',
                    window: { start: 0, end: 0, label: '' },
                    data: projectHomeWidgetStatus(reachability === 'reachable' ? 'up' : 'unknown', recency),
                };
            }),
            ...checks.rows.flatMap((row): HomeWidgetSubject[] => {
                if (row.definitionFacts.kind !== 'available') return [];
                const id = activityItemInstanceKey(scope, JSON.stringify(['status', 'check', row.automationId, row.triggerId]));
                const facts = readServiceCheckFacts(row.lastResults);
                const recency = facts.checks.reduce((latest, check) => Math.max(latest, check.result.observedAt), 0);
                const check = facts.checks.length === 1 ? facts.checks[0] : undefined;
                const history = pinned.has(`status:${id}`) && check?.history ? serviceCheckHistoryStrip(check.history, Date.now()) : undefined;
                return [{
                    kind: 'status', id, title: privacy === 'status_only' ? checkTitle : row.native.name || checkTitle,
                    subtitle: '', source: '', glyph: 'waveform.path.ecg', recency, privacy, unit: { kind: 'count' },
                    state: !row.native.enabled || facts.status === 'loading' ? 'stale'
                        : row.lastResults.kind === 'unavailable' ? 'unreachable' : facts.status === 'notChecked' ? 'empty' : 'ok',
                    window: { start: history?.[0]?.dayStartAt ?? 0, end: history?.at(-1)?.dayStartAt ?? 0, label: '' },
                    data: projectHomeWidgetStatus(row.native.enabled ? facts.status : 'unknown', check?.failingSince ?? recency, history),
                }];
            }),
        ];
    }, [scope, pinned, privacy, machineRows, pinnedMachines, summaries, checks.rows]);
}
