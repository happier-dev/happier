import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, type Locator, type Page } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { deploymentBackupTargetOperands, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { DatabaseOperationResultV1Schema, type DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentUpdateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupRunReceiptSchema, DeploymentBackupVerifyReceiptSchema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentBackupConfigureResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath';
import type { DatabaseWorkbenchFrames } from './databaseWorkbenchFrames';
import { PLUGIN_MANIFEST as BACKUP_DESTINATIONS } from '../../../../plugins/backup-destinations/src/manifest';
import { encodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';

type SavePassword = (name: string) => Promise<{ kind: 'secret'; ref: string; resourceRevision: number }>;

const stagedTitle = 'Uncommitted invoice draft';

function productionDraftControls(page: Page, row: Locator, title: string) {
    const originalValue = row.getByText(title, { exact: true });
    const reviewButton = page.getByRole('button', { name: /^Review(?: 1)?$/u }).filter({ visible: true });
    const reviewRow = page.getByTestId('database-workbench-review-row').filter({ visible: true });
    return {
        originalValue,
        reviewButton,
        takeBackButton: reviewRow.getByRole('button', { name: /^Take back /u }),
        async expectStaged() {
            await expect(reviewRow).toHaveCount(1);
            const change = reviewRow.getByTestId('database-workbench-review-change');
            await expect(change.getByText(stagedTitle, { exact: true })).toBeVisible();
        },
        async expectDiscarded() {
            await expect(reviewRow).toHaveCount(0);
            await expect(originalValue).toBeVisible();
            await expect(row.getByText(stagedTitle, { exact: true })).toBeHidden();
            await expect(row.getByText('Edited', { exact: true })).toBeHidden();
            await expect(reviewButton).toBeHidden();
        },
    };
}

type OpenPage = (path: string, params?: Record<string, string>, ready?: () => Promise<void>) => Promise<void>;
async function tabTo(page: Page, target: Locator) {
    const focusedTarget = target.and(page.locator(':focus'));
    const tabStops = await page.locator('a[href], button, input, select, textarea, [tabindex], [contenteditable]').count();
    for (let index = 0; index <= tabStops; index++) {
        if (await focusedTarget.count()) return;
        await page.keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
}

async function verifyReviewAccessibility({
    page, open, openBrowse, row, marker, report,
}: {
    page: Page;
    open: OpenPage;
    openBrowse: () => Promise<void>;
    row: Locator;
    marker: string;
    report: (step: string, fields: object) => void;
}) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
    const phone = { width: 390, height: 844 };
    const draft = productionDraftControls(page, row, marker);
    const textSize = () => draft.originalValue.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
    await page.setViewportSize(phone);
    await openBrowse();
    const normalSize = await textSize();
    const slider = page.getByTestId('settings-appearance-textSize-slider').and(page.getByRole('slider'));
    await open('/settings/appearance', undefined, () => slider.waitFor({ state: 'visible' }));
    const largest = await slider.getAttribute('aria-valuemax');
    assert(largest);
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuenow', largest);
    await openBrowse();
    await expect.poll(textSize).toBeGreaterThan(normalSize);
    const scaledSize = await textSize();

    for (const viewport of [phone, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        if (viewport.width !== phone.width) await openBrowse();
        const rowActivator = row.filter({ visible: true });
        await expect(rowActivator).toBeVisible();
        await expect(rowActivator).toHaveAccessibleName('1');
        await tabTo(page, rowActivator);
        await page.keyboard.press('Enter');
        const title = page.getByRole('textbox', { name: 'title', exact: true }).filter({ visible: true });
        await expect(title).toHaveValue(marker);
        await tabTo(page, title);
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(stagedTitle);
        await page.keyboard.press('Tab');
        await tabTo(page, draft.reviewButton);
        await page.keyboard.press('Enter');
        const heading = page.getByRole('heading', { name: 'Apply 1 change to Production', exact: true }).filter({ visible: true });
        const takeBack = draft.takeBackButton;
        const apply = page.getByRole('button', { name: 'Apply to Production', exact: true }).filter({ visible: true });
        await expect(heading).toBeVisible();
        await draft.expectStaged();
        await expect(takeBack).toHaveAccessibleName('Take back id 1');
        await expect(apply).toBeVisible();
        for (const control of [heading, takeBack, apply]) {
            const box = await control.boundingBox();
            assert(box && box.x >= -1 && box.x + box.width <= viewport.width + 1,
                'The Review heading and named controls must fit in the viewport at the largest text size');
        }
        await tabTo(page, takeBack);
        await page.keyboard.press('Enter');
        await expect(heading).toBeHidden();
        await draft.expectDiscarded();
        report('production-review-accessibility', { viewport, normalSize, scaledSize, reducedMotion: true,
            keyboard: true, accessibleNames: true });
    }
}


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
    action: (id: ActionId | typeof DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: object, options?: { onMachine?: boolean; wait?: boolean }) => Promise<unknown>;
    mounted: (step: (page: Page, open: OpenPage) => Promise<void>) => Promise<void>;
    report: (step: string, fields: object) => void;
    accessibility?: boolean;
    /** Take the acceptance frames on the way. */
    frames?: DatabaseWorkbenchFrames;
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
        const data = page.getByTestId('database-data').filter({ visible: true });
        const row = data.getByTestId(/^database-data-row:/)
            .and(data.getByRole('button', { name: '1', exact: true }));
        const draft = productionDraftControls(page, row, marker);
        let first = true;
        const openBrowse = async () => {
            const ready = () => draft.originalValue.waitFor();
            if (!first) {
                await open(path, undefined, ready);
                return;
            }
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open(path, undefined, ready),
            ]);
            assert.equal((await profile.json()).id, accountId);
            first = false;
        };
        if (fixture.accessibility) {
            await verifyReviewAccessibility({ page, open, openBrowse, row, marker, report });
            return;
        }
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport);
            for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                const openedAt = Date.now();
                await openBrowse();
                report('production-review-row-ready', { viewport, colorScheme, elapsedMs: Date.now() - openedAt });
                await row.click();
                const title = page.getByRole('textbox', { name: 'title', exact: true }).filter({ visible: true });
                await title.fill(stagedTitle);
                await title.press('Tab');
                await draft.reviewButton.click();
                await expect(visibleText('Apply 1 change to Production')).toBeVisible();
                await expect(visibleText(`Changes to ${target.database} in ${name} apply together, or not at all.`)).toBeVisible();
                await expect(page.getByTestId('database-workbench.production-backup.run').filter({ visible: true })).toBeVisible();
                await page.getByText(/^Last successful backup\s+\d/u).filter({ visible: true }).waitFor();
                await draft.expectStaged();
                await fixture.frames?.frame(page, 'review-backup', { size: viewport.width === 390 ? 'phone' : 'desktop', theme: colorScheme },
                    { anchor: page.getByText(/^Last successful backup\s+\d/u).filter({ visible: true }).first(), observed: { verifiedBackup: true } });
                await draft.takeBackButton.click();
                await expect(visibleText('Apply 1 change to Production')).toBeHidden();
                await draft.expectDiscarded();
                report('production-review-discard', { viewport, colorScheme, verifiedBackup: true });
            }
        }
        await fixture.frames?.scene(page, 'banner-own-server', async () => {
            const facts = page.getByTestId('project-deployments.database.facts.strip').filter({ visible: true }).last();
            await open(`/deployments/${encodeURIComponent(target.environment.projectSourceId)}`,
                { deploymentEnvironment: environmentId, deploymentService: target.serviceId }, () => facts.waitFor());
            const verified = facts.getByText('verified', { exact: true });
            await verified.waitFor();
            return { anchor: verified, observed: { verifiedBackup: true } };
        });
    });
    const actual = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
        operation: 'statement.run', mode: 'read', target,
        statement: { sql: 'SELECT title FROM qa_invoice WHERE id = 1', parameters: [] },
    }));
    expect(actual).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: marker }] }] }] });
    report('production-review-signed-readback', { unchanged: true });
}
