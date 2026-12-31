import * as React from 'react';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';

export type WorkflowRunRevisionHistory = NonNullable<WorkflowRunGetResultV1['definitionRevisionHistory']>;
type StepEdit = WorkflowRunRevisionHistory[number]['attribution'];
export type WorkflowStepEdits = ReadonlyMap<string, StepEdit>;

/** The last change of each step while its Run went on; an earlier change without a recorded person has no value. */
export function readWorkflowStepEdits(history: WorkflowRunRevisionHistory | undefined): WorkflowStepEdits {
    return new Map((history ?? []).flatMap(entry => entry.blockIds.map(blockId => [blockId, entry.attribution] as const)));
}

/** "Changed by Mia, 14:20" for each changed step, through one read of the people named. */
export function useWorkflowStepEditLabels(edits: WorkflowStepEdits, lifetime?: ServerAccountScopeLifetime | null): ReadonlyMap<string, string> {
    const accountIds = [...new Set([...edits.values()].flatMap(edit => edit === undefined ? [] : [edit.editorAccountId]))];
    const { profiles, viewerAccountId } = useWorkflowSourcePeople(accountIds.map(accountId => ({ kind: 'person' as const, accountId })), lifetime);
    const key = JSON.stringify([...edits].map(([blockId, edit]) => {
        if (edit === undefined) return [blockId, t('workflows.run.stepsEdit.changed')];
        const time = formatAsOfTime(edit.editedAtMs);
        if (edit.editorAccountId === viewerAccountId) return [blockId, t('workflows.run.stepsEdit.changedByYou', { time })];
        const profile = profiles.get(edit.editorAccountId)?.profile;
        const name = profile ? formatAccountDisplayName(profile) : null;
        return [blockId, name ? t('workflows.run.stepsEdit.changedBy', { name, time }) : `${t('workflows.run.stepsEdit.changed')}, ${time}`];
    }));
    return React.useMemo(() => new Map(JSON.parse(key) as [string, string][]), [key]);
}
