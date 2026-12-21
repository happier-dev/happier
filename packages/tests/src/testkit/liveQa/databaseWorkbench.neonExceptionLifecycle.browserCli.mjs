import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readTriageEntryRouteSegmentV1, TriageGetResultV1Schema, TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';

import { TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../../../../plugins/telemetry/src/exceptions/source.ts';
import { TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS } from '../../../../plugins/telemetry/src/exceptions/sourceActions.ts';
import { waitFor } from '../timing.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { withHostedTelemetryFixture } from './databaseWorkbench.hostedTelemetryFixture.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

// Run on the paired Home worker. Supply the bed and daemon attestation arguments
// accepted by databaseWorkbenchConfiguration and --reader-file=/absolute/private/file.
// Seed the disposable Neon `public.dbw_invoices` fixture with id 2 and the marker.
const config = databaseWorkbenchConfiguration({
    'reader-file': { type: 'string' },
    marker: { type: 'string', default: 'neon-omitted-1214' },
});
const report = (step, evidence = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...evidence }));
const title = 'NeonArrivalUnavailable1218';
const asset = new URL('./fixtures/dbwHostedTelemetry/neon.cjs', import.meta.url);

async function replay(fixture, databaseUrl) {
    const { action, browserStep } = fixture;
    const source = TELEMETRY_EXCEPTION_SOURCE_V1;
    const { binding, localInstanceKey, configuration } = TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1;
    const instance = { v: 1, instance: { source, sourceInstanceId: randomUUID() }, binding, localInstanceKey, configuration };
    const triage = async (localId, input) => {
        const reply = await action(formatQualifiedPluginActionId({ pluginId: source.pluginId, localId }), { v: 1, instance, ...input });
        return reply?.liveExecution?.result ?? reply?.execution?.result ?? reply?.value ?? reply?.result ?? reply;
    };
    const scan = async environmentId => {
        const page = TriageScanResultV1Schema.parse(await triage(TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan, {
            page: { kind: 'initial', limit: 50 },
        }));
        if (page.kind === 'failed') throw new Error(`Triage scan refused (${page.failure.code})`);
        return page.observations.find(row => row.kind === 'present'
            && row.snapshot.scopeUnitId === environmentId && row.snapshot.title.includes(title));
    };
    const { marker } = config.values;
    await withHostedTelemetryFixture(fixture, {
        label: 'Neon', databaseUrl, app: asset, endpoint: '/postgresql/key-flow', marker, report,
    }, async ({ sourceId, environmentId, workload }) => {
        assert.equal(await scan(environmentId), undefined, 'The fixture starts without the selected issue');
        await browserStep(async (page, open) => {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
            const deployed = await page.context().newPage();
            try {
                assert.ok((await deployed.goto(new URL('/postgresql/', workload).href, { waitUntil: 'domcontentloaded' }))?.ok());
                await deployed.getByText(marker, { exact: true }).waitFor();
                const ingestUrl = new URL('/postgresql/browser-error', workload).href;
                const [fault, receipt] = await Promise.all([
                    deployed.waitForEvent('pageerror'),
                    deployed.waitForResponse(response => response.url() === ingestUrl && response.request().method() === 'POST'),
                    deployed.getByRole('button', { name: 'Refresh arrivals', exact: true }).click(),
                ]);
                assert.ok(fault.message.includes(title));
                assert.equal(receipt.status(), 204);
                await deployed.getByText('Exception recorded', { exact: true }).waitFor();
            } finally { await deployed.close(); }

            let selected;
            await waitFor(async () => {
                selected = await scan(environmentId);
                return selected?.kind === 'present';
            }, { context: 'the exact Neon exception reaches the configured collector', failFast: true });
            assert.equal(selected?.kind, 'present');
            const { localRef, snapshot } = selected;
            report('Neon exception admitted by the collector', { environmentId, issueId: localRef.entryId });
            const findExact = url => {
                const segment = url.pathname.split('/').at(-1);
                return Boolean(segment && readTriageEntryRouteSegmentV1(decodeURIComponent(segment))?.entryId === localRef.entryId);
            };
            const getById = id => page.getByTestId(id).filter({ visible: true }).first();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const openIssue = async () => {
                assert.ok((await open(`/deployments/${sourceId}`, { deploymentEnvironment: environmentId, deploymentTab: 'telemetry' }))?.ok());
                const tab = getById('project-deployments.environment.tab:telemetry');
                await tab.waitFor();
                if (await tab.getAttribute('aria-selected') !== 'true') await tab.press('Enter');
                await getById('project-deployments.telemetry.recording').waitFor();
                await getById('project-deployments.telemetry.exceptions.open-triage').click();
                const row = page.locator('[data-testid^="triage-entry-row:"]').filter({ hasText: snapshot.title, visible: true }).first();
                const shown = await Promise.any([page.waitForURL(findExact).then(() => 'exact'), row.waitFor().then(() => 'list')]);
                if (shown === 'list') await row.click();
                await page.waitForURL(findExact);
                await page.getByText(snapshot.title, { exact: true }).filter({ visible: true }).first().waitFor();
            };
            const readPersistedStatus = async () => {
                const read = TriageGetResultV1Schema.parse(await triage(TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get, { localRef }));
                assert.equal(read.kind, 'present');
                assert.deepEqual(read.localRef, localRef);
                assert.equal(read.snapshot.scopeUnitId, environmentId);
                assert.equal(read.snapshot.title, snapshot.title);
                const status = read.snapshot.state.presentation;
                return status === 'active' ? 'open' : status;
            };

            await openIssue();
            assert.equal(await readPersistedStatus(), 'open');
            const issuePath = new URL(page.url()).pathname;
            for (const [operation, next, status] of [['Resolve', 'Reopen', 'resolved'], ['Reopen', 'Resolve', 'open']]) {
                const dialog = page.getByRole('dialog').filter({ visible: true }).last();
                const review = page.getByText('Waiting for approval', { exact: true }).filter({ visible: true }).last();
                const refusal = page.getByText(/did not accept this change|could not make this change|permission denied|action_failed/iu)
                    .filter({ visible: true }).last();
                const [effect] = await Promise.all([
                    Promise.any([button(next).waitFor().then(() => 'changed'), dialog.waitFor().then(() => 'confirmation'),
                        review.waitFor().then(() => 'confirmation'), refusal.waitFor().then(() => 'refused')]),
                    button(operation).click(),
                ]);
                assert.notEqual(effect, 'refused');
                if (effect === 'confirmation') {
                    const confirm = dialog.getByRole('button', { name: new RegExp(`^(?:${operation}|Confirm|Confirm change|Continue|Approve|Approve and run|Allow once|Allow)$`, 'iu') });
                    await getById('actions.confirmation-review.decision-approve').or(getById('web-modal-confirm'))
                        .or(confirm).filter({ visible: true }).last().click();
                }
                await button(next).waitFor();
                assert.equal(new URL(page.url()).pathname, issuePath);
                assert.equal(await readPersistedStatus(), status);
                await openIssue();
                await button(next).waitFor();
                assert.equal(new URL(page.url()).pathname, issuePath);
                assert.equal(await readPersistedStatus(), status);
                report('Neon mounted issue persisted through cold reopen', { environmentId, issueId: localRef.entryId, operation, status });
            }
        }, { restoreAccount: true });
    });
}

assert.ok(isAbsolute(config.values['reader-file'] ?? ''), 'Pass the scoped Neon SQL reader file');
if (config.values['check-config']) report('configuration-ok');
else {
    const databaseUrl = (await readFile(config.values['reader-file'], 'utf8')).trim();
    const valid = URL.canParse(databaseUrl) && (() => {
        const url = new URL(databaseUrl);
        return url.protocol === 'postgresql:' && url.hostname.endsWith('.neon.tech') && url.searchParams.get('sslmode') === 'verify-full';
    })();
    assert.ok(valid, 'The reader file needs a verified TLS Neon connection');
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, databaseUrl));
}
