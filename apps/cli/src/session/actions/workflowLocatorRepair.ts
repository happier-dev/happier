import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserCheckPayloadV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    projectWorkflowLocatorRepairSourceV1, WorkflowLocatorRepairAnswerV1Schema, workflowLocatorRepairViewIdV1,
    type WorkflowLocatorRepairResultV1, type WorkflowLocatorRepairStepV1,
} from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import type { ReadReviewTryItViewFacts } from '@/daemon/workflows/reviewTryItReport';

/** Only the local Browser owner supplies the exact count; the Session only supplies the address. */
export async function materializeWorkflowLocatorRepair(input: Readonly<{
    sessionId: string;
    marker: WorkflowLocatorRepairStepV1;
    answer: unknown;
    read?: (view: Parameters<ReadReviewTryItViewFacts>[0]) => Promise<Pick<Awaited<ReturnType<ReadReviewTryItViewFacts>>, 'actions'>>;
}>): Promise<WorkflowLocatorRepairResultV1> {
    const model = readRecord(input.answer);
    const answers: readonly unknown[] = Array.isArray(model.repairs) ? model.repairs : [];
    const targets = new Map(input.marker.targets.map((source, ordinal) => [source.occurrence, { source, ordinal }]));
    const refusals = new Map(input.marker.refusals?.map(refusal => [refusal.occurrence, refusal]));
    const repairs = await Promise.all(input.marker.occurrences.map(async (occurrence): Promise<WorkflowLocatorRepairResultV1['repairs'][number]> => {
        const refusal = refusals.get(occurrence);
        if (refusal) return refusal;
        const matches = answers.filter(answer => readRecord(answer).occurrence === occurrence);
        const answer = WorkflowLocatorRepairAnswerV1Schema.safeParse(matches.length === 1 ? matches[0] : undefined);
        if (!answer.success) return { kind: 'no_repair', occurrence, reason: 'no_answer' };
        const proposed = answer.data;
        if ('noRepair' in proposed) {
            const explanation = proposed.noRepair === true ? proposed.reason : proposed.noRepair;
            return { kind: 'no_repair', occurrence, reason: 'no_replacement', ...(explanation === undefined ? {} : { explanation }) };
        }
        const target = targets.get(occurrence);
        if (!target || sameStrictJsonValue(target.source.oldLocator, proposed.locator)) {
            return { kind: 'no_repair', occurrence, reason: 'browser_proof_unavailable' };
        }
        const facts = await input.read?.({
            browserSessionId: input.sessionId, viewId: workflowLocatorRepairViewIdV1(target.ordinal),
        });
        const matching = facts?.actions.filter(action => action.requestId === proposed.requestId) ?? [];
        const proof = matching.length === 1 ? matching[0] : undefined;
        const request = BrowserCheckPayloadV1Schema.safeParse(readRecord(proof?.input).payload);
        if (proof?.actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 || proof.status !== 'succeeded' || !proof.check?.met
            || !request.success || request.data.expect.kind !== 'count' || request.data.expect.value !== 1
            || !sameStrictJsonValue(request.data.locator, proposed.locator)) {
            return { kind: 'no_repair', occurrence, reason: 'browser_proof_unavailable' };
        }
        if (!proof.onCurrentNavigation) return { kind: 'no_repair', occurrence, reason: 'browser_proof_stale' };
        return { kind: 'verified', occurrence, locator: proposed.locator, reason: proposed.reason,
            source: projectWorkflowLocatorRepairSourceV1(target.source) };
    }));
    return { kind: 'locator_repair.v1', repairs };
}
