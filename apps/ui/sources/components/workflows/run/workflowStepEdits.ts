import * as React from 'react';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';

export type WorkflowRunRevisionHistory = NonNullable<WorkflowRunGetResultV1['definitionRevisionHistory']>;
type StepEdit = Readonly<{ attribution: WorkflowRunRevisionHistory[number]['attribution']; leftOut: boolean; added?: true; moved?: true }>;
export type WorkflowStepEdits = ReadonlyMap<string, StepEdit>;

/** The last change of each step while its Run went on. A step left out takes no later one; one the Run wasn't started with was added first. */
export function readWorkflowStepEdits(history: WorkflowRunRevisionHistory | undefined, started?: WorkflowDefinitionV1): WorkflowStepEdits {
    const known = new Set(started === undefined ? [] : walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(started)).map(({ id }) => id));
    const edits = new Map<string, StepEdit>();
    for (const { attribution, blockIds, omittedBlockIds, movedBlockIds } of history ?? []) {
        for (const blockId of blockIds) {
            const added = started !== undefined && !known.has(blockId);
            known.add(blockId);
            edits.set(blockId, { attribution, leftOut: omittedBlockIds?.includes(blockId) === true, ...(added ? { added: true } : movedBlockIds?.includes(blockId) === true ? { moved: true } : {}) });
        }
    }
    return edits;
}

const EDIT_WORDS = {
    changed: ['workflows.run.stepsEdit.changed', 'workflows.run.stepsEdit.changedByYou', 'workflows.run.stepsEdit.changedBy'],
    leftOut: ['workflows.run.stepsEdit.leftOut', 'workflows.run.stepsEdit.leftOutByYou', 'workflows.run.stepsEdit.leftOutBy'],
    moved: ['workflows.run.stepsEdit.moved', 'workflows.run.stepsEdit.movedByYou', 'workflows.run.stepsEdit.movedBy'],
    added: ['workflows.run.stepsEdit.added', 'workflows.run.stepsEdit.addedByYou', 'workflows.run.stepsEdit.addedBy'],
} as const;

/** "Changed by Mia, 14:20", "Added by Mia, 14:20", "Moved by Mia, 14:20" or "Left out by Mia, 14:20" for each changed step, through one read of the people named. */
export function useWorkflowStepEditLabels(edits: WorkflowStepEdits, lifetime?: ServerAccountScopeLifetime | null): ReadonlyMap<string, string> {
    const accountIds = [...new Set([...edits.values()].flatMap(({ attribution }) => attribution === undefined ? [] : [attribution.editorAccountId]))];
    const { profiles, viewerAccountId } = useWorkflowSourcePeople(accountIds.map(accountId => ({ kind: 'person' as const, accountId })), lifetime);
    const key = JSON.stringify([...edits].map(([blockId, { attribution, leftOut, added, moved }]) => {
        const [what, byYou, by] = EDIT_WORDS[leftOut ? 'leftOut' : added ? 'added' : moved ? 'moved' : 'changed'];
        const done = t(what);
        if (attribution === undefined) return [blockId, done];
        const time = formatAsOfTime(attribution.editedAtMs);
        if (attribution.editorAccountId === viewerAccountId) {
            return [blockId, t(byYou, { time })];
        }
        const profile = profiles.get(attribution.editorAccountId)?.profile;
        const name = profile ? formatAccountDisplayName(profile) : null;
        return [blockId, name ? t(by, { name, time }) : `${done}, ${time}`];
    }));
    return React.useMemo(() => new Map(JSON.parse(key) as [string, string][]), [key]);
}
