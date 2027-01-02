import type { WorkflowInvocationFilmV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';

import type { WorkflowSuiteRunFixture } from './workflowSuiteRunFixtures';

export const SUITE_RUN_LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

/** A film of a test that broke at 2.4 s. */
export const KEPT_TEST_FILM: Extract<WorkflowInvocationFilmV1, { status: 'kept' }> = {
    status: 'kept', download: { blobId: 'test-film', mime: 'video/mp4', sizeBytes: 1, sha256: '0'.repeat(64) },
    chapters: [{ v: 1, chapterId: 'chapter-0', actionId: 'browser.automation.click', actionKind: 'click', startOffsetMs: 1_200, endOffsetMs: 2_400,
        status: 'failed', requesterClass: 'agent', diagnosticsRefs: [] }],
};

/** The Home's answers about one finished suite Run: the Run, its records in pages of 4, and the film of each test. */
export function answerWorkflowSuiteRunReads(suite: WorkflowSuiteRunFixture, input: Readonly<{
    title: string;
    film: (invocationId: string) => WorkflowInvocationFilmV1 | undefined;
    /** A pull request whose files touch no test: the Run was accepted with an empty selection. */
    noneSelected?: boolean;
}>): Pick<WorkflowRunDetailActions, 'getRun' | 'listInvocations' | 'getInvocation'> {
    const { definition, frozenChildren, invocations, progressById, run } = suite;
    return {
        getRun: async () => ({ run, definition, authoredDefinition: definition, checkpoint: null,
            acceptedContext: { inputs: {}, frozenChildren, metadata: { title: input.title }, ...(input.noneSelected ? { testSelection: { tests: [] } } : {}) } }) as unknown as Awaited<ReturnType<WorkflowRunDetailActions['getRun']>>,
        listInvocations: async ({ cursor }) => {
            const from = Number(cursor ?? 0);
            const page = invocations.slice(from, from + 4);
            return { invocations: page, parentRevision: run.revision, nextCursor: from + 4 < invocations.length ? String(from + 4) : null,
                invocationDetails: page.map((index) => ({ index, progress: progressById.get(index.id)!, parentRevision: run.revision })),
            } as unknown as Awaited<ReturnType<WorkflowRunDetailActions['listInvocations']>>;
        },
        getInvocation: async ({ invocationId }) => ({ film: input.film(invocationId) }) as unknown as Awaited<ReturnType<WorkflowRunDetailActions['getInvocation']>>,
    };
}
