import { describe, expect, it } from 'vitest';
import { selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { Tx } from '@/storage/inTx';
import { readDeploymentReviewedSetupHttpPurpose } from './deploymentReviewedChildAuthorization';

function createLinkBinding(actionId: 'deployments.targets.link' | 'deployments.deploy' = DEPLOYMENT_TARGET_LINK_ACTION_ID_V1): ExternalActionExecutionAuthorizationBindingV1 {
    return {
        v: 1,
        requestId: 'req-create-child',
        accountId: 'account-1',
        custodianAccountId: 'account-1',
        serverIdentityId: 'home-1',
        machineId: 'machine-1',
        installationId: 'install-1',
        admittedMachineRole: 'manage',
        actionId,
        target: { kind: 'machine', machineId: 'machine-1' },
        authentication: { kind: 'account' },
        environmentId: 'env-1',
        deploymentLinkAdmission: {
            environmentId: 'env-1',
            owner: { kind: 'account', accountId: 'account-1' },
            expectedRevision: 1,
            requestKey: 'create-cf',
        },
        deploymentReviewedChildPlan: selectDeploymentReviewedChildPlanV1({ actionId }),
    } as unknown as ExternalActionExecutionAuthorizationBindingV1;
}

function createTxStub(): Tx {
    return {
        deploymentEnvironment: {
            findFirst: async ({ where }: { where: { id?: string; contentArtifactId?: string } }) => {
                if (where.id === 'env-1' && (!where.contentArtifactId || where.contentArtifactId === 'env-content-1')) {
                    return { id: 'env-1', contentArtifactId: 'env-content-1' };
                }
                return null;
            },
        },
        deploymentTargetLink: {
            findFirst: async () => null,
        },
    } as unknown as Tx;
}

describe('readDeploymentReviewedSetupHttpPurpose (runtime target create child)', () => {
    const isHttpOperation = (actionId: string) => actionId === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1;
    const readArtifactId = (path: string) => {
        const match = /^\/v1\/artifacts\/([^/?#]+)$/u.exec(path);
        return match ? decodeURIComponent(match[1]!) : null;
    };

    it.each([
        'happier.deploy.cloudflare/actions/workers-create',
        'happier.deploy.cloudflare/actions/pages-create',
    ])('admits admitted-Environment reads for %s under deployments.targets.link and refuses out-of-scope requests', async childActionId => {
        const tx = createTxStub();
        const binding = createLinkBinding(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1);
        const reviewedChild = { actionId: childActionId, role: 'create', inputDigest: 'digest-1' };

        const envPath = '/v1/deployments/environments/env-1?serverId=home-1';
        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            binding,
            childActionId,
            {
                method: 'GET',
                path: envPath,
                routeInput: { serverId: 'home-1', environmentId: 'env-1' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(envPath),
        )).resolves.toBe(true);

        const contentPath = '/v1/artifacts/env-content-1';
        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            binding,
            childActionId,
            {
                method: 'GET',
                path: contentPath,
                routeInput: { id: 'env-content-1' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(contentPath),
        )).resolves.toBe(true);

        // Out-of-scope reads and writes must fail closed.
        const foreignEnvPath = '/v1/deployments/environments/env-other?serverId=home-1';
        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            binding,
            childActionId,
            {
                method: 'GET',
                path: foreignEnvPath,
                routeInput: { serverId: 'home-1', environmentId: 'env-other' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(foreignEnvPath),
        )).resolves.toBe(false);

        const linkArtifactPath = '/v1/artifacts/other-link-artifact';
        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            binding,
            childActionId,
            {
                method: 'GET',
                path: linkArtifactPath,
                routeInput: { id: 'other-link-artifact' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(linkArtifactPath),
        )).resolves.toBe(false);

        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            binding,
            childActionId,
            {
                method: 'POST',
                path: envPath,
                body: { serverId: 'home-1' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(envPath),
        )).resolves.toBe(false);

        await expect(readDeploymentReviewedSetupHttpPurpose(
            tx,
            createLinkBinding('deployments.deploy'),
            childActionId,
            {
                method: 'GET',
                path: envPath,
                routeInput: { serverId: 'home-1', environmentId: 'env-1' },
                reviewedChild,
            },
            isHttpOperation,
            () => readArtifactId(envPath),
        )).resolves.toBe(false);
    });
});
