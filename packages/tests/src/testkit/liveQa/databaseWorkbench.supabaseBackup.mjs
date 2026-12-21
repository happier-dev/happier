import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Capture and verify one selected Supabase Link with a seeded project-owned
 * object in the provider's extensions schema. The caller owns the Free project
 * and binds its writer on a disposable Environment. */
export async function replaySupabaseBackup({ resources, placement, action, environment, saveSecret, bind, writer, restore }) {
    const { home, homeId: serverId, accountId, signed, installationId, testDir, browserStep } = resources;
    const { environmentId, projectSourceId, linkId: targetLinkId } = placement;
    const path = await mkdtemp(join(testDir, 'backup-repository-'));
    const address = { serverId, environmentId };
    let failed = false;
    try {
        const { source: password } = await saveSecret('Backup repository password', randomBytes(32).toString('base64url'));
        const binding = { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' };
        const configured = await action('deployments.backups.configure', {
            ...address, expectedRevision: (await environment()).environment.revision, intent: 'initializeAndSave',
            configuration: {
                configRevision: 1,
                destinationRef: { pluginId: 'happier.backup.destinations', localId: 'local' },
                occurrenceId: 'local',
                config: { path },
                credentialBindings: [binding],
                sources: [{ kind: 'dump', sourceId: targetLinkId, service: targetLinkId,
                    consistency: 'logical', managedTargetLinkId: targetLinkId }],
                ownership: { environmentId, prefix: '' },
                retention: { kind: 'keepEverything' },
            },
            backupBindings: [{ ...binding, source: password }],
        }, { change: true });
        assert.equal(configured.kind, 'configured');
        const activeTarget = async () => ({
            ...address, targetLinkId, machineId: signed.machineId, installationId,
            expectedRevision: (await environment()).environment.revision,
        });
        const readHistory = async () => action('deployments.backups.history', {
            ...await activeTarget(), configRevision: configured.configuration.configRevision,
        });
        const seen = new Set((await readHistory()).history.entries.map(({ operationId }) => operationId));
        await bind('write', (await saveSecret('Backup writer', writer)).source);

        await browserStep(async (page, open) => {
            const profile = page.waitForResponse(response => {
                const url = new URL(response.url());
                return response.ok() && url.origin === home && url.pathname === '/v1/account/profile';
            });
            await open('/deployments/' + encodeURIComponent(projectSourceId), {
                deploymentEnvironment: environmentId, deploymentService: targetLinkId,
            });
            assert.equal((await (await profile).json()).id, accountId);
            const prefix = 'project-deployments.database';
            const result = page.getByTestId(prefix + '.result');
            await page.getByTestId(prefix + '.run').click();
            await result.filter({ hasText: 'Backup complete' }).waitFor();

            const current = await readHistory();
            assert.equal(current.schemaVersion, 2);
            const capture = current.history.entries.find(entry => entry.action === 'backup' && !seen.has(entry.operationId));
            assert.ok(capture, 'Signed History includes the mounted Capture');
            assert.equal(capture.state, 'succeeded');
            assert.equal(capture.snapshotIds.length, 1);
            assert.ok(capture.excludedPostgresSchemas.some(item => item.name === 'extensions' && item.projectObjectCount >= 1));
            const exclusions = /extensions.*project object/;
            if (restore) {
                await restore({ page, resources, capture, exclusions, target: await activeTarget() });
                return;
            }
            const rowId = prefix + '.history.' + capture.operationId;
            const row = page.getByTestId(rowId);
            await row.getByText(exclusions).waitFor();
            await row.getByTestId(rowId + '.more').click();
            await page.getByTestId(rowId + '.repositoryCheck').click();
            await result.filter({ hasText: 'passed' }).waitFor();

            const verification = (await readHistory()).lastVerification;
            assert.equal(verification?.backupOperationId, capture.operationId);
            assert.equal(verification.snapshotId, capture.snapshotIds[0]);
            assert.equal(verification.level, 'repositoryCheck');
            assert.equal(verification.result, 'verified');
        });
        console.log(restore ? 'PASS Supabase selected Restore and typed refusal with native scope readback'
            : 'PASS Supabase scoped Capture and exact-snapshot Repository check');
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            await rm(path, { recursive: true });
        } catch (error) {
            if (!failed) throw error;
            console.error('Owned Supabase Backup repository retirement incomplete');
        }
    }
}
