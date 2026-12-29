import { SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isWorkflowSessionAttentionTriggerV1, workflowSessionAttentionFieldV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowTriggerSnapshot } from '../triggers/workflowTriggerDraft';

/** Supply the starting request when adding an answer or first choosing its trigger. */
export function bindWorkflowSessionAttentionResponse(
    before: Readonly<{ draft: WorkflowEditorDraft; triggers: WorkflowTriggerSnapshot }>,
    after: Readonly<{ draft: WorkflowEditorDraft; triggers: WorkflowTriggerSnapshot }>,
): WorkflowEditorDraft {
    if (before.draft === after.draft && before.triggers === after.triggers) return after.draft;
    const hasAttention = (snapshot: WorkflowTriggerSnapshot) => snapshot.rows.some(row =>
        isWorkflowSessionAttentionTriggerV1(row.trigger));
    if (!hasAttention(after.triggers)) return after.draft;
    const hadAttention = before.triggers === after.triggers || hasAttention(before.triggers);
    const previousActions = hadAttention ? new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(before.draft))
        .flatMap(block => block.kind === 'action' ? [[block.id, block.actionId] as const] : [])) : undefined;
    let draft = after.draft;
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(after.draft))) {
        if (block.kind !== 'action') continue;
        const requestKind = block.actionId === SESSION_PERMISSION_RESPOND_ACTION_ID_V1 ? 'permission'
            : block.actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 ? 'user_action' : undefined;
        if (!requestKind || previousActions?.get(block.id) === block.actionId) continue;
        const matchesRequestKind: WorkflowCondition = { kind: 'compare', operator: 'eq',
            left: workflowSessionAttentionFieldV1('requestKind'), right: { kind: 'literal', value: requestKind } };
        const currentCondition = block.onlyWhen;
        const hasKindCondition = currentCondition !== undefined
            && (sameStrictJsonValue(currentCondition, matchesRequestKind)
                || (currentCondition.kind === 'all' && sameStrictJsonValue(currentCondition.conditions[0], matchesRequestKind)));
        draft = updateWorkflowBlock(draft, block.id, () => ({
            ...block,
            input: {
                sessionId: workflowSessionAttentionFieldV1('sourceSessionId'),
                turnId: workflowSessionAttentionFieldV1('sourceTurnId'),
                requestId: workflowSessionAttentionFieldV1('requestId'),
                ...block.input,
            },
            onlyWhen: currentCondition === undefined ? matchesRequestKind : hasKindCondition ? currentCondition
                : { kind: 'all', conditions: [matchesRequestKind, currentCondition] },
        }));
    }
    return draft;
}
