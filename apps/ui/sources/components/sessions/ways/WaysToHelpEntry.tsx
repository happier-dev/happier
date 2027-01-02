import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { SENTRY_PLUGIN_ID } from '@happier-dev/triage-protocol/v1';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { Modal } from '@/modal';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { useWayPluginName } from './useWayPluginName';
import { useWaysScheduleRead } from './useWaysSchedule';
import { useWaysSessionNames } from './useWaysSessions';
import { readWaysSourceLabel } from './waysToHelpRun';
import { isWaysScheduleOn, readWaysScheduleChoice } from './waysToHelpSchedule';
import { WaysToHelpRow } from './WaysToHelpRow';
import { showWaysToHelpSheet } from './WaysToHelpSheet';

/** Its place in a Session's setup and among a Bot's automations: one look now, and the ones that come by themselves. */
export function WaysToHelpEntry({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const { schedule, turnOff } = useWaysScheduleRead(sessionId);
    const homeId = resolvePortableServerIdentityForRoutingId(serverId);
    const attached = useWorkflowTriggerSets(React.useMemo((): WorkflowTriggerListRequestV1 | null => schedule && homeId
        ? { subject: { kind: 'session', serverId: homeId, sessionId } } : null, [homeId, schedule, sessionId])).attachedPage?.attached;
    const choice = React.useMemo(() => schedule ? readWaysScheduleChoice(schedule) : undefined, [schedule]);
    const names = useWaysSessionNames(serverId, React.useMemo(() => choice?.sessions.map(entry => entry.sessionId) ?? [sessionId], [choice, sessionId]));
    const sentryName = useWayPluginName(SENTRY_PLUGIN_ID);
    const [pending, setPending] = React.useState(false);
    const run = schedule ? attached?.find(row => row.automationId === schedule.set.automationId && row.triggerId === schedule.trigger.id)?.lastRun : null;
    const runFacts = run ? readWorkflowRunWorkStatusFacts(run) : null;
    const openWhen = () => showWaysToHelpSheet({ sessionId, serverId, schedule: true });
    return <WaysToHelpRow onChoose={() => showWaysToHelpSheet({ sessionId, serverId })} repeating={schedule ? {
        summary: formatTriggerSummary(schedule.trigger),
        sources: joinList([...names, ...(choice?.sources ?? []).map(({ sourceRead }, _, all) => joinHappierFacts(sentryName, all.length > 1 ? readWaysSourceLabel(sourceRead) : undefined))]),
        on: isWaysScheduleOn(schedule), pending,
        timeZone: schedule.trigger.schedule.kind === 'once' ? null : schedule.trigger.schedule.timezone,
        nextAt: isWaysScheduleOn(schedule) ? schedule.trigger.nextRunAt ?? null : null,
        last: run ? { at: Date.parse(run.startedAt), title: runFacts?.outcome === 'completed_with_failures' ? runFacts.word
            : run.state === 'skipped' ? t('waysToHelp.nothing') : run.state === 'succeeded' ? t('waysToHelp.foundOne')
            : isTerminalWorkflowRunState(run.state) ? t('waysToHelp.failed') : t('waysToHelp.looking') } : null,
        // Turning it on again shows first what it may read.
        onToggle: (on) => {
            if (on) { openWhen(); return; }
            setPending(true);
            void turnOff(schedule, lifetime).catch(error => Modal.alert(t('waysToHelp.find'), formatWorkflowProblemMessage(error))).finally(() => setPending(false));
        },
        onChange: openWhen,
    } : null} />;
}
