import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { formatRecoveryKey } from '@happier-dev/protocol';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageSourcesActionListV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1, WidgetInstanceActionOutputSchemasV1,
    WidgetSurfaceReadV1Schema } from '@happier-dev/protocol/widgets';
import { WIDGET_ITEM_LIST_ACTION_ID_V1, WIDGET_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/widgets/instanceIdsV1';
import { createPqEnrolledTestAccount, createTestAuth } from '../../../src/testkit/auth.ts';
import { parseToolJson } from '../../../src/testkit/externalMcp.ts';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
    readFakeClaudeSessionMcpToolOutcome } from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' },
} });
const app = new URL(values['bed-url']);
const home = new URL(values['home-url']);
assert.equal(home.protocol, 'https:', 'Use a qualified HTTPS QA Home');
assert.equal(home.href, `${home.origin}/`);
assert.match(values['app-sha'] ?? '', /^[0-9a-f]{40}$/u, 'Supply the observed App source SHA');
const label = `usage-native-source-${randomUUID()}`;
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const accountingPath = url => url.origin === home.origin && /^\/v2\/usage\/query(?:-batch|\/batch)?$/u.test(url.pathname);

const prepareDaemon = async ({ scratch, env }) => {
    const sessions = join(env.CODEX_HOME, 'sessions');
    await mkdir(sessions, { recursive: true, mode: 0o700 });
    const held = join(scratch, 'held-native-input');
    const nativeLog = join(sessions, 'rollout-usage-qa.jsonl');
    const hold = join(scratch, 'native-read-hold');
    const entered = join(scratch, 'native-read-entered');
    const preload = join(scratch, 'native-read-boundary.mjs');
    const thread = randomUUID();
    const timestamp = new Date(Date.now() - 60_000).toISOString();
    const record = (input, output, threadId = thread) => JSON.stringify({ type: 'token_usage_record', timestamp: new Date().toISOString(),
        payload: { thread_id: threadId, response_id: randomUUID(), model: 'gpt-5.4',
            usage: { input_tokens: input, output_tokens: output, total_tokens: input + output } } });
    await writeFile(held, [JSON.stringify({ type: 'session_meta', timestamp, payload: { id: thread } }),
        record(41, 23), ''].join('\n'), { mode: 0o600 });
    const workspace = join(scratch, 'widget-session');
    await mkdir(workspace, { mode: 0o700 });
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: workspace, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    Object.assign(env, { HAPPIER_CLAUDE_PATH: vendor.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });

    // Hold the real filesystem read of this fixture's old source once, without touching the collector.
    await writeFile(preload, `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const [path, hold, entered, scratch] = ${JSON.stringify([nativeLog, hold, entered, scratch])};
        const createReadStream = fs.createReadStream;
        fs.createReadStream = function(file, options) {
            if (file !== path || !fs.existsSync(hold) || fs.existsSync(entered)) return createReadStream.call(fs, file, options);
            return createReadStream.call(fs, file, { ...options, fs: { open: fs.open, close: fs.close,
                read(fd, buffer, offset, length, position, done) {
                    if (!fs.existsSync(hold) || fs.existsSync(entered)) return fs.read(fd, buffer, offset, length, position, done);
                    const resume = () => {
                        if (fs.existsSync(hold)) return;
                        observer.close();
                        fs.read(fd, buffer, offset, length, position, done);
                    };
                    const observer = fs.watch(scratch, resume);
                    try { fs.writeFileSync(entered, 'entered', { flag: 'wx' }); }
                    catch (error) {
                        observer.close();
                        if (error.code === 'EEXIST') return fs.read(fd, buffer, offset, length, position, done);
                        throw error;
                    }
                    resume();
                },
            } });
        };
        syncBuiltinESMExports();
    `, { mode: 0o600 });
    env.NODE_OPTIONS += ` --import=${pathToFileURL(preload).href}`;

    const replacement = join(scratch, 'replacement');
    const replacementSessions = join(replacement, 'sessions');
    const replacementThread = randomUUID();
    await mkdir(replacementSessions, { mode: 0o700, recursive: true });
    await writeFile(join(replacementSessions, 'rollout-replacement.jsonl'), [
        JSON.stringify({ type: 'session_meta', timestamp, payload: { id: replacementThread } }),
        record(28, 3, replacementThread), '',
    ].join('\n'), { mode: 0o600 });
    const append = (input, output) => appendFile(nativeLog, record(input, output) + '\n');
    return { workspace, vendor, sourceRoots: [env.CODEX_HOME, sessions], replacementRoots: [replacement, replacementSessions],
        release: () => rename(held, nativeLog), append, holdRead: async () => {
            await writeFile(hold, 'armed', { flag: 'wx', mode: 0o600 });
            await append(16, 1);
            await waitFor(() => readFile(entered).then(() => true, () => false), {
                timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'old_native_source_read',
            });
        }, releaseRead: () => unlink(hold).catch(error => { if (error.code !== 'ENOENT') throw error; }) };
};

