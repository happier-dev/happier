import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { DISCUSSION_READ_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/actionIds';
import { DiscussionReadInputV1Schema, type DiscussionAskedRequestFieldV1 } from '@happier-dev/protocol/discussions/actions';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { walkWorkflowBlocks, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { readNotificationSendTo, readTriggerWhen } from '../triggers/sessionTriggerForm';
import { buildDiscussionListCheckWrite, type CheckDraftValue, type DiscussionListCheckSource } from './viewCheck';

/** What a question's card shows: what was asked, by whom and since when. */
export const ASKED_FIELDS: readonly DiscussionAskedRequestFieldV1[] = ['question', 'authorAccountId', 'createdAt'];

/** Some look of this Workflow keeps the questions of a Discussion in its Runs. */
export function keepsAskedQuestions(blocks: readonly WorkflowBlock[]): boolean {
    return walkWorkflowBlocks(blocks).some(block => block.kind === 'action' && block.actionId === DISCUSSION_READ_ACTION_ID_V1
        && block.input.askedRequestFields !== undefined);
}

/** A saved Discussion check as its window edits it, or null for one that saving there would change. */
export function readDiscussionCheck(set: WorkflowTriggerSetV1) {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const machineId = set.project?.machineId;
    if (!trigger || !machineId || set.target?.kind !== 'inline') return null;
    const [look, notice] = set.target.definition.blocks;
    if (look?.kind !== 'action' || look.actionId !== DISCUSSION_READ_ACTION_ID_V1
        || notice?.kind !== 'action' || notice.actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID || notice.onlyWhen?.kind !== 'list_changed') return null;
    const { change } = notice.onlyWhen;
    const bindings = (input: typeof look.input) => Object.fromEntries(Object.entries(input)
        .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []));
    const read = DiscussionReadInputV1Schema.safeParse(bindings(look.input));
    const when = readTriggerWhen(trigger);
    const { title, message } = notice.input;
    if (!read.success || !read.data.askedRequestFields || change === 'gone' || when?.kind !== 'schedule'
        || title?.kind !== 'literal' || typeof title.value !== 'string' || message?.kind !== 'text') return null;
    const source = { kind: 'discussion_list', discussionId: read.data.discussionId, askedRequestFields: read.data.askedRequestFields,
        change } satisfies DiscussionListCheckSource;
    const value: CheckDraftValue = { title: title.value, message, when, sendTo: readNotificationSendTo(bindings(notice.input)) };
    const rebuilt = buildDiscussionListCheckWrite(source, value, machineId);
    return rebuilt.ready && sameStrictJsonValue(rebuilt.write.target, set.target) && sameStrictJsonValue(rebuilt.write.project, set.project)
        ? { source, value, machineId, triggerId: trigger.id } : null;
}
