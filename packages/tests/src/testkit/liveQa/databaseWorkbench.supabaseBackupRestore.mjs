import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { openSupabaseFixtureProject } from './databaseWorkbench.supabaseFixture.mjs';

const selected = 'supabase-selected-1214';
const concurrent = 'supabase-concurrent-1217';
const excluded = 'supabase-excluded-1218';
const excludedChanged = 'supabase-excluded-changed-1218';
const selectedQuery = 'SELECT label FROM public.dbw_invoices WHERE id = 1';
const excludedQuery = 'SELECT label FROM extensions.dbw_backup_outside_scope WHERE id = 1';

/** Direct provider reads are independent of the product's Restore receipt. */
export async function prepareSupabaseBackupRestore(fixture) {
    const { read, change } = await openSupabaseFixtureProject(fixture);
    const marker = await read(selectedQuery);
    assert.deepEqual(marker, [{ label: selected }]);
    assert.deepEqual(await read(excludedQuery), [{ label: excluded }]);

    return async function restore({ page, resources, target, capture, exclusions }) {
        const snapshotId = capture.snapshotIds[0];
        const denied = await resources.invokeAction(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, {
            ...target, mode: 'prepare',
            source: { kind: 'repository', snapshotId, backupOperationId: capture.operationId,
                origin: { environmentId: target.environmentId, targetLinkId: randomUUID() } },
            destination: { kind: 'database', service: target.targetLinkId, database: 'postgres' },
        }, { change: true });
        assert.equal(denied.ok, false);
        assert.equal(denied.error?.code ?? denied.data?.errorCode, 'credential_scope_denied');
        assert.deepEqual(await read(selectedQuery), marker);

        assert.deepEqual(await change("UPDATE public.dbw_invoices SET label='supabase-concurrent-1217' WHERE id=1 RETURNING label"),
            [{ label: concurrent }]);
        assert.deepEqual(await change("UPDATE extensions.dbw_backup_outside_scope SET label='supabase-excluded-changed-1218' WHERE id=1 RETURNING label"),
            [{ label: excludedChanged }]);
        const restoreId = 'project-deployments.restore';
        const sheet = page.getByTestId(restoreId);
        const confirm = page.getByTestId(restoreId + '.confirm');
        await page.getByTestId('project-deployments.database.restore').click();
        await sheet.getByTestId(restoreId + '.choice.' + snapshotId).click();
        await sheet.getByTestId(restoreId + '.check').click();
        await confirm.waitFor();
        await sheet.getByText(exclusions).waitFor();
        assert.deepEqual(await read(selectedQuery), [{ label: concurrent }]);
        await confirm.click();

        const resultId = restoreId + '.result.recoveryRequired';
        const result = sheet.getByTestId(resultId);
        await result.waitFor();
        const guidance = await result.innerText();
        assert.match(guidance, /archive was applied.*objects created after the backup may still/iu);
        assert.match(guidance, /inspect.*database.*before.*resuming writes/iu);
        await result.getByTestId(resultId + '.details').click();
        const details = result.getByTestId(resultId + '.detailsContent');
        await details.waitFor();
        assert.match(await details.innerText(), /\brestore_snapshot_incomplete\b/u);
        assert.deepEqual(await read(selectedQuery), marker);
        assert.deepEqual(await read(excludedQuery), [{ label: excludedChanged }]);
    };
}