function widget(layout, id) {
    const preset = createUsageWidgetPresets().find(preset => preset.id === layout);
    assert(preset, 'stock_usage_layout_missing');
    const entry = flattenWidgetLayoutWidgetsV1(preset.items).find(({ instance }) =>
        instance.definition.kind === 'builtin' && instance.definition.id === id);
    assert(entry, 'stock_usage_widget_missing');
    return `usage-area.widget.${entry.instance.id}`;
}

async function open(page, layout) {
    const url = new URL('/settings/usage', app);
    url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', layoutId: layout, period: '7days' });
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    assert(response?.ok() && new URL(page.url()).origin === app.origin, 'wrong_loaded_app');
    await waitForAuthenticatedRouteUi({ page, expectedPathname: '/settings/usage', requiredTestIds: ['usage-page.header'],
        reloadOnFailure: false });
}

async function switchAccount(browser, serverId, originalAccount, originalAuth) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    const page = await context.newPage();
    const go = path => {
        const url = new URL(path, app);
        url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0' });
        return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    };
    const restore = async (seed, expectedAccount) => {
        await go('/restore/manual');
        // The restore navigates as soon as the profile arrives, so the reply is read on its way through.
        const profilePath = url => url.origin === home.origin && url.pathname === '/v1/account/profile';
        let restored;
        const readProfile = async route => {
            const response = await route.fetch();
            if (response.ok()) restored = (await response.json()).id;
            await route.fulfill({ response });
        };
        await page.route(profilePath, readProfile);
        try { await page.getByTestId('restore-manual-secret-input').fill(formatRecoveryKey(seed)); }
        catch { throw new Error('account_recovery_input_unavailable'); }
        await page.getByTestId('restore-manual-submit').click();
        await page.waitForURL(url => !url.pathname.startsWith('/restore'), { timeout: 120_000 });
        await expect.poll(() => restored, { message: 'mounted_profile_did_not_change_account', timeout: 60_000 }).toBe(expectedAccount);
        await page.unroute(profilePath, readProfile);
        const skip = page.getByTestId('onboarding-showcase-story-skip').filter({ visible: true });
        if (await skip.isVisible()) await skip.click();
    };
    let disposable;
    const request = (path, method = 'GET', body) => fetch(new URL(path, home), { method,
        headers: { authorization: `Bearer ${disposable.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    let failure;
    try {
        const hero = page.getByTestId(`${widget('overview', 'usage_period_summary')}.body.hero-value`);
        await restore(originalAuth.accountSigningSeed, originalAccount);
        await open(page, 'overview');
        await expect(hero).toHaveText('102', { timeout: 45_000 });

        disposable = await createTestAuth(home.origin);
        disposable = (await createPqEnrolledTestAccount(home.origin, serverId, disposable)).auth;
        const owner = await request('/v1/account/profile');
        assert(owner.ok, 'second_account_unavailable');
        const { id } = await owner.json();
        assert(typeof id === 'string' && id && id !== originalAccount, 'second_account_identity_missing');

        await go('/settings/account');
        await page.getByTestId('settings-account-logout').click({ timeout: 60_000 });
        const approval = page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
        const welcome = page.getByTestId('welcome-decision-panel').filter({ visible: true });
        await expect(approval.or(welcome).first()).toBeVisible({ timeout: 60_000 });
        if (await approval.isVisible()) await approval.click();
        await expect(welcome).toBeVisible({ timeout: 60_000 });

        await restore(disposable.accountSigningSeed, id);

        const delivery = page.waitForResponse(response => response.ok() && accountingPath(new URL(response.url()))
            && response.request().method() === 'POST', { timeout: 90_000 });
        void delivery.catch(() => undefined);
        await open(page, 'overview');
        const { authorization } = await (await delivery).request().allHeaders();
        assert(authorization, 'mounted_accounting_credential_missing');
        const receipt = await fetch(new URL('/v1/account/profile', home), { headers: { authorization } });
        assert(receipt.ok && (await receipt.json()).id === id, 'mounted_accounting_account_did_not_change');
        const empty = await request('/v2/usage/query', 'POST', {
            dateRange: { startMs: Date.now() - 86_400_000, endMs: Date.now() + 1_000 },
        });
        assert(empty.ok && (await empty.json()).totals.tokens.total === 0, 'second_account_read_nonzero');
        await expect.poll(async () => !(await hero.isVisible()) || (await hero.innerText()) === '0', {
            timeout: 45_000,
        }).toBe(true);
        emit('same_tab_account_changed', { signedTotal: 0, mountedPreviousAccountRetired: true });
    } catch (error) {
        failure = error;
    } finally {
        try { await context.close(); }
        catch (error) { emit('fixture_retirement_failed', { owner: 'switch_browser_context' }); failure ??= error; }
        if (disposable) {
            try {
                const retired = await request(ACCOUNT_ERASURE_HTTP_PATH_V1, 'POST', { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 });
                assert(retired.status === 200 && (await request('/v1/account/profile')).status === 401,
                    'second_account_erasure_unconfirmed');
            } catch (error) { emit('fixture_retirement_failed', { owner: 'second_account' }); failure ??= error; }
        }
    }
    if (failure) throw failure;
}

async function prepareWidgetRefresh({ native, accountId, serverId, machineId, cli, act, ownedSessions }) {
    const born = await cli('session', 'create', '--agent', 'claude', '--path', native.workspace, '--machine-id', machineId,
        '--server-id', serverId, '--title', 'Usage disposable Refresh', '--terminal-json', '{"mode":"plain"}');
    const sessionId = born.data?.session?.id ?? born.data?.data?.sessionId ?? born.data?.sessionId;
    assert(born.ok && sessionId, 'native_widget_session_not_created');
    ownedSessions.add(sessionId);
    const area = { serverId, accountId, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } };
    const layoutList = 'widgets.area.layout.list';
    const list = WidgetInstanceActionOutputSchemasV1[layoutList].parse(await act(layoutList, { surface: area }));
    const surface = list.layouts.find(row => row.surface.owner.layoutId === 'overview')?.surface;
    assert(surface, 'overview_missing_from_widget_owner');
    const layout = WidgetSurfaceReadV1Schema.parse(await act(WIDGET_ITEM_LIST_ACTION_ID_V1, { surface }));
    const instanceId = layout.instances.find(({ instance }) => instance.definition.kind === 'builtin'
        && instance.definition.id === 'usage_period_summary')?.instance.id;
    assert(instanceId, 'native_widget_not_available');
    const ref = { surface, instanceId };

    async function refresh() {
        const id = randomUUID();
        await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, reply: 'none', message: JSON.stringify({
            id, name: 'action_execute', arguments: { actionId: WIDGET_REFRESH_ACTION_ID_V1, input: { ref } },
        }) }, true);
        let event;
        await waitFor(async () => Boolean(event = await readFakeClaudeSessionMcpToolOutcome(native.vendor.logPath, id)),
            { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, context: 'widget_session_mcp_delivery' });
        assert(event?.result, 'widget_session_mcp_receipt_missing');
        const unpack = output => {
            const execution = output?.execution ?? output?.liveExecution ?? output;
            return execution?.result?.data ?? execution?.result ?? execution?.data ?? execution;
        };
        let raw = parseToolJson(event.result);
        let receipt = unpack(raw);
        if (receipt?.kind === 'approval_request_created') {
            raw = await act(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: receipt.artifactId, decision: 'approve' }, true);
            receipt = unpack(raw);
        }
        return { receipt, code: receipt?.errorCode ?? raw?.errorCode ?? raw?.error?.code };
    }
    return { refresh, ref };
}

async function exercise({ page, native, machineId, signedAccounting, widgetRefresh }) {
    const hero = page.getByTestId(`${widget('overview', 'usage_period_summary')}.body.hero-value`);
    const retry = page.getByTestId('usage-page.header.retry').or(page.getByTestId('usage-page.unread.retry'))
        .filter({ visible: true }).first();
    let injected = 0;
    const fault = route => {
        if (route.request().method() !== 'POST') return route.continue();
        injected += 1;
        return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': app.origin }, json: { error: 'service_unavailable' } });
    };
    const sourceTab = await page.context().newPage();
    try {
        await page.route(accountingPath, fault);
        await open(page, 'overview');
        await expect(retry).toBeVisible({ timeout: 45_000 });
        await expect(hero).toBeHidden();
        assert(injected > 0);
        assert.deepEqual(await signedAccounting(), { events: 0, tokens: 0 });
        emit('cold_usage_awaits_native_input', { signedEvents: 0, visibleNumber: false, retry: true });
        await native.release();
        await open(sourceTab, 'sources');
        const add = sourceTab.getByRole('button', { name: /^Add: Codex,/i })
            .and(sourceTab.locator(`[data-testid*=".body.machine.${machineId}.source."][data-testid$=".add"]`))
            .filter({ visible: true });
        await expect(add).toHaveCount(1, { timeout: 55_000 });
        await add.click();
        const confirmation = sourceTab.getByRole('dialog').or(sourceTab.getByRole('alertdialog')).filter({ visible: true }).last();
        await expect(confirmation.getByText('Allow or stop usage collection', { exact: false }).first()).toBeVisible();
        await confirmation.getByTestId('actions.confirmation-review.decision-approve')
            .or(confirmation.getByTestId('web-modal-confirm')).filter({ visible: true }).last().click();
        await expect(confirmation).toBeHidden();
        await expect.poll(signedAccounting, { timeout: 55_000 }).toEqual({ events: 1, tokens: 64 });
    } finally {
        await page.unroute(accountingPath, fault);
        await sourceTab.close();
    }
    await retry.click();
    await expect(hero).toHaveText('64', { timeout: 45_000 });
    await expect(page.getByTestId(`usage-area.widget.${widgetRefresh.ref.instanceId}.body.hero-value`)).toHaveText('64');
    const saved = page.waitForResponse(response => accountingPath(new URL(response.url()))
        && response.request().method() === 'POST' && response.ok(), { timeout: 45_000 });
    void saved.catch(() => undefined);
    const refreshed = await widgetRefresh.refresh();
    const refreshResult = WidgetInstanceActionOutputSchemasV1[WIDGET_REFRESH_ACTION_ID_V1].parse(refreshed.receipt);
    assert.deepEqual(refreshResult.ref, widgetRefresh.ref);
    emit('signed_session_refresh', { actualMountedWidget: true, accountingStatus: (await saved).status() });

    await native.append(4, 3);
    await expect(hero).toHaveText('71', { timeout: 45_000 });
    assert.deepEqual(await signedAccounting(), { events: 2, tokens: 71 });
    emit('native_source_retry_and_wake', { signedFirst: 64, mountedFirst: 64, signedWake: 71, mountedWake: 71 });

    try {
        await page.route(accountingPath, fault);
        const failed = await widgetRefresh.refresh();
        assert.equal(failed.code, 'usage_query_failed');
        await expect(retry).toBeVisible({ timeout: 45_000 });
        await expect(hero).toHaveText('71');
    } finally { await page.unroute(accountingPath, fault); }
    await retry.click();
    await expect(retry).toBeHidden({ timeout: 45_000 });
    await expect(hero).toHaveText('71');
    emit('warm_usage_retained_through_retry', { signedMcpFailure: true, mounted: 71 });
}

async function replaceRoot({ page, native, serverId, machineId, signedAccounting, act }) {
    const readSources = async () => UsageSourcesActionListV1Schema.parse(await act(USAGE_SOURCE_GET_ACTION_ID,
        { serverId, machineId })).sources;
    const control = (view, sourceId, name) => view.locator(`[data-testid$=".body.machine.${machineId}.source.${sourceId}.${name}"]`)
        .filter({ visible: true });
    const opened = await page.context().newPage();
    let replaced;
    try {
        await open(opened, 'sources');
        const source = (await readSources()).find(row => native.sourceRoots.includes(row.root.path) && row.consent === 'enabled');
        assert(source, 'original_native_source_missing');
        try {
            await native.holdRead();
            assert.deepEqual(await signedAccounting(), { events: 2, tokens: 71 });
            await control(opened, source.sourceId, 'options').click({ timeout: 25_000 });
            await opened.getByText('Change folder', { exact: true }).filter({ visible: true }).last().click({ timeout: 20_000 });
            await opened.getByTestId('web-prompt-input').fill(native.replacementRoots[0]);
            await opened.getByTestId('web-prompt-confirm').click();
            await expect(opened.getByTestId('web-prompt-input')).toBeHidden({ timeout: 40_000 });
            await expect.poll(async () => {
                const rows = await readSources();
                replaced = rows.find(row => native.replacementRoots.includes(row.root.path));
                return Boolean(replaced && replaced.sourceId !== source.sourceId && replaced.consent === 'disabled'
                    && !rows.some(row => row.sourceId === source.sourceId && row.consent === 'enabled'));
            }, { timeout: 50_000 }).toBe(true);
        } finally { await native.releaseRead(); }
        await opened.close();
        const cold = await page.context().newPage();
        try {
            await cold.setViewportSize({ width: 390, height: 844 });
            await cold.emulateMedia({ colorScheme: 'dark' });
            await open(cold, 'sources');
            const add = control(cold, replaced.sourceId, 'add');
            await expect(add).toBeVisible({ timeout: 45_000 });
            await native.append(12, 1);
            assert.deepEqual(await signedAccounting(), { events: 2, tokens: 71 });
            await add.click();
            const confirmation = cold.getByRole('dialog').or(cold.getByRole('alertdialog')).filter({ visible: true }).last();
            await confirmation.getByTestId('actions.confirmation-review.decision-approve')
                .or(confirmation.getByTestId('web-modal-confirm')).filter({ visible: true }).last().click();
            await expect(confirmation).toBeHidden();
            await expect.poll(signedAccounting, { timeout: 55_000 }).toEqual({ events: 3, tokens: 102 });
            emit('native_root_retired_with_read_held', { coldReplacement: true, retiredDelta: 0, replacementDelta: 31 });
        } finally { await cold.close(); }
    } finally { await opened.close(); }
}

try {
    await withLiveUsageAccount({ app, home, label, emit, prepareDaemon }, async ({ auth, accountId, serverId,
        machineId, act, cli, ownedSessions, prepared }) => {
        const signedAccounting = async () => {
            const result = UsageQueryBatchResultSchema.parse(await act(USAGE_QUERY_ACTION_ID_V1, { queries: [{
                machines: [machineId], period: { relative: '7days' }, includeAccounting: true, includeComparison: false,
                includeQuota: false, includeQuotaHistory: false, includeSessionEvidence: false, includeWorkEvidence: false,
            }] })).results[0];
            assert(result?.accounting && result.sources.some(source => source.source === 'accounting' && source.status === 'available'),
                'signed_accounting_unavailable');
            return { events: result.accounting.coverage.sources.reduce((sum, row) => sum + row.eventCount, 0), tokens: result.accounting.totals.tokens.total };
        };
        await withManagedUsageBrowser(`${label}-source`, emit, async browser => {
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
            const page = await context.newPage();
            await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                auth, serverUrl: home.origin, serverIdentityId: serverId, mode: 'dataKey', storageScope: label,
            }));
            const widgetRefresh = await prepareWidgetRefresh({ native: prepared, accountId, serverId, machineId, cli, act, ownedSessions });
            await exercise({ page, native: prepared, machineId, signedAccounting, widgetRefresh });
            await replaceRoot({ page, native: prepared, serverId, machineId, signedAccounting, act });
        });
        await withManagedUsageBrowser(`${label}-switch`, emit, browser => switchAccount(browser, serverId, accountId, auth));
    });
} catch (error) {
    const check = /^([a-z][a-z0-9_]+)$/u.exec(error?.message ?? '')?.[1];
    emit('journey_failed', { check, message: String(error?.message).split('\n').slice(0, 6).join(' | ').slice(0, 500), at: /native-source\.spec\.mjs:\d+/u.exec(error?.stack ?? '')?.[0] });
    process.exitCode = 1;
}
emit('usage_native_source', { appSha: values['app-sha'], passed: process.exitCode !== 1 });
