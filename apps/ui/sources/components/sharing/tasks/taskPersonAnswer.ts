import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { InternalTaskMutationOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type { DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';

type NoteFailure = Exclude<DiscussionClientOutcome<unknown>, { kind: 'succeeded' }>;
export type PersonTaskAnswer = InternalTaskMutationOutput | ActionExecuteFailure | NoteFailure;

type Change = 'take' | 'not_now';
type Answer = { kind: 'take'; line?: string; work?: { target?: PersistedBackendTargetRefV2 } }
    | { kind: 'not_now'; line?: string };

export function createTaskPersonAnswer(ports: Readonly<{
    localId(): string;
    post(line: string, localId: string): Promise<NoteFailure | null>;
    set(change: Change): Promise<InternalTaskMutationOutput | ActionExecuteFailure>;
    open(target: PersistedBackendTargetRefV2 | undefined): Promise<void>;
}>, idsByLine = new Map<string, string>()) {
    let pending: Promise<PersonTaskAnswer> | null = null;
    let applied: InternalTaskMutationOutput | null = null;

    return (answer: Answer): Promise<PersonTaskAnswer> => {
        if (pending) return pending;
        if (applied) return Promise.resolve(applied);
        const run = async (): Promise<PersonTaskAnswer> => {
            const line = answer.line?.trim();
            if (line) {
                const localId = idsByLine.get(line) ?? ports.localId();
                idsByLine.set(line, localId);
                const failure = await ports.post(line, localId);
                if (failure) return failure;
            }
            const change = await ports.set(answer.kind);
            if ('status' in change && change.status === 'applied') {
                applied = change;
                if (answer.kind === 'take' && answer.work) await ports.open(answer.work.target);
            }
            return change;
        };
        pending = run().finally(() => { pending = null; });
        return pending;
    };
}
