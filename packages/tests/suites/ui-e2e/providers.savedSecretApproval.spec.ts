import { expect, test } from '@playwright/test';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startProviderUiE2eEndpoint } from '../../src/testkit/providers/uiE2eProviderEndpoint';
import { startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const addActionId = 'providers.connections.create_custom';

test('approves a CLI Provider using its newly saved key and keeps a refused request in the Inbox', async ({ page }) => {
    // Six source CLI launches and a cold App bundle take about 10 minutes on an idle worker.
    test.setTimeout(1_800_000);
    const testDir = run.testDir('provider-saved-secret-approval');
    const storageScope = `e2e-provider-saved-secret-approval-${run.runId}`;
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    try {
        const vendor = await startProviderUiE2eEndpoint();
        try {
            const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'postgres',
                daemonAuthentication: 'existing-terminal', serverEnv: {
                    DATABASE_URL: postgres.homeDatabaseUrl,
                    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
                    HAPPIER_FEATURE_ACTIONS_APPROVALS__ENABLED: '1',
                    HAPPIER_FEATURE_INBOX_GLOBAL__ENABLED: '1',
                } });
            try {
                const requester = await fixture.createAccount('provider-requester');
                const other = await fixture.createAccount('other-account');
                const machine = await fixture.enrollDaemon(requester);
                const saveSecret = async (account: typeof requester, name: string) => {
                    const result = await account.executeReviewed('secrets.create', {
                        name, kind: 'apiKey', value: 'synthetic-provider-key',
                    }, { presentUserConfirmation: { actionId: 'secrets.create' } });
                    if (!result.ok) throw new Error(`Fixture Saved Secret creation refused (${result.errorCode})`);
                    return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(result.result);
                };
                const ownSecret = await saveSecret(requester, 'Provider Inbox key');
                const otherSecret = await saveSecret(other, 'Other Account key');
                const cli = (label: string, args: string[]) => runCliJson({
                    testDir, label, cliHomeDir: machine.homeDir, serverUrl: fixture.actionServerApiUrl,
                    webappUrl: fixture.server.baseUrl, env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
                    args: ['providers', ...args, '--json'],
                    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                });
                const ui = await startUiWeb({ testDir, env: {
                    ...process.env, EXPO_PUBLIC_DEBUG: '1', EXPO_PUBLIC_HAPPY_SERVER_URL: fixture.server.baseUrl,
                    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
                } });
                try {
                    const uiUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
                    await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
                        serverUrl: fixture.server.baseUrl, serverIdentityId: fixture.serverId,
                        credentials: requester.uiCredentials, storageScope,
                    }));
                    await gotoDomContentLoadedWithRetries(page, `${uiUrl}/settings/actions/${addActionId}?happier_hmr=0`, 180_000);
                    const askFirst = page.getByTestId(`settings-actions:action:${addActionId}:target:cli:mode:ask_first`);
                    await askFirst.click();
                    await expect(askFirst).toHaveAttribute('aria-checked', 'true');

                    const openApproval = async (name: string, secret: string) => {
                        const response = await cli(name, ['add', '--custom', '--name', name, '--protocol',
                            'openai-responses', '--base-url', `${vendor.baseUrl}/v1`, '--catalog', 'manual',
                            '--credential-style', 'bearer', '--saved-secret-id', secret]);
                        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(response.data);
                        await page.goto(`${uiUrl}/inbox?happier_hmr=0`);
                        const row = page.getByTestId(`inbox.approval.${artifactId}`);
                        await row.click();
                        return { row, artifactId };
                    };
                    const assertConnection = async (name: string, present: boolean) => {
                        const listed = await cli(`list-${name}`, ['list']);
                        expect(listed.ok).toBe(true);
                        const containsConnection = expect.objectContaining({ connections: expect.arrayContaining([expect.objectContaining({ name })]) });
                        if (present) expect(listed.data).toEqual(containsConnection);
                        else expect(listed.data).not.toEqual(containsConnection);
                    };

                    await test.step('control: the qualified reference settles through the same Inbox', async () => {
                        const { row, artifactId } = await openApproval('Qualified control', ownSecret.secretRef);
                        await page.getByTestId('approvals.approve').click();
                        await expect.poll(() => requester.execute('approval.request.get', { artifactId }), { timeout: 60_000 })
                            .toMatchObject({ ok: true, result: { request: { status: 'executed' } } });
                        await expect(row).toHaveCount(0);
                        await assertConnection('Qualified control', true);
                    });
                    await test.step('the resource ID returned by CLI creation is usable on replay', async () => {
                        const { artifactId } = await openApproval('Fresh CLI key', ownSecret.secretId);
                        await expect.soft(page.getByText('Provider Inbox key', { exact: true })).toBeVisible();
                        await page.getByTestId('approvals.approve').click();
                        const refusal = page.getByText('Refresh your Saved Secrets, then try again.', { exact: true });
                        const readRequest = () => requester.execute('approval.request.get', { artifactId });
                        await expect.poll(async () => {
                            if (await refusal.isVisible()) return true;
                            const result = await readRequest();
                            return result.ok && typeof result.result === 'object' && result.result !== null
                                && 'request' in result.result && typeof result.result.request === 'object'
                                && result.result.request !== null && 'status' in result.result.request
                                && result.result.request.status === 'executed';
                        }, { timeout: 60_000 }).toBe(true);
                        expect.soft(await readRequest()).toMatchObject({ ok: true, result: { request: { status: 'executed' } } });
                        if (await refusal.isVisible()) await page.getByText('OK', { exact: true }).click();
                        await expect.soft((await cli('list-fresh-cli-key', ['list'])).data).toEqual(expect.objectContaining({
                            connections: expect.arrayContaining([expect.objectContaining({ name: 'Fresh CLI key' })]),
                        }));
                    });
                    await test.step('a refused attempt exposes its typed cause and leaves its row actionable', async () => {
                        const { row, artifactId } = await openApproval('Foreign key refused', otherSecret.secretRef);
                        await page.getByTestId('approvals.approve').click();
                        await expect(page.getByText('Refresh your Saved Secrets, then try again.', { exact: true })).toBeVisible();
                        const diagnostics = page.getByText('Technical details', { exact: true });
                        await expect.soft(diagnostics).toBeVisible();
                        if (await diagnostics.isVisible()) {
                            await diagnostics.click();
                            await expect(page.getByText(/provider_secret_unavailable/)).toBeVisible();
                        }
                        // A CLI-target Provider Action settles through the Machine replay, which B leaves terminal;
                        // only a direct Account claim reopens. The card shows the settled failure, so no dialog opens.
                        const settled = await requester.execute('approval.request.get', { artifactId });
                        expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { request: {
                            status: 'failed', execution: { ok: false, errorCode: 'provider_secret_unavailable' } } } });
                        // The other Account's key was never used: no connection exists for this request.
                        await assertConnection('Foreign key refused', false);
                    });
                } finally { await ui.stop(); }
            } finally { await fixture.stop(); }
        } finally { await vendor.stop(); }
    } finally { await postgres.stop(); }
});
