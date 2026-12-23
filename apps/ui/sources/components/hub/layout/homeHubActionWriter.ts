import type { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { HomeHubLayoutIntent } from '@happier-dev/protocol/home';
import { HomeHubLayoutResultSchema } from '@happier-dev/protocol/actions/specs/homeHub';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkBoardArtifactRevisionV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { classifyWidgetDefinitionCommandResult } from '@/components/widgets/definitions/widgetDefinitionCommands';
import { resumeActionExecutionResult, type ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';

/** The mounted queue's Action adapter; the existing Artifact owner still commits every intent. */
export async function executeHomeHubLayoutIntent(input: Readonly<{
    intent: HomeHubLayoutIntent;
    scope: Readonly<{ serverId: string; accountId: string }>;
    execute: ReturnType<typeof createActionExecutor>['execute'];
    signal?: AbortSignal;
    onRevision?: (revision: WorkBoardArtifactRevisionV1) => void;
    onApprovalPending(registration: ActionApprovalContinuation): void;
}>) {
    const context = {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: input.scope.serverId, expectedAccountId: input.scope.accountId,
        signal: input.signal,
    } as const;
    // Widget-specific edits use their shared Actions, including the group save's child input admission.
    const intent = input.intent;
    const actionId = intent.kind === 'widget_size' ? 'widgets.item.size.set'
        : intent.kind === 'remove' ? 'widgets.item.remove'
        : intent.kind === 'network' ? 'widgets.item.network.set'
        : intent.kind === 'group_inputs' ? 'widgets.group.inputs.set' : 'home.hub.layout.update';
    const ref = (instanceId: string) => ({ surface: { ...input.scope, owner: { kind: 'home' } }, instanceId });
    const actionInput = intent.kind === 'widget_size' ? { ref: ref(intent.instanceId), size: intent.size }
        : intent.kind === 'remove' ? { ref: ref(intent.instanceId) }
        : intent.kind === 'network' ? { ref: ref(intent.instanceId), network: intent.network }
        : intent.kind === 'group_inputs' ? { ref: ref(intent.instanceId), bindings: intent.bindings } : { intent };
    const result = await resumeActionExecutionResult({
        result: await input.execute(actionId, actionInput, context), actionId, actionInput,
        scope: input.scope, signal: input.signal, onApprovalPending: input.onApprovalPending,
    });
    if (actionId !== 'home.hub.layout.update') {
        const outcome = classifyWidgetDefinitionCommandResult(actionId, result);
        if (outcome.kind === 'refused') throw Object.assign(new Error(result.ok ? outcome.errorCode : result.error), {
            code: outcome.errorCode, ...(outcome.details === undefined ? {} : { details: outcome.details }),
        });
        // The universal receipt acknowledges the edit without carrying a whole Home revision.
        return;
    }
    if (!result.ok) throw createActionExecuteFailureError(result);
    const value = HomeHubLayoutResultSchema.parse(result.result);
    if (value.artifactRevision) input.onRevision?.(value.artifactRevision);
    return value.layout;
}
