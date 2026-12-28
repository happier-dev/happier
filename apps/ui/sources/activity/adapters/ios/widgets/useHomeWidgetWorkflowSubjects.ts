import * as React from 'react';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { useWorkflowLibrarySummaries } from '@/components/workflows/library/useWorkflowLibrarySummaries';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinitionRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

import { projectHomeWidgetWorkflowTitle } from './homeWidgetAccountData';
import { projectHomeWidgetRowState } from './homeWidgetActivitySubjects';
import type { HomeWidgetSubject } from './homeWidgetData';

export function useHomeWidgetWorkflowSubjects(
    lifetime: ServerAccountScopeLifetime | null,
    privacy: HomeWidgetSubject['privacy'],
    pinned: ReadonlySet<string>,
): readonly HomeWidgetSubject[] {
    const { definitions } = useWorkflowDefinitionLibrary({ enabled: lifetime !== null, accountLifetime: lifetime });
    const entries = React.useMemo(() => lifetime ? definitions.map(definition => ({
        definition,
        id: activityItemInstanceKey(lifetime.scope, JSON.stringify(['workflow', 'definition', definition.definitionId])),
    })) : [], [definitions, lifetime]);
    const demanded = React.useMemo(() => entries.flatMap(({ definition, id }) => pinned.has(`workflow:${id}`)
        ? [definition.definitionId] : []), [entries, pinned]);
    const { summaries, failedIds } = useWorkflowLibrarySummaries(demanded, { accountLifetime: lifetime });
    return React.useMemo(() => entries.map(({ definition, id }): HomeWidgetSubject => {
        const summary = summaries?.get(definition.definitionId);
        const lastRun = summary?.lastRun;
        const needsYou = Boolean(summary?.needsYouCount);
        const attentionRunId = summary?.needsYouCount === 1 ? summary.needsYouRunId : null;
        const attentionRun = lastRun?.runId === attentionRunId ? lastRun
            : summary?.recent.find(run => run.runId === attentionRunId);
        const attentionFailure = attentionRun?.state === 'failed' && !attentionRun.invocationAttentionRequired
            ? attentionRun : undefined;
        const statusRun = attentionFailure ?? lastRun;
        const facts = statusRun && resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(statusRun) });
        const nowFact = lastRun ? Date.parse(lastRun.finishedAt ?? lastRun.startedAt) : undefined;
        const recency = Math.max(definition.updatedAt ?? 0, nowFact ?? 0);
        const heldRun = attentionFailure ? null : attentionRunId;
        const failedRun = attentionFailure?.runId ?? (!needsYou && lastRun?.state === 'failed' ? lastRun.runId : null);
        const exactRun = heldRun ?? failedRun;
        return {
            kind: 'workflow', id, glyph: 'arrow.triangle.branch', recency, privacy, source: '',
            title: projectHomeWidgetWorkflowTitle(privacy, definition.metadata?.title, t('workflows.title')),
            subtitle: facts?.word ?? '',
            state: failedIds.has(definition.definitionId) ? 'unreachable' : !summary ? 'stale' : lastRun ? 'ok' : 'empty',
            unit: { kind: 'count' }, window: { start: nowFact ?? 0, end: definition.nextRunAt ?? recency, label: '' },
            ...(privacy === 'include_preview' && lifetime && {
                openRoute: exactRun ? createWorkflowRunRoute(exactRun, lifetime.scope.serverId)
                    : createWorkflowDefinitionRoute(definition.definitionId, lifetime.scope.serverId),
                ...(exactRun && { workflowDecision: { scope: lifetime.scope, runId: exactRun,
                    kind: heldRun ? 'hold' : 'failure', observedAt: recency } }),
            }),
            ...(needsYou && { needsYou: { since: 0 } }),
            data: {
                template: 'status', status: needsYou && !attentionFailure ? 'waiting' : facts ? projectHomeWidgetRowState(facts) : 'unknown',
                detail: facts?.word ?? '', since: nowFact ?? 0,
            },
        };
    }), [entries, failedIds, lifetime, privacy, summaries]);
}
