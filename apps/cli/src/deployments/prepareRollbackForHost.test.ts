import { expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { prepareRollbackForHost } from './prepareRollbackForHost';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

it('overlaps readEnvironment and readReceipt concurrently before creating the rollback candidate', async () => {
    const environment = createDeploymentEnvironmentDetailV1();
    const retained = createDeploymentReceiptDetailV1();
    const envGate = deferred<void>();
    const receiptGate = deferred<void>();
    let inFlight = 0;
    let maxInFlight = 0;
    const createCandidate = vi.fn(async () => ({
        contentArtifactId: 'candidate-artifact',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    }));

    const promise = prepareRollbackForHost({
        input: {
            serverId: environment.environment.serverId,
            environmentId: environment.environment.id,
            deploymentId: retained.deployment.id,
        },
        context: {},
    }, {
        async readEnvironment() {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await envGate.promise;
            inFlight--;
            return environment;
        },
        async readReceipt() {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await receiptGate.promise;
            inFlight--;
            return retained;
        },
        createCandidate,
    });

    await vi.waitFor(() => expect(maxInFlight).toBe(2));
    receiptGate.resolve();
    envGate.resolve();
    const result = await promise;
    expect(result.environment.environment.id).toBe(environment.environment.id);
    expect(result.retained.deployment.id).toBe(retained.deployment.id);
    expect(result.input.contentArtifactId).toBe('candidate-artifact');
    expect(createCandidate).toHaveBeenCalledTimes(1);
});

it('preserves readEnvironment and missing runtimeTargetLinkId error precedence over a faster readReceipt rejection', async () => {
    const environment = createDeploymentEnvironmentDetailV1();
    const envGate = deferred<void>();
    const envError = Object.assign(new Error('environment_failed'), { code: 'deployment_unavailable' });

    const envFailurePromise = prepareRollbackForHost({
        input: {
            serverId: environment.environment.serverId,
            environmentId: environment.environment.id,
            deploymentId: 'dep-1',
        },
        context: {},
    }, {
        async readEnvironment() {
            await envGate.promise;
            throw envError;
        },
        async readReceipt() {
            throw Object.assign(new Error('receipt_failed_faster'), { code: 'deployment_conflict' });
        },
        async createCandidate() { throw new Error('must not create candidate'); },
    });
    envGate.resolve();
    await expect(envFailurePromise).rejects.toBe(envError);

    const missingLinkEnv = createDeploymentEnvironmentDetailV1({
        environment: { ...environment.environment, runtimeTargetLinkId: 'missing-link' },
    });
    const missingLinkGate = deferred<void>();
    const missingLinkPromise = prepareRollbackForHost({
        input: {
            serverId: missingLinkEnv.environment.serverId,
            environmentId: missingLinkEnv.environment.id,
            deploymentId: 'dep-1',
        },
        context: {},
    }, {
        async readEnvironment() {
            await missingLinkGate.promise;
            return missingLinkEnv;
        },
        async readReceipt() {
            throw Object.assign(new Error('receipt_failed_faster'), { code: 'deployment_conflict' });
        },
        async createCandidate() { throw new Error('must not create candidate'); },
    });
    missingLinkGate.resolve();
    await expect(missingLinkPromise).rejects.toMatchObject({
        code: 'deployment_unavailable',
    });
});
