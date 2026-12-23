import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import {
    CLAUDE_SUBSCRIPTION_SERVICE_ID, createQualifiedConnectedAccountGroup,
    resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../../src/testkit/connectedServicesRecovery.ts';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import {
    connectClaudeQuotaAccounts, QUOTA_METER_ID, readFixtureCliCredentials, startClaudeQuotaVendor,
} from '../../../src/testkit/liveQa/usageLiveQuotaVendor.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' },
} });
const app = new URL(new URL(values['bed-url']).origin);
const home = new URL(values['home-url']);
assert.equal(home.href, `${home.origin}/`);
assert.equal(home.protocol, 'https:');
assert.match(values['app-sha'] ?? '', /^[0-9a-f]{40}$/u, 'Supply the observed App source SHA');

const label = `usage-quota-notice-${randomUUID()}`;
const ref = { service: resolveQualifiedConnectedAccountServiceForLegacyServiceId(CLAUDE_SUBSCRIPTION_SERVICE_ID),
    accountId: 'usage-qa-work' };
const meterId = QUOTA_METER_ID;
const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));

async function prepareVendor({ scratch, env }, retire) {
    const claude = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    const vendor = await startClaudeQuotaVendor({ scratch, env, accountIds: ['usage-qa-work'] }, retire);
    Object.assign(env, { HAPPIER_CLAUDE_PATH: claude.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: claude.configDir,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
    const [{ ref }] = vendor.accounts;
    return { vendor, expose: (reset, pct) => vendor.expose(ref.accountId, reset, pct),
        countUsageReads: () => vendor.countUsageReads(ref.accountId), cliHomeDir: env.HAPPIER_HOME_DIR };
}

async function admitQuota({ act, accountId, serverId, machineId, scratch, prepared, ownedSessions }) {
    const credentials = await readFixtureCliCredentials({ home, cliHomeDir: prepared.cliHomeDir });
    assert(credentials.encryption, 'The fixture needs the signed CLI Account credential');
    stage = 'initial_notice_read';
    const { buildQualifiedPluginContributionKey } = await source('packages/protocol/src/plugins/contributionIdentity.ts');
    const { CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1 } =
        await source('packages/protocol/src/connect/configurationActionIdsV1.ts');
    const { ConnectedServiceQuotaGetResultV1Schema } = await source('packages/protocol/src/connect/providerAccountUsageHistory.ts');
    const { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } =
        await source('packages/protocol/src/activity/usageNoticeArtifactV1.ts');
    const { runWithServerHttpBaseUrl } = await source('apps/cli/src/api/client/serverHttpBaseUrl.ts');
    const { createCredentialedAccountArtifactStore } = await source('apps/cli/src/api/artifacts/accountArtifactStore.ts');

    const serviceKey = buildQualifiedPluginContributionKey(ref.service);
    const store = createCredentialedAccountArtifactStore(credentials);
    const readNotices = () => runWithServerHttpBaseUrl(home.origin, async () => {
        const rows = await store.list({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, ownerAccountId: accountId });
        assert(rows.coverage !== 'partial' && !rows.nextCursor, 'Notice listing must be complete');
        return rows.items.flatMap(row => {
            const event = AccountNoticeArtifactHeaderV1Schema.parse(row.header).notice;
            return event?.topic === 'connected_service_usage' && event.kind === 'pace' ? [{ event, artifactId: row.artifactId }] : [];
        });
    });
    assert.deepEqual(await readNotices(), []);
    stage = 'quota_consent';
    const since = Date.now();
    const reset = Math.floor((since + 2.25 * 3_600_000) / 1000) * 1000;
    prepared.expose(reset, 10);
    await act('settings.set', { anchor: 'agents.accountStatus', value: { serviceKey, value: true } }, true);
    assert.equal((await act('settings.get', { anchor: 'agents.accountStatus' })).value?.[serviceKey], true);
    stage = 'quota_credential';
    await connectClaudeQuotaAccounts({ home, credentials, vendor: prepared.vendor,
        settings: { usageQuotaNotificationsV1: { v: 1, pace: true } } });

    // The active pool produces the first observation. Home Refresh requires that record.
    stage = 'active_quota_pool';
    const pool = await createQualifiedConnectedAccountGroup({ serverBaseUrl: home.origin, authToken: credentials.token,
        legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, groupId: 'usage-qa-pace', activeConnectedAccountId: ref.accountId,
        memberConnectedAccountIds: [ref.accountId] });
    const workspace = join(scratch, 'work');
    await mkdir(workspace, { mode: 0o700 });
    const session = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: workspace }, terminal: { mode: 'plain' },
        agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'group', groupId: pool.ref.groupId } } },
    }));
    assert.equal(session.type, 'success', 'Start the owned quota-pool Session');
    ownedSessions.add(session.sessionId);
    stage = 'signed_quota_samples';
    const observations = [];
    let observedVendorReads = 0;
    for (const pct of [10, 40, 80]) {
        prepared.expose(reset, pct);
        if (observations.length) {
            const refresh = await act(CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1, { account: ref, machineId }, true);
            assert.equal(refresh.applied, true);
        }
        let current;
        await waitFor(async () => {
            current = ConnectedServiceQuotaGetResultV1Schema.parse(await act(CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, {
                source: { bindingKind: 'account', ref }, history: { range: { startAtMs: since, endAtMs: Date.now() + 1 }, pageSize: 50 },
            })).current;
            return current?.meters.some(meter => meter.meterId === meterId && meter.resetsAt === reset && meter.utilizationPct === pct);
        }, { context: 'signed fake-vendor quota sample', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
        const readCount = prepared.countUsageReads();
        assert(readCount > observedVendorReads, 'Each sample must have a vendor read');
        observedVendorReads = readCount;
        assert.equal(current?.recoveryCredits?.credits?.length ?? 0, 0);
        if (observations.length) assert.equal(current.recordId, observations[0].recordId);
        if (pct < 80) assert.deepEqual(await readNotices(), []);
        observations.push(current);
        emit('signed_quota_sample', { pct });
    }
    let notices;
    stage = 'quota_notice_read';
    await waitFor(async () => {
        notices = await readNotices();
        return notices.length > 0;
    }, { context: 'owned quota pace notice', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    assert.equal(notices.length, 1);
    const [{ event, artifactId }] = notices;
    assert.deepEqual([event.evidence.recordId, event.evidence.previousObservedAtMs, event.evidence.observedAtMs,
        event.evidence.resetAtMs, event.evidence.meterId],
    [observations[2].recordId, observations[1].observedAtMs, observations[2].observedAtMs, reset, meterId]);
    return { artifactId, allowance: { serviceId: event.serviceId, profileId: event.profileId, meterId } };
}

async function verifyInbox(browser, { auth, serverId }, notice) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    try {
        const page = await context.newPage();
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            auth, serverUrl: home.origin, serverIdentityId: serverId, mode: 'dataKey', storageScope: label,
        }));
        for (const [width, height, colorScheme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
            await page.setViewportSize({ width, height });
            await page.emulateMedia({ colorScheme });
            const inbox = new URL('/inbox', app);
            inbox.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', view: 'updates' });
            await page.goto(inbox.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
            const noticeRow = page.getByTestId('inbox.section.usage').getByTestId(`inbox.usage-notice.${notice.artifactId}`);
            await expect(noticeRow).toBeVisible({ timeout: 60_000 });
            await noticeRow.click();
            await page.waitForURL(url => url.pathname === '/settings/usage');
            const target = new URL(page.url());
            assert.equal(target.origin, app.origin);
            assert.equal(target.searchParams.get('layoutId'), 'plans');
            assert.deepEqual(JSON.parse(target.searchParams.get('allowance')), notice.allowance);
            await expect(page.locator(`[data-testid$=".body.focus.${notice.allowance.profileId}"]`).filter({ visible: true }))
                .toHaveCount(1, { timeout: 55_000 });
            emit('mounted_exact_notice_landing', { width });
        }
    } finally { await context.close(); }
}

const retire = [];
let stage = 'signed_daemon';
try {
    await withLiveUsageAccount({ app, home, label, emit, prepareDaemon: params => prepareVendor(params, retire) }, async account => {
        stage = 'quota_cli_credential';
        const notice = await admitQuota(account);
        stage = 'inbox';
        await withManagedUsageBrowser(label, emit, browser => verifyInbox(browser, account, notice));
    });
} catch (error) {
    emit('journey_failed', { stage, kind: error?.name,
        ...(error?.code === 'ENOENT' ? { code: error.code } : {}) });
    process.exitCode = 1;
} finally {
    for (const stop of retire) {
        try { await stop(); } catch {
            emit('fixture_retirement_failed', { owner: 'fake_vendor' });
            process.exitCode = 1;
        }
    }
}
emit('usage_quota_notice', { appSha: values['app-sha'], passed: process.exitCode !== 1 });
