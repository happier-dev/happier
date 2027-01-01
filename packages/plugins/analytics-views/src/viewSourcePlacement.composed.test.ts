import { ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1, encodeAnalyticsViewArtifact, type SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it } from 'vitest';
import { ArtifactActionOutputSchemasV1 } from '../../../protocol/src/artifacts/artifactActionsV1.js';
import { createRegisteredWorkbenchFixture, sourceRefusalCode } from './databaseWorkbench.testkit.js';
import { plugin } from './manifest.js';
import { activateAccount } from './viewAuthoringRuntime.js';

it('routes a pinned View through both Account Actions and discloses only its admitted execution placement', async () => {
    const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const savedQuery = { ownerAccountId: 'query-owner', rowId: 'orders:3', revision: 3 } satisfies SavedDatabaseQueryRefV1;
    const shared = 'query-and-connection-viewer';
    const queryOnly = 'query-only-viewer';
    const newerQuery = { ...savedQuery, rowId: 'orders:4', revision: 4 };
    const workbench = await createRegisteredWorkbenchFixture([savedQuery, newerQuery], {
        queryViewers: [shared, queryOnly], connectionViewers: [shared],
    });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: { ...plugin, activateAccount } });
    const artifact = ArtifactActionOutputSchemasV1['artifact.get'].parse({
        artifact: {
            ...encodeAnalyticsViewArtifact({ title: 'Recent orders', source: { kind: 'database-query', savedQuery }, presentation: { kind: 'table' } }),
            artifactId, revision, ownerAccountId: savedQuery.ownerAccountId,
            access: 'view', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
        },
    });
    const unsupported = (): never => { throw new Error('Unexpected non-read Action service'); };
    function placement(accountId: string, pin?: typeof revision, surface: 'ui' | 'agent' = 'ui') {
        const execute = async (action: string | PluginContributionRef, input: JsonValue, options?: { signal?: AbortSignal }) => {
            if (action === 'artifact.get') {
                if (accountId === 'no-artifact-grant') throw new PluginError({ code: 'artifact_not_found' });
                expect(input).toEqual({ artifactId });
                return artifact;
            }
            if (typeof action === 'string') return unsupported();
            return workbench.invokeAccount(action, input, accountId, options?.signal);
        };
        return kit.invokeAction(ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1.localId, { artifactId, ...(pin ? { revision: pin } : {}) }, {
            accountScope: { serverId: 'home', accountId }, surface,
            ...(surface === 'agent' ? { sessionId: 'shared-reader-session', agentCaller: true } : {}),
            services: { actions: {
                execute: execute as ActionsService['execute'],
                observe: unsupported, executeAdmittedTargetedOperation: unsupported, observeAdmittedTargetedOperation: unsupported,
                executeWithExecutionOrigin: unsupported, executeAdmittedTargetedOperationWithExecutionOrigin: unsupported,
            } },
        });
    }
    try {
        await expect(placement(savedQuery.ownerAccountId)).resolves.toEqual({
            machineId: 'sqlite-machine', installationId: 'sqlite-installation',
        });
        await expect(placement(shared, revision, 'agent')).resolves.toBeNull();
        workbench.withdrawSharedQuery(savedQuery);
        await expect(placement(shared, revision, 'agent')).rejects.toMatchObject({ code: sourceRefusalCode });
        await expect(placement(queryOnly, revision)).rejects.toMatchObject({ code: sourceRefusalCode });
        await expect(placement('no-artifact-grant')).rejects.toMatchObject({ code: 'artifact_not_found' });
        await expect(placement(savedQuery.ownerAccountId, { ...revision, bodyVersion: 1 })).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(workbench.readSecretsFor).toEqual([]);
    } finally {
        await Promise.all([kit.dispose(), workbench.dispose()]);
    }
});
