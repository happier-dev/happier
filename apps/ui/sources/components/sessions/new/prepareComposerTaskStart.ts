import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskReadInputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { prepareSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import type { SessionAuthoringCheckoutCreationDraftV1 } from '@happier-dev/protocol/sessions/authoring/creationFieldsV1';
import { internalTaskAddressFromRefV1, TriageEntryRefV1Schema } from '@happier-dev/protocol/tasks/entryRefV1';

export async function prepareComposerTaskStartV1(input: Readonly<{
    entryRef: unknown;
    accountId: string;
    take?: unknown;
    checkoutCreation: SessionAuthoringCheckoutCreationDraftV1;
    execute: (actionId: 'tasks.internal.read', input: unknown) => Promise<ActionExecuteResult>;
}>) {
    const parsedRef = TriageEntryRefV1Schema.safeParse(input.entryRef);
    const address = parsedRef.success ? internalTaskAddressFromRefV1(parsedRef.data, input.accountId) : null;
    if (!address) return undefined;
    const readInput = InternalTaskReadInputSchema.parse({
        ...address,
        start: input.take ?? {},
    });
    const { automatic, baseRef } = input.checkoutCreation;
    const start = automatic !== true && baseRef
        ? { ...readInput.start, base: { kind: 'branch' as const, ref: baseRef } }
        : readInput.start;
    const read = await input.execute('tasks.internal.read', { ...readInput, start });
    if (!read.ok) throw createActionExecuteFailureError(read);
    const taskStart = InternalTaskReadOutputSchema.parse(read.result);
    return prepareSessionStartV1({
        taskStart: taskStart.status === 'plan_applied' ? { status: 'unavailable' } : taskStart,
        checkoutCreation: input.checkoutCreation,
    });
}
