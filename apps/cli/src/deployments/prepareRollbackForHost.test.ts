import { expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { prepareRollbackForHost } from './prepareRollbackForHost';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { requireDeploymentSavedForEnvironment, runningDeploymentDigestForEnvironment } from './secrets/environmentSecretAnchor';
import { environmentSecretMarkFixture } from './secrets/machineSecretGrant.testkit';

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

it('rolls back to the deployment recorded with the secret value, and gives the new one this Environment\'s mark', async () => {
    const environment = createDeploymentEnvironmentDetailV1(), retained = createDeploymentReceiptDetailV1();
    // The digest covers the approved inputs, which the new candidate doesn't inherit.
    retained.content.ownServer = { approvedInputBasis: { v: 1, environmentId: environment.environment.id, environmentRevision: 1, targetLinkId: 'link', targetLinkRevision: 1,
        sourceIntent: retained.content.sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
        services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: retained.content.images } };
    const value = 'A'.repeat(43), own = environmentSecretMarkFixture(value, 'deployment');
    const rollback = async (runningDeployment: string | undefined, secretMark?: string) => {
        environment.content.secretAnchor = { value, ...(runningDeployment ? { runningDeployment } : {}) };
        const candidates: unknown[] = [];
        return prepareRollbackForHost({ input: { serverId: environment.environment.serverId, environmentId: environment.environment.id,
            deploymentId: retained.deployment.id }, context: {} }, {
            async readEnvironment() { return environment; },
            async readReceipt() { return { ...retained, content: { ...retained.content, ...(secretMark ? { secretMark } : {}) } }; },
            async createCandidate(_environment, content) {
                const created = DeploymentOwnServerContentV1Schema.parse(content);
                candidates.push(created.secretMark);
                // Every later use of the new deployment, a backup for example, asks this check.
                requireDeploymentSavedForEnvironment(environment.content.secretAnchor, created);
                return { contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
            },
        }).then(() => candidates, error => error.details?.requiredFact ?? error);
    };
    const recorded = runningDeploymentDigestForEnvironment(retained.content);
    expect(await rollback(recorded)).toEqual([own]);
    expect(await rollback(undefined, own)).toEqual([own]);
    expect(await rollback(undefined)).toBe('deploymentPreparedForEnvironment');
    expect(await rollback(recorded, environmentSecretMarkFixture('B'.repeat(43), 'deployment'))).toBe('deploymentPreparedForEnvironment');
});

it('prepares deployments.rollback for a currently active retained stored image release without requiring a repository SHA', async () => {
    const baseEnvironment = createDeploymentEnvironmentDetailV1();
    const stored = {
        kind: 'stored' as const,
        document: 'services:\n  app:\n    image: ghcr.io/acme/app:latest\n',
        contentRevision: 1,
        composeDigest: `sha256:${'a'.repeat(64)}`,
        profiles: [],
        services: ['app'],
    };
    const image = {
        service: 'app',
        platform: 'linux/amd64',
        configDigest: `sha256:${'b'.repeat(64)}`,
        manifestDigest: `sha256:${'c'.repeat(64)}`,
        registryReference: `ghcr.io/acme/app@sha256:${'c'.repeat(64)}`,
        requestedReference: 'ghcr.io/acme/app:latest',
    };
    const baseRetained = createDeploymentReceiptDetailV1();
    const retained = createDeploymentReceiptDetailV1({
        deployment: { ...baseRetained.deployment, id: 'active-image-release' },
        content: { ...baseRetained.content, sourceIntent: stored, images: [image], actor: { actorKind: 'person' as const, accountId: 'earlier-deployer' } },
    });
    const environment = createDeploymentEnvironmentDetailV1({
        targetLinks: baseEnvironment.targetLinks.map(entry => entry.targetLink.id === baseEnvironment.environment.runtimeTargetLinkId
            ? { ...entry, targetLink: { ...entry.targetLink, activeDeploymentId: retained.deployment.id } }
            : entry),
    });
    Object.assign(retained.content, { futureReceiptField: { revision: 2 } });
    const createCandidate = vi.fn(async (_env, _content) => ({
        contentArtifactId: 'candidate-artifact',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    }));

    const result = await prepareRollbackForHost({
        input: {
            serverId: environment.environment.serverId,
            environmentId: environment.environment.id,
            deploymentId: retained.deployment.id,
        },
        context: {},
    }, {
        async readEnvironment() { return environment; },
        async readReceipt() { return retained; },
        createCandidate,
    });

    expect(result.input.deploymentId).toBe(retained.deployment.id);
    expect(createCandidate).toHaveBeenCalledTimes(1);
    const candidateContent = createCandidate.mock.calls[0]![1];
    expect(candidateContent.sourceIntent).toEqual(stored);
    expect(candidateContent.images).toEqual([image]);
    // The deploy record takes its person from this rollback's own acceptance, never from the version it goes back to.
    expect(candidateContent.actor).toBeUndefined();
    expect(candidateContent).not.toHaveProperty('futureReceiptField');
});
