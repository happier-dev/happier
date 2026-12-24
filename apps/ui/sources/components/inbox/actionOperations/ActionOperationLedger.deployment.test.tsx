import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { ActionOperationRows } = await import('./ActionOperationLedger');

afterEach(async () => {
    standardCleanup();
    await account.reset();
    rpc.reset();
});

it('says which app and Environment a deployment row is about', async () => {
    const serverIdentityId = 'srv_deployment_row_name';
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'shop-production', serverId: serverIdentityId, projectSourceId: 'shop-source' });
    const { serverId } = await account.restore({ serverIdentityId, machines: [], httpAnswers: {
        '/v1/deployments/environments': { body: { ok: true, items: [environment], nextCursor: null } },
    } });
    const accountId = storage.getState().settingsScope!.accountId;
    account.home.answer(serverId, '/v1/projects/sources/shop-source', { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true,
        source: { id: 'shop-source', revision: 1, name: 'Storefront', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } }) });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const writer = await captureLazyActionAccountContext(serverId);
    try {
        await writer.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Live shop' }, body: '{}' });
    } finally { writer.dispose(); }
    const snapshot = ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId: 'deploy-shop', revision: 1, actionId: 'deployments.deploy', state: 'failed',
        scope: { accountId, machineId: 'machine' }, title: 'Deploy environment', createdAt: 1, startedAt: 1, settledAt: 2,
        cancellation: 'unsupported', error: { errorCode: 'internal_error', error: 'It broke' },
        domainRef: { kind: 'deployment', serverId: serverIdentityId, environmentId: environment.id, deploymentId: 'first' },
    });
    for (const presentation of ['inbox', 'activity'] as const) {
        const screen = await renderScreen(<ActionOperationRows presentation={presentation} onOpenOperation={() => {}} operations={[{
            serverId, snapshot, observation: 'available', isUnavailableProjection: false }]} />);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(joinHappierFacts('Storefront', 'Live shop')));
        } finally { await screen.unmount(); }
    }
});
