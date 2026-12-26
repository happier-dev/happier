import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { createActionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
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

it('names failed backup and restore and successful verify, then clears the answered backup from Needs you', async () => {
    const serverIdentityId = 'srv_deployment_row_name';
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'shop-production', serverId: serverIdentityId, projectSourceId: 'shop-source' });
    let removed = false;
    const { serverId } = await account.restore({ serverIdentityId, machines: [], httpAnswers: {
        '/v1/deployments/environments': { select: (_body, request) => ({ body: {
            ok: true,
            items: removed
                ? (new URL(request.url).searchParams.get('includeDeleted') === 'true' ? [{ ...environment, deletedAtMs: 10 }] : [])
                : [environment],
            nextCursor: null,
        } }) },
        [`/v1/deployments/environments/${environment.id}`]: { select: () => ({ body: {
            ok: true, environment: removed ? { ...environment, deletedAtMs: 10 } : environment, targetLinks: [],
        } }) },
    } });
    const accountId = storage.getState().settingsScope!.accountId;
    account.home.answer(serverId, '/v1/projects/sources/shop-source', { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true,
        source: { id: 'shop-source', revision: 1, name: 'Storefront', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } }) });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const writer = await captureLazyActionAccountContext(serverId);
    try {
        await writer.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Live shop' },
            body: JSON.stringify({ ...createDeploymentEnvironmentDetailV1().content, name: 'Live shop' }) });
    } finally { writer.dispose(); }
    // Daemon list projections captured from backupFailure.test.ts, qualified for this test's Home and Account.
    const scope = { accountId, machineId: 'machine' };
    const address = { serverId: serverIdentityId, environmentId: environment.id };
    const earlyRef = { kind: 'deploymentEnvironment', ...address };
    const snapshot = (operation: Record<string, unknown>) =>
        ActionOperationSnapshotV1Schema.parse({ version: 1, revision: 4, scope, ...operation });
    const backup = snapshot({ operationId: 'operation-1', actionId: 'deployments.backups.run', state: 'failed',
        title: 'Back up deployment', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'unsupported',
        error: { errorCode: 'backup_source_not_running', error: 'backup_source_not_running' }, domainRef: earlyRef });
    const restore = snapshot({ operationId: 'operation-2', actionId: 'deployments.backups.restore', state: 'failed',
        title: 'Restore deployment backup', createdAt: 4, startedAt: 4, settledAt: 5, cancellation: 'supported',
        error: { errorCode: 'action_failed', error: 'action_failed' }, domainRef: earlyRef });
    const retry = snapshot({ operationId: 'operation-3', actionId: 'deployments.backups.run', state: 'succeeded',
        title: 'Back up deployment', revision: 5, createdAt: 6, startedAt: 6, settledAt: 7, cancellation: 'unsupported',
        domainRef: { kind: 'deployment', ...address, deploymentId: 'serving-deployment' } });
    const verify = snapshot({ operationId: 'operation-4', actionId: 'deployments.backups.verify', state: 'succeeded',
        title: 'Verify deployment backup', createdAt: 8, startedAt: 8, settledAt: 9, cancellation: 'unsupported', domainRef: earlyRef });
    const operations = createActionOperationStore();
    const selectors = createActionOperationSelectors();
    const inbox = () => selectors.selectInbox(operations.getSnapshot()).map(entry => entry.operation);
    operations.mergeSnapshots({ serverId, snapshots: [backup, restore, verify] });
    expect(inbox().map(row => row.snapshot.operationId)).toEqual([restore.operationId, backup.operationId]);

    for (const [presentation, rows] of [
        ['inbox', inbox()],
        ['activity', selectors.selectAll(operations.getSnapshot())],
    ] as const) {
        for (const operation of rows) {
            const screen = await renderScreen(<ActionOperationRows presentation={presentation} onOpenOperation={() => {}}
                operations={[operation]} />);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(joinHappierFacts('Storefront', 'Live shop')));
            } finally { await screen.unmount(); }
        }
    }
    operations.mergeSnapshots({ serverId, snapshots: [retry] });
    expect(inbox().map(row => row.snapshot.operationId)).toEqual([restore.operationId]);

    removed = true;
    const reopened = await renderScreen(<ActionOperationRows presentation="inbox" onOpenOperation={() => {}}
        operations={inbox()} />);
    try {
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(joinHappierFacts('Storefront', 'Live shop')));
    } finally { await reopened.unmount(); }
});
