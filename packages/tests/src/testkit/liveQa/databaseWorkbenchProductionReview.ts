import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, type Page } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { deploymentBackupTargetOperands, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { DatabaseOperationResultV1Schema, type DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentUpdateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupRunReceiptSchema, DeploymentBackupVerifyReceiptSchema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentBackupConfigureResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath';
import { PLUGIN_MANIFEST as BACKUP_DESTINATIONS } from '../../../../plugins/backup-destinations/src/manifest';
import { encodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';

type SavePassword = (name: string) => Promise<{ kind: 'secret'; ref: string; resourceRevision: number }>;

/** Drive the real Production Review through the signed deployment and its native backup receipt. */
export async function replayProductionReview(fixture: {
    name: string;
    target: Extract<DatabaseTargetV1, { kind: 'deployment_service' }>;
    machineId: string;
    installationId: string;
    testDir: string;
    home: string;
    accountId: string;
    admin: (sql: string) => Promise<unknown>;
    password: SavePassword;
    bind: (set: object[]) => Promise<void>;
    update: (patch: object) => Promise<void>;
    action: (id: ActionId, input: object, options?: { onMachine?: boolean; wait?: boolean }) => Promise<unknown>;
    mounted: (step: (page: Page, open: (path: string) => Promise<void>) => Promise<void>) => Promise<void>;
    report: (step: string, fields: object) => void;
}) {
    const { target, name, machineId, installationId, testDir, home, accountId, action, password, mounted, report } = fixture;
    const { environmentId, serverId } = target.environment;
    const address = { serverId, environmentId };
    const read = async () => {
        const detail = DeploymentEnvironmentGetResultV1Schema.parse(
            await action('deployments.environments.get', address, { onMachine: false }),
        );
        assert(detail.ok);
        assert.equal(detail.environment.protection, 'production');
        return detail;
    };
    const marker = 'DBW invoice 001';
    await fixture.admin(
        'CREATE TABLE public.qa_invoice (id integer PRIMARY KEY, title text NOT NULL); '
        + "INSERT INTO public.qa_invoice VALUES (1, 'DBW invoice 001');",
    );
    await fixture.bind([{ purpose: 'dataRole', service: target.serviceId, role: 'readOnlyPassword',
        source: await password(name + ' reader') }]);
    const { environment } = await read();
    assert.equal(environment.dataEditorMode, 'off');
    const defaults = DeploymentEnvironmentUpdateResultV1Schema.parse(await action('deployments.environments.update', {
        ...address, expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
        mode: 'preview', defaultsFor: 'backups',
    }));
    assert(defaults.ok);
    const source = defaults.backupSourceChoices?.find(row => row.kind === 'dump' && row.service === target.serviceId);
    assert(source, 'The Production database must publish a logical backup source');
    const destination = BACKUP_DESTINATIONS.contributes.backupDestinations?.find(row => row.id === 'local');
    assert(destination, 'The signed Machine must have the Local backup destination');
    const repository = join(testDir, 'production-backup-repository');
    await mkdir(repository);
    const credential = await password(name + ' backup');
    const credentialBindings = destination.credentialRoles.map(({ role }) => ({
        purpose: 'backupDestination', configKey: 'destination', role,
    }));
    const configured = DeploymentBackupConfigureResultV1Schema.parse(await action('deployments.backups.configure', {
        ...address, expectedRevision: environment.revision, intent: 'initializeAndSave',
        configuration: {
            configRevision: 1, destinationRef: { pluginId: BACKUP_DESTINATIONS.id, localId: destination.id },
            occurrenceId: destination.id, config: { path: repository }, credentialBindings, sources: [source],
            ownership: { environmentId, prefix: environmentId }, retention: { kind: 'keepEverything' },
        },
        backupBindings: credentialBindings.map(binding => ({ ...binding, source: credential })),
    }, { wait: true }));
    assert.equal(configured.kind, 'configured');
    if (configured.kind !== 'configured') throw new Error('Production backup was not configured');
    const current = await read();
    const backupTarget = deploymentBackupTargetOperands({
        environment: current.environment,
        runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1({
            environment: current.environment, targetLinks: current.targetLinks.map(targetLink => ({ targetLink })),
        }),
    }, configured.configuration);
    assert(backupTarget);
    assert.equal(backupTarget.deploymentId, target.deploymentId);
    const backup = DeploymentBackupRunReceiptSchema.parse(
        await action('deployments.backups.run', { serverId, ...backupTarget }, { wait: true }),
    );
    assert.equal(backup.manifests.length, 1);
    const [manifest] = backup.manifests;
    assert.equal(manifest.sourceId, source.sourceId);
    assert.equal(manifest.environmentId, environmentId);
    assert.equal(manifest.configRevision, configured.configuration.configRevision);
    const verify = DeploymentBackupVerifyReceiptSchema.parse(await action('deployments.backups.verify', {
        serverId, ...backupTarget, backupOperationId: backup.operationId,
        snapshotId: manifest.snapshot.snapshotId, level: 'manifestReadBack',
    }, { wait: true }));
    assert.equal(verify.environmentId, environmentId);
    assert.equal(verify.backupOperationId, backup.operationId);
    assert.equal(verify.configRevision, configured.configuration.configRevision);
    assert.equal(verify.repositoryId, manifest.repositoryId);
    assert.equal(verify.snapshotId, manifest.snapshot.snapshotId);
    assert.equal(verify.level, 'manifestReadBack');
    assert.notEqual(verify.operationId, backup.operationId);
    await fixture.update({ dataEditorMode: 'managers' });
    const granted = await read();
    assert.equal(granted.environment.dataEditorMode, 'managers');
    assert.equal(granted.environment.capabilities.editData, true);

    await mounted(async (page, open) => {
        const path = buildPluginAppPageRoutePath({
            pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID,
            machine: { serverId, machineId, installationId },
            subPath: encodeWorkbenchSubPath({ mode: 'data', relation: { schema: 'public', name: 'qa_invoice' } }, target),
        });
        const visibleText = (text: string) => page.getByText(text, { exact: true }).filter({ visible: true }).last();
        const button = (text: string | RegExp) => page.getByRole('button', { name: text, exact: true }).filter({ visible: true }).last();
        let first = true;
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport);
            for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                if (first) {
                    const [profile] = await Promise.all([
                        page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                            && new URL(response.url()).pathname === '/v1/account/profile'),
                        open(path),
                    ]);
                    assert.equal((await profile.json()).id, accountId);
                    first = false;
                } else {
                    await open(path);
                }
                const data = page.getByTestId('database-data').filter({ visible: true });
                const row = data.getByTestId(/^database-data-row:/)
                    .and(data.getByRole('button', { name: '1', exact: true })).filter({ hasText: marker });
                await row.click();
                const title = page.getByRole('textbox', { name: 'title', exact: true }).filter({ visible: true });
                await title.fill(marker + ' · staged');
                await title.press('Tab');
                await button('Review').or(button(/Review 1/)).click();
                await expect(visibleText('Apply 1 change to Production')).toBeVisible();
                await expect(visibleText(`Changes to ${target.database} in ${name} apply together, or not at all.`)).toBeVisible();
                await expect(page.getByTestId('database-workbench.production-backup.run').filter({ visible: true })).toBeVisible();
                await page.getByText(/^Last successful backup\s+\d/u).filter({ visible: true }).waitFor();
                await visibleText('Take back').click();
                const cancel = button('Cancel');
                if (await cancel.isVisible()) await cancel.click();
                await expect(visibleText('Apply 1 change to Production')).toBeHidden();
                await expect(row).toContainText(marker);
                report('production-review-discard', { viewport, colorScheme, verifiedBackup: true });
            }
        }
    });
    const actual = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
        operation: 'statement.run', mode: 'read', target,
        statement: { sql: 'SELECT title FROM qa_invoice WHERE id = 1', parameters: [] },
    }));
    expect(actual).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: marker }] }] }] });
    report('production-review-signed-readback', { unchanged: true });
}
