import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExperimentStartWindowInput } from '@/components/experiments/ExperimentStartWindow';
import { EMPTY_EXPERIMENT_START_DRAFT } from '@/components/experiments/experimentStartDraft';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { useExperimentStartApprovalChoice } from './useExperimentStartApprovalChoice';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { Modal } = await import('@/modal');
afterEach(() => { standardCleanup(); vi.clearAllMocks(); });

const goal = { kind: 'measure', id: 'speed', name: 'Product page', mustStay: false, proof: 'self', measure: 'load', subject: 'product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1 } as const;
const paying = { kind: 'qualitative', id: 'paying', name: 'Paying with a card works', words: 'Paying with a card works', mustStay: true, proof: 'independent' } as const;
const inputs = { objective: 'Get the product page under 2 seconds', conditions: [goal, paying], measurement: './scripts/measure.sh', mode: 'keep_trying', goodEnough: goal, maxTries: 12, maxElapsedMs: 28_800_000, repeats: 5 };

function request(source: unknown) {
    return ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, actionId: 'workflow.run.start', summary: 'Start', requestedSurface: 'agent',
        actionArgs: { runId: '11111111-1111-4111-8111-111111111111', source, inputs }, createdBy: { surface: 'agent', sessionId: 'session' },
        executionOriginV1: { v: 1, actionId: 'workflow.run.start', requestId: 'request', authority: 'account_automation', surface: 'agent', serverId: 'home', accountId: 'account',
            caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } });
}

describe('choosing how an agent’s proposed experiment is tried', () => {
    it('answers the same Run request with the person’s choices, from the window’s Start', async () => {
        const answer = vi.fn();
        const approval = request({ kind: 'catalog', workflow: 'builtin:improve-through-experiments' });
        const hook = await renderHook(() => useExperimentStartApprovalChoice({ request: approval, answer }));
        await act(async () => { hook.getCurrent().choose(); });
        const shown = vi.mocked(Modal.show).mock.calls[0]?.[0]?.props as ExperimentStartWindowInput;
        expect(shown.draft).toMatchObject({ goodEnough: '2', unit: 'seconds', mustStay: ['Paying with a card works'], maxTries: '12', hours: 8 });
        expect(answer).not.toHaveBeenCalled();
        await act(async () => { await shown.onStart({ ...EMPTY_EXPERIMENT_START_DRAFT, ...shown.draft, goodEnough: '1.5', aim: '10', maxTries: '20' }); });
        expect(answer).toHaveBeenCalledTimes(1);
        const { narrowedInput } = answer.mock.calls[0]![0];
        expect(narrowedInput).toMatchObject({ runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' },
            inputs: { ...inputs, objective: 'Get the product page under 1.5 seconds', conditions: [{ ...goal, target: '1.5' }, paying], goodEnough: { ...goal, target: '1.5' }, maxTries: 20, aimFor: '10 times as good as today' } });
    });

    it('opens as the person left it when their answer was refused', async () => {
        const approval = request({ kind: 'catalog', workflow: 'builtin:improve-through-experiments' });
        // A refused answer leaves the request open.
        const hook = await renderHook(() => useExperimentStartApprovalChoice({ request: approval, answer: vi.fn() }));
        const openWindow = async () => {
            await act(async () => { hook.getCurrent().choose(); });
            return vi.mocked(Modal.show).mock.calls.at(-1)?.[0]?.props as ExperimentStartWindowInput;
        };
        const first = await openWindow();
        expect(first.problem ?? null).toBeNull();
        await act(async () => { await first.onStart({ ...EMPTY_EXPERIMENT_START_DRAFT, ...first.draft, goodEnough: '1.5', maxTries: '20' }); });
        const again = await openWindow();
        expect(again.draft).toMatchObject({ goodEnough: '1.5', maxTries: '20' });
        expect(again.problem).toBeTruthy();
    });

    it('leaves every other Workflow start as it is', async () => {
        const hook = await renderHook(() => useExperimentStartApprovalChoice({ request: request({ kind: 'catalog', workflow: 'builtin:keep-going' }), answer: vi.fn() }));
        expect(hook.getCurrent().proposal).toBeNull();
    });
});
