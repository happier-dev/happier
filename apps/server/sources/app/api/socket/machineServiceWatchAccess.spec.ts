import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';

import { buildAccountChangeWakeUpdate } from '@/app/events/eventPayloadBuilders';
import { eventRouter } from '@/app/events/eventRouter';
import { createMachineServiceWatchAccess, readSharedBuildLogWatchEnvironmentId } from './machineServiceWatchAccess';

it('ends a shared platform build follow on a Link change or an unclassified artifact change', async () => {
    const accountId = 'platform-log-reader';
    const actionId = DEPLOYMENT_LOGS_READ_ACTION_ID_V1;
    const target = { kind: 'machine', machineId: 'controller' } as const;
    const root = {
        serverIdentityId: 'home', accountId, actionId, requestId: 'platform-build-follow', target,
        machineId: target.machineId, installationId: 'controller-installation', custodianAccountId: 'custodian',
        accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 0 },
        requestEnvelopeDigest: `sha256:${'0'.repeat(64)}`,
        deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, {
            serverId: 'home', environmentId: 'environment', deploymentId: 'platform-deployment', kind: 'build', tail: true,
        }),
    } satisfies ExternalActionExecutionAuthorizationBindingV1;
    const environmentId = readSharedBuildLogWatchEnvironmentId(root);
    expect(environmentId).toBe('environment');
    const access = createMachineServiceWatchAccess(new Server(), false);
    const end = vi.fn();
    const deliver = async (cursor: number, storedKind?: string) => {
        const entityId = `artifact-${cursor}`;
        const artifactKinds = storedKind === undefined ? undefined : [storedKind];
        await eventRouter.emitUpdate({
            userId: accountId,
            payload: buildAccountChangeWakeUpdate(cursor, entityId, { changeKinds: ['artifact'], entityIds: [entityId], artifactKinds }),
            recipientFilter: { type: 'account-stored-content-v3' },
            accountChangeFromCursor: cursor,
            accountChangeRows: [{ cursor, kind: 'artifact', entityId, changedAt: new Date(), hint: artifactKinds ? { artifactKinds } : null }],
        });
    };
    const release = access.open(root, end, environmentId);
    try {
        await deliver(1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
        expect(end).not.toHaveBeenCalled();
        await deliver(2, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        expect(end).toHaveBeenCalledTimes(1);
        const releaseReopened = access.open(root, end, environmentId);
        try {
            await deliver(3);
            expect(end).toHaveBeenCalledTimes(2);
        } finally {
            releaseReopened?.();
        }
    } finally {
        release?.();
    }
});
