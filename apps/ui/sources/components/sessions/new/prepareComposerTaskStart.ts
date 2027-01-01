import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskReadInputSchema, InternalTaskReadOutputSchema, type InternalTaskStartChoiceV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { prepareSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import type { SessionAuthoringCheckoutCreationDraftV1 } from '@happier-dev/protocol/sessions/authoring/creationFieldsV1';
import { internalTaskAddressFromRefV1, TriageEntryRefV1Schema } from '@happier-dev/protocol/tasks/entryRefV1';

export async function prepareComposerTaskStartV1(input: Readonly<{
    entryRef: unknown;
    accountId: string;
    take?: unknown;
    base?: Extract<InternalTaskStartChoiceV1, { kind: 'default' }>;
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
    const { baseRef, branchMode, displayName } = input.checkoutCreation;
    const chosenRef = branchMode === 'existing' ? displayName : baseRef;
    const base = input.base ?? (chosenRef === null ? undefined : { kind: 'branch' as const, ref: chosenRef });
    const start = base ? { ...readInput.start, base } : readInput.start;
    const read = await input.execute('tasks.internal.read', { ...readInput, start });
    if (!read.ok) throw createActionExecuteFailureError(read);
    const taskStart = InternalTaskReadOutputSchema.parse(read.result);
    const prepared = prepareSessionStartV1({
        taskStart: taskStart.status === 'plan_applied' ? { status: 'unavailable' } : taskStart,
        checkoutCreation: input.checkoutCreation,
    });
    if (prepared.ok && prepared.base?.source === 'composer' && branchMode === 'existing') {
        return { ...prepared, checkoutCreation: { ...prepared.checkoutCreation, baseRef: null, branchMode } };
    }
    return prepared;
}
