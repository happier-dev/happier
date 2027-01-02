import { describe, expect, it } from 'vitest';

import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { createBrowserAutomationDaemonService, type BrowserAutomationReviewEvidence } from '@/daemon/browser/automation/service';
import { readBrowserAutomationReviewInput } from '@/daemon/browser/automation/actions';
import { materializeWorkflowLocatorRepair } from './workflowLocatorRepair';

const occurrence = 'failed-save';
const locator = { kind: 'role', role: 'button', name: 'Keep filter' };
const source = { occurrence, definitionRef: 'repo:.happier/workflows/save.yml', leafId: 'save-filter',
    oldLocator: { kind: 'role', role: 'button', name: 'Save filter' }, digest: 'c'.repeat(64) };
const marker = { kind: 'locator_repair.v1' as const, runId: 'red-run', occurrences: [occurrence], targets: [source] };
const answer = { repairs: [{ occurrence, locator, reason: 'The button was renamed.', requestId: 'check-1' }] };
function reviewInput(proposedLocator: typeof locator, expect: { kind: 'count'; value: number } | { kind: 'visible' }) {
    return readBrowserAutomationReviewInput(BrowserAutomationActionRequestV1Schema.parse({
        v: 1, automationRequestId: 'check-1', browserSessionId: 'search-session', viewId: 'locator-repair-1',
        navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'search-agent' },
        actionKind: 'check', payload: { locator: proposedLocator, expect },
    }));
}
const check = {
    requestId: 'check-1',
    actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1,
    status: 'succeeded' as const,
    onCurrentNavigation: true as const,
    input: reviewInput(locator, { kind: 'count', value: 1 }),
    check: { met: true, expected: '1', observed: '1' },
} satisfies BrowserAutomationReviewEvidence;

describe('Workflow repair Session output', () => {
    it('uses the exact view in the fresh Session and retains the proved replacement', async () => {
        const result = await materializeWorkflowLocatorRepair({
            sessionId: 'search-session', marker, answer,
            read: async view => ({ actions: view.browserSessionId === 'search-session' && view.viewId === 'locator-repair-1' ? [check] : [] }),
        });
        expect(result).toEqual({ kind: 'locator_repair.v1', repairs: [
            { kind: 'verified', occurrence, locator, reason: 'The button was renamed.', source },
        ] });
    });

    it('retains a source refusal ahead of a current target and checks the current Browser view', async () => {
        const refusal = { kind: 'no_repair' as const, occurrence: 'unreadable', oldLocator: source.oldLocator,
            reason: 'source_refused' as const, errorCode: 'target_unavailable' };
        const views: string[] = [];
        const result = await materializeWorkflowLocatorRepair({
            sessionId: 'search-session',
            marker: { ...marker, occurrences: [refusal.occurrence, occurrence], refusals: [refusal] },
            answer: { repairs: [{ ...answer.repairs[0], occurrence: refusal.occurrence }, ...answer.repairs] },
            read: async ({ viewId }) => {
                views.push(viewId);
                return { actions: viewId === 'locator-repair-1' ? [check] : [] };
            },
        });
        expect(views).toEqual(['locator-repair-1']);
        expect(result.repairs).toEqual([refusal,
            { kind: 'verified', occurrence, locator, reason: 'The button was renamed.', source },
        ]);
    });

    it('uses matching evidence only while the Browser view stays on that page', async () => {
        let generation = 1;
        const service = createBrowserAutomationDaemonService({ adapter: {
            adapterKind: 'chromiumSidecar',
            getNavigationGeneration: () => generation,
            execute: async () => ({ status: 'succeeded', fidelity: 'cdp', trustedInput: true, resultSummary: { check: check.check } }),
        } });
        const input = {
            sessionId: 'search-session', marker, answer,
            read: async (view: { browserSessionId: string; viewId: string }) =>
                ({ actions: service.readReviewActions(view) }),
        };
        try {
            await expect(service.execute(BrowserAutomationActionRequestV1Schema.parse({
                v: 1, automationRequestId: 'check-1', browserSessionId: input.sessionId, viewId: 'locator-repair-1',
                navigationGeneration: generation, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'search-agent' },
                actionKind: 'check', payload: { locator, expect: { kind: 'count', value: 1 } },
            }), { callerSessionId: input.sessionId }, BROWSER_AUTOMATION_CHECK_ACTION_ID_V1))
                .resolves.toMatchObject({ status: 'succeeded', check: { met: true } });
            await expect(materializeWorkflowLocatorRepair(input)).resolves.toMatchObject({ repairs: [{ kind: 'verified' }] });
            generation += 1;
            await expect(materializeWorkflowLocatorRepair(input)).resolves.toMatchObject({
                repairs: [{ kind: 'no_repair', occurrence, reason: 'browser_proof_stale' }],
            });
        } finally {
            service.dispose();
        }
    });

    it.each([
        { said: { noRepair: 'Keep filter saves a filter. It exports nothing.' }, explanation: 'Keep filter saves a filter. It exports nothing.' },
        { said: { noRepair: true, reason: 'Keep filter saves a filter. It exports nothing.' }, explanation: 'Keep filter saves a filter. It exports nothing.' },
        { said: { noRepair: true }, explanation: undefined },
    ])('keeps a clear "nothing here does this job" as the answer: $said', async ({ said, explanation }) => {
        const result = await materializeWorkflowLocatorRepair({
            sessionId: 'search-session', marker, answer: { repairs: [{ occurrence, ...said }] },
        });
        expect(result).toEqual({ kind: 'locator_repair.v1', repairs: [
            { kind: 'no_repair', occurrence, reason: 'no_replacement', ...(explanation === undefined ? {} : { explanation }) },
        ] });
    });

    it.each([
        { ...check, requestId: 'other-request' },
        { ...check, input: reviewInput(source.oldLocator, { kind: 'count', value: 1 }) },
        { ...check, status: 'failed' as const },
        { ...check, check: { ...check.check, met: false, observed: '2' } },
        { ...check, input: reviewInput(locator, { kind: 'visible' }) },
    ])('stores a refusal when the exact one-match proof is unavailable', async other => {
        const result = await materializeWorkflowLocatorRepair({
            sessionId: 'search-session', marker, answer,
            read: async () => ({ actions: [other] }),
        });
        expect(result).toEqual({ kind: 'locator_repair.v1', repairs: [
            { kind: 'no_repair', occurrence, reason: 'browser_proof_unavailable' },
        ] });
    });
});
