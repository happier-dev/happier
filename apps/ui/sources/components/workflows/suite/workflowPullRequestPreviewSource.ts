import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import {
    collectWorkflowPullRequestTests,
    projectWorkflowPullRequestReport,
    type WorkflowPullRequestRecordV1,
    type WorkflowPullRequestReportV1,
} from '@happier-dev/protocol/workflows/workflowPullRequestReportV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunDetailActions, type WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { readWorkflowRunFile } from '@/sync/ops/actions/readWorkflowRunFile';

import { projectWorkflowInvocationStructure } from '../run/workflowInvocationStructure';
import { readWorkflowTestFilmParts, readWorkflowTestFilmPlace, readWorkflowTestFilmSteps, type WorkflowTestFilm } from '../run/workflowTestFilm';

/** A finished Run as the comment reads it: everything but the choices, which the suite's page holds. */
export type PreviewedRun = Readonly<{
    report: (policy: WorkflowDefinitionV1['pullRequests'], link: string) => WorkflowPullRequestReportV1 | null;
    /** The record a test's film stands at; the Run itself for a test's own Run. */
    filmRecordId: (recordId: string | undefined) => string | null;
    /** The moment a posted picture is taken from: where the test broke, or the film's end. */
    pictureAtMs: (recordId: string, film: Extract<WorkflowTestFilm, { status: 'kept' }>) => number;
}>;

/** Only reads: nothing is uploaded, posted or stored for a preview. */
export type WorkflowPullRequestPreviewSource = Readonly<{
    runId: string;
    lifetime: ServerAccountScopeLifetime;
    readRun: (signal: AbortSignal) => Promise<PreviewedRun>;
    readFilm: (recordId: string, signal: AbortSignal) => Promise<WorkflowTestFilm | null>;
    readFile: (reference: BinaryBlobReferenceV1, signal: AbortSignal) => Promise<Uint8Array>;
}>;

export function createWorkflowPullRequestPreviewSource(input: Readonly<{
    runId: string;
    lifetime: ServerAccountScopeLifetime;
    actions?: Pick<WorkflowRunDetailActions, 'getRun' | 'listInvocations' | 'getInvocation'>;
    readFile?: WorkflowPullRequestPreviewSource['readFile'];
}>): WorkflowPullRequestPreviewSource {
    const { lifetime, runId } = input;
    const actions = input.actions ?? createWorkflowRunDetailActions({ accountLifetime: lifetime });
    return {
        runId, lifetime,
        readRun: async (signal) => {
            const [detail, history] = await Promise.all([actions.getRun(runId, signal), readHistory(actions, runId, signal)]);
            return projectPreviewedRun(detail, history);
        },
        readFilm: async (invocationId, signal) => (await actions.getInvocation({ runId, invocationId }, signal)).film ?? null,
        readFile: input.readFile ?? ((reference, signal) => readWorkflowRunFile({ scope: lifetime.scope, runId, reference, signal })),
    };
}

type History = Readonly<{ invocations: readonly WorkflowRunInvocationIndexV1[]; progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1> }>;

async function readHistory(actions: Pick<WorkflowRunDetailActions, 'listInvocations'>, runId: string, signal: AbortSignal): Promise<History> {
    const invocations: WorkflowRunInvocationIndexV1[] = [];
    const progressById = new Map<string, WorkflowProgressEnvelopeV1>();
    let cursor: string | undefined;
    do {
        const page = await actions.listInvocations({ runId, includeContent: true, ...(cursor === undefined ? {} : { cursor }) }, signal);
        invocations.push(...page.invocations);
        for (const { index, progress } of page.invocationDetails ?? []) progressById.set(index.id, progress);
        cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return { invocations: invocations.sort((left, right) => Number(left.sequence) - Number(right.sequence)), progressById };
}

function projectPreviewedRun(detail: Awaited<ReturnType<WorkflowRunDetailActions['getRun']>>, { invocations, progressById }: History): PreviewedRun {
    const { acceptedContext, definition, run } = detail;
    const purpose = definition.purpose ?? 'suite';
    const selection = 'testSelection' in acceptedContext ? acceptedContext.testSelection : undefined;
    const records = invocations.flatMap((index): WorkflowPullRequestRecordV1[] => {
        const progress = progressById.get(index.id);
        return progress === undefined ? [] : [{
            recordId: index.id, blockId: progress.invocationPath.blockId, path: progress.invocationPath, lifecycle: index.lifecycle,
            ...(progress.blockKind === undefined ? {} : { blockKind: progress.blockKind }),
            ...(progress.logicalInvocationRecordId === undefined ? {} : { logicalInvocationRecordId: progress.logicalInvocationRecordId }),
            ...(progress.reason === undefined ? {} : { reason: progress.reason.code }),
        }];
    });
    const tests = collectWorkflowPullRequestTests(records, definition);
    const structure = projectWorkflowInvocationStructure({ definition, invocations, progressByInvocationId: progressById,
        ...(acceptedContext.frozenChildren === undefined ? {} : { frozenChildren: acceptedContext.frozenChildren }), inputs: acceptedContext.inputs });
    return {
        report: (policy, link) => projectWorkflowPullRequestReport({
            state: run.state, name: acceptedContext.metadata?.title.trim() || (purpose === 'suite' ? 'Tests' : 'Test'), purpose, link, tests,
            ...(run.errorCode == null ? {} : { reason: run.errorCode }), ...(policy === undefined ? {} : { policy }),
            changedFilesIncomplete: selection?.changedFilesIncomplete === true,
            pendingPosted: selection?.tests.length !== 0,
        }),
        filmRecordId: (recordId) => recordId ?? invocations.find((row) => row.parentRecordId === null)?.id ?? null,
        pictureAtMs: (recordId, film) => {
            const place = readWorkflowTestFilmPlace({ definition, invocations, structure, selectedInvocationId: recordId });
            const parts = place === null ? [] : readWorkflowTestFilmParts(film, readWorkflowTestFilmSteps({ film, place, invocations, progressById }), invocations);
            const broke = parts.flatMap((part) => part.breakMs === null ? [] : [part.breakMs]);
            return broke.length > 0 ? Math.min(...broke) : Math.max(0, ...film.chapters.map((chapter) => chapter.endOffsetMs));
        },
    };
}
