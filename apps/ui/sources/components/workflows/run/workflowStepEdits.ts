import * as React from 'react';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';

export type WorkflowRunRevisionHistory = NonNullable<WorkflowRunGetResultV1['definitionRevisionHistory']>;
type StepEdit = Readonly<{ attribution: WorkflowRunRevisionHistory[number]['attribution']; leftOut: boolean }>;
export type WorkflowStepEdits = ReadonlyMap<string, StepEdit>;

/** The last change of each step while its Run went on. A step left out takes no later one. */
export function readWorkflowStepEdits(history: WorkflowRunRevisionHistory | undefined): WorkflowStepEdits {
    return new Map((history ?? []).flatMap(entry => entry.blockIds.map(blockId => [blockId,
        { attribution: entry.attribution, leftOut: entry.omittedBlockIds?.includes(blockId) === true }] as const)));
}

/** "Changed by Mia, 14:20" or "Left out by Mia, 14:20" for each changed step, through one read of the people named. */
export function useWorkflowStepEditLabels(edits: WorkflowStepEdits, lifetime?: ServerAccountScopeLifetime | null): ReadonlyMap<string, string> {
    const accountIds = [...new Set([...edits.values()].flatMap(({ attribution }) => attribution === undefined ? [] : [attribution.editorAccountId]))];
    const { profiles, viewerAccountId } = useWorkflowSourcePeople(accountIds.map(accountId => ({ kind: 'person' as const, accountId })), lifetime);
    const key = JSON.stringify([...edits].map(([blockId, { attribution, leftOut }]) => {
        const done = t(leftOut ? 'workflows.run.stepsEdit.leftOut' : 'workflows.run.stepsEdit.changed');
        if (attribution === undefined) return [blockId, done];
        const time = formatAsOfTime(attribution.editedAtMs);
        if (attribution.editorAccountId === viewerAccountId) {
            return [blockId, t(leftOut ? 'workflows.run.stepsEdit.leftOutByYou' : 'workflows.run.stepsEdit.changedByYou', { time })];
        }
        const profile = profiles.get(attribution.editorAccountId)?.profile;
        const name = profile ? formatAccountDisplayName(profile) : null;
        return [blockId, name ? t(leftOut ? 'workflows.run.stepsEdit.leftOutBy' : 'workflows.run.stepsEdit.changedBy', { name, time }) : `${done}, ${time}`];
    }));
    return React.useMemo(() => new Map(JSON.parse(key) as [string, string][]), [key]);
}
