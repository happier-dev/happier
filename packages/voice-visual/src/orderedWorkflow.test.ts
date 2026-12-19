import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { VoiceVisualReviewedSubmitOperands } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { expect, it, vi } from 'vitest';
import { executeVoiceCodeModeOperation, prepareReviewedSubmit } from './orderedWorkflow.js';

it('preserves the reviewed field for the host and provides a schema-valid Browser click payload', async () => {
    const locator = 'role=button[name="Send"]';
    const proposal = { locator, field: { locator: '#recipient', value: 'reviewed@example.test' } };
    const refusal = { permitsNextEffect: false, result: { ok: false, errorCode: 'browser_reviewed_value_changed' } };
    const requestContext = {
        v: 1, automationRequestId: 'click-request', browserSessionId: 'browser', viewId: 'view',
        navigationGeneration: 1, actionKind: 'click', requestedBy: 'agent',
        requesterRef: { kind: 'account', id: 'requester' }, timeoutMs: 1000,
    } as const;
    const execute = vi.fn(async ({ payload }: VoiceVisualReviewedSubmitOperands) => {
        expect(BrowserAutomationActionRequestV1Schema.parse({ ...requestContext, payload }))
            .toEqual({ ...requestContext, payload: { locator } });
        return refusal;
    });
    const prepared = prepareReviewedSubmit(proposal, execute);
    expect(execute).not.toHaveBeenCalled();
    proposal.field.value = 'changed@example.test';
    proposal.locator = 'different-form';
    await expect(prepared.run()).resolves.toBe(refusal);
    expect(execute.mock.calls).toEqual([[
        { payload: { locator }, reviewedClick: { field: { locator: '#recipient', value: 'reviewed@example.test' } } },
    ]]);
    expect(prepared.readOnly).toBe(false);
});

it('uses the admitted Code Mode broker and preserves its typed refusal', async () => {
    const refusal = { ok: false, errorCode: 'session_unavailable' } as const;
    const broker = vi.fn(async () => refusal);
    const signal = new AbortController().signal;
    const input = { tool: 'Session tool', args: {} };
    await expect(executeVoiceCodeModeOperation({ operation: 'call', input }, broker, signal)).resolves.toBe(refusal);
    expect(broker).toHaveBeenCalledWith('call', input, signal);
    await expect(executeVoiceCodeModeOperation({ operation: 'eval', input }, broker, signal))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(broker).toHaveBeenCalledOnce();
});
