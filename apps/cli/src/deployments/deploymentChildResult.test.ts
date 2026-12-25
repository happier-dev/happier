import { expect, it } from 'vitest';
import { readDeploymentChildResult } from './deploymentChild';
import { readFiniteActionOutcome, finiteActionExitCode } from '@/cli/actions/finiteOutcome';
import { normalizeCliActionThrownError } from '@/cli/commands/session/shared/normalizeActionExecuteResult';

const pending = { ok: true, environmentId: 'environment', revision: 3,
    kind: 'pending', actionOperationId: 'operation' };

it('refuses pending storage acceptance as a native child receipt while preserving real child receipts and failures', () => {
    expect(readDeploymentChildResult(pending)).toMatchObject({ ok: false,
        errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output',
        details: { requiredFact: 'deploymentActionResult' } });
    for (const state of ['queued', 'running', 'succeeded']) {
        const receipt = { ok: true, environmentId: 'environment', revision: 3,
            deploymentId: 'receipt', deploymentRevision: 2, state };
        expect(readDeploymentChildResult(receipt)).toEqual(receipt);
    }
    const failure = { ok: false, error: 'deployment_access_denied' };
    expect(readDeploymentChildResult(failure)).toMatchObject({ ...failure, errorCode: failure.error, details: failure });
    const quota = { ok: false, error: 'quota_exceeded', budget: 'document', limitBytes: 1, usedBytes: 2 };
    expect(readDeploymentChildResult(quota)).toMatchObject({ ok: false, error: 'quota_exceeded',
        errorCode: 'quota_exceeded', details: quota });
    const projected = readDeploymentChildResult(quota);
    expect(readDeploymentChildResult(projected)).toEqual(projected);
});

it('keeps pending admission out of finite CLI success without inventing a receipt', async () => {
    try {
        await readFiniteActionOutcome({ actionId: 'deployments.deploy', input: {}, result: pending });
        throw new Error('Pending cannot be a finite success');
    } catch (error) {
        expect(normalizeCliActionThrownError(error)).toMatchObject({ unexpected: false,
            failure: { errorCode: 'outcome_unknown', details: pending } });
        expect(finiteActionExitCode('outcome_unknown')).toBe(5);
    }
});
