import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import {
    CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID,
    SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { MachineAccessGrantsListResultV1Schema, MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { FriendsMutationResponseSchema } from '@happier-dev/protocol/social/friends';
import { WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets';
import { UsageQueryBatchResultSchema } from '../../../../protocol/src/usage/projectUsageQueryDelivery.ts';
import { USAGE_QUERY_ACTION_ID_V1 } from '../../../../protocol/src/usage/usageActionIdsV1.ts';
import { parseMcpActionExecuteResult } from '../../../src/testkit/externalMcp.ts';
import {
    createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeSessionMcpToolOutcome,
} from '../../../src/testkit/fakeClaude.ts';
import { unwrapLiveUsageSignedAction, withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { convertLiveUsageAccountToPlain } from '../../../src/testkit/liveQa/usageLivePlainAccount.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { resolveUsageMeasuredTokens } from '../../../../protocol/src/usage/usageAggregation.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { createSessionFromNewSessionComposer, reloadCreatedSessionFromNewSessionComposer } from '../../../src/testkit/uiE2e/createSessionFromNewSessionComposer.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: { 'app-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' }, 'home-sha': { type: 'string' }, 'account-mode': { type: 'string', default: 'e2ee' },
    /** Attach one client to a browser someone else owns instead of starting a managed one. */
    'browser-cdp': { type: 'string' } } });
const app = new URL(values['app-url']);
const home = new URL(values['home-url']);
assert.equal(home.protocol, 'https:');
for (const url of [app, home]) assert(!url.username && !url.password && url.href === `${url.origin}/`);
assert.match(values['app-sha'], /^[0-9a-f]{40}$/u);
assert.match(values['home-sha'], /^[0-9a-f]{40}$/u);
const accountMode = values['account-mode'];
assert(accountMode === 'e2ee' || accountMode === 'plain');
const label = `usage-ar4-${accountMode}-${randomUUID()}`;
const authMode = accountMode === 'plain' ? 'tokenOnly' : 'dataKey';
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const foreignMarker = 'second-person';
// The second person's messages leave out the cache fields, as some gateways do. Each of their turns must still count once.
const turnUsage = [{ prompt: foreignMarker, input_tokens: 2003, output_tokens: 108, omitCacheFields: true }, { prompt: '', input_tokens: 1201, output_tokens: 156 }];
const [foreignTurnTokens, ownerTurnTokens] = turnUsage.map(rule => rule.input_tokens + rule.output_tokens);
const customAgentId = 'usage-second-person';
const layoutCreate = 'widgets.area.layout.create';
const layoutSelect = 'widgets.area.layout.select';
const layoutList = 'widgets.area.layout.list';

function observeAppMetroRevision(context, role) {
    const observed = new Set();
    context.on('response', response => {
        if (new URL(response.url()).origin !== app.origin) return;
        const revision = response.headers()['x-metro-delta-id'];
        if (!/^[a-f0-9]{8,40}$/u.test(revision ?? '') || observed.has(revision)) return;
        observed.add(revision);
        emit('app_metro_revision', { role, revision });
    });
}


/** Wait for the document before querying it: a query sent while it loads can lose its reply and never settle. */
async function openAppRoute(page, url, testIds) {
    const response = await page.goto(url.href, { waitUntil: 'load', timeout: 120_000 });
    assert.equal(response?.status(), 200, 'App route unavailable');
    for (const testId of testIds) await expect(page.getByTestId(testId).filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
}

async function prepareDaemon({ scratch, env }) {
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false, turnUsage });
    Object.assign(env, { HAPPIER_CLAUDE_PATH: vendor.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: vendor.configDir, HAPPIER_LOG_LEVEL: 'debug',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
    return vendor;
}

async function establishFixtureFriendship(owner, foreign) {
    // The Home permits direct Machine grants to active friends. Both endpoints
    // belong to this replay and use their ordinary signed-in Account API.
    for (const account of [owner, foreign]) {
        const username = `ar4_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        const response = await account.request('/v1/account/username', 'POST', { username });
        assert.equal(response.status, 200, 'Disposable Account username refused');
    }
    const add = async (from, to, status) => {
        const response = await from.request('/v1/friends/add', 'POST', { uid: to.accountId });
        assert.equal(response.status, 200, 'Disposable friendship refused');
        const { user } = FriendsMutationResponseSchema.parse(await response.json());
        assert.equal(user?.id, to.accountId);
        assert.equal(user.status, status);
    };
    await add(owner, foreign, 'requested');
    await add(foreign, owner, 'friend');
}

function fixtureReporter(browser, role) {
    let disposableAccountId;
    return {
        async prepareAccount(account) {
            disposableAccountId = account.accountId;
            if (accountMode !== 'plain') return;
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
            observeAppMetroRevision(context, `${role}-convert`);
            try {
                const page = await context.newPage();
                const storageScope = `${label}-${role}-convert`;
                await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                    auth: account.auth, serverUrl: home.origin, serverIdentityId: account.serverId, mode: 'dataKey', storageScope,
                }));
                const url = new URL('/settings/account/security', app);
                url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: storageScope });
                await openAppRoute(page, url, ['settings-account-encryption-mode']);
                await convertLiveUsageAccountToPlain({ page, home, request: account.request });
                emit('disposable_plain_account_verified', { role });
            } finally { await context.close(); }
        },
        emit(step, facts) {
            const refusedErasure = step === 'fixture_retirement_failed' && facts?.owner === 'account' && facts.stage === 'erasure';
            emit(step, { ...facts, role, ...(refusedErasure ? { accountId: disposableAccountId } : {}) });
        },
    };
}

const withoutIds = text => text.replace(/[A-Za-z0-9_-]{16,}/gu, '*');

/** Say what the App showed when a step failed. Ids are masked; the screenshot stays in the private run log. */
async function recordPageFailure(page, role, refusals, cause) {
    const state = await page.evaluate(() => ({ path: location.pathname, text: document.body.innerText.slice(0, 1_500),
        sessionComposers: document.querySelectorAll('[data-testid="session-composer-input"]').length,
        ids: [...document.querySelectorAll('[data-testid]')].map(node => node.dataset.testid)
            .filter(id => /error|fail|notice|refus|toast|dialog|status/iu.test(id)).slice(0, 20) })).catch(() => null);
    emit('app_step_failed', { role, refusals, ...(cause && { cause: withoutIds(cause.message).slice(0, 900) }), ...(state && { path: withoutIds(state.path), text: withoutIds(state.text),
        sessionComposers: state.sessionComposers, ids: state.ids.map(withoutIds) }) });
    const image = await page.screenshot({ type: 'jpeg', quality: 45, timeout: 20_000 }).catch(() => null);
    if (image) console.log(`PRIVATE_SCREENSHOT ${image.toString('base64')}`);
}

/**
 * An encrypted person's Session on someone else's Machine can't borrow that Machine's Agent sign-in,
 * so they save a custom Agent that needs none, as they would in Settings.
 */
async function saveCustomAgent(page, storageScope, logPath) {
    const settings = new URL('/settings/agents', app);
    settings.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: storageScope });
    await openAppRoute(page, settings, ['settings-agents-collection.addCustomAcp']);
    const editor = name => page.getByTestId(`settings.acpCatalog.backendEditor.${name}`);
    await page.getByTestId('settings-agents-collection.addCustomAcp').click();
    await page.getByTestId('dropdown-option-acp').click();
    await editor('title').fill('Second person Agent');
    await editor('editId').click();
    await editor('id').fill(customAgentId);
    await editor('name').fill(customAgentId);
    await editor('command').fill(process.execPath);
    const stub = join(repoRootDir(), 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs');
    const args = [stub, '--session-commands', logPath, turnUsage[0].input_tokens, turnUsage[0].output_tokens];
    for (const [index, value] of args.entries()) {
        await editor('args.add').click();
        await editor(`args.item.${index}`).fill(String(value));
    }
    await editor('save').click();
    await expect(page).toHaveURL(url => url.pathname.endsWith(`/settings/agents/custom/${customAgentId}`));
    emit('foreign_custom_agent_saved');
}

async function startForeignSessionFromApp(browser, foreign, machineId, startNotice, logPath) {
    emit('foreign_app_context_opening');
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    observeAppMetroRevision(context, 'foreign-start');
    try {
        const page = await context.newPage();
        emit('foreign_app_page_opened');
        const refusals = [];
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin === home.origin && response.status() >= 400 && refusals.length < 20) {
                refusals.push(`${response.request().method()} ${withoutIds(url.pathname)} ${response.status()}`);
            }
        });
        const storageScope = `${label}-foreign-start`;
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            auth: foreign.auth, serverUrl: home.origin, serverIdentityId: foreign.serverId, mode: authMode, storageScope,
        }));
        const newSessionUrl = new URL('/new', app);
        newSessionUrl.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: storageScope });
        const prompt = `Start a disposable Usage Session for the ${foreignMarker}.`;
        const scoped = startNotice === 'scoped';
        if (scoped) {
            await saveCustomAgent(page, storageScope, logPath)
                .catch(async error => { await recordPageFailure(page, 'foreign', refusals, error); throw error; });
            newSessionUrl.searchParams.set('backendTargetKey', buildBackendTargetKeyV2({ kind: 'agent',
                identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: customAgentId }));
        }
        const session = await createSessionFromNewSessionComposer({
            page, uiBaseUrl: app.origin, newSessionUrl: newSessionUrl.href, exactOrigin: true, machineId, ...(scoped ? {} : { agentId: 'claude' }), prompt,
            async confirmStart() {
                emit('foreign_start_submitted');
                const title = page.getByText(scoped ? /^Start on .+['’]s Machine\?$/u : /^Use your Account on .+['’]s Machine\?$/u);
                const disclosure = page.getByRole('dialog').filter({ has: title });
                await expect(disclosure).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
                emit('foreign_start_disclosure_visible', { notice: startNotice });
                await disclosure.getByRole('button', { name: scoped ? 'Start' : 'Continue', exact: true }).click();
                emit('foreign_present_user_confirmed_start', { notice: startNotice });
                // A docked start stays on Home and offers the new Session above the composer.
                await page.getByTestId('new-session-docked-open').filter({ visible: true }).first().click({ timeout: 180_000 });
            },
        }).catch(async error => { await recordPageFailure(page, 'foreign', refusals, error); throw error; });
        emit('foreign_session_mounted');
        if (accountMode === 'e2ee') {
            const transcript = page.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])');
            await expect(transcript.filter({ hasText: prompt })).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
            await reloadCreatedSessionFromNewSessionComposer({ page, session });
            await expect(transcript.filter({ hasText: prompt })).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
            emit('foreign_encrypted_session_prompt_reopened');
        }
        return session.sessionId;
    } finally { await context.close(); }
}

const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const { prepareCliSourceNativeCustody } = await source('apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs');
if (!values['browser-cdp']) await prepareCliSourceNativeCustody(repo, process.env, { sessionTargets: false });
const { resolveProcessCustodySupportExecutable } = await source('apps/cli/src/subprocess/supervision/processCustody.ts');
assert(resolveProcessCustodySupportExecutable(), 'Prepared process custody executable is unavailable to the CLI runtime');
emit('host_native_session_custody_ready');

async function withBrowser(run) {
    if (!values['browser-cdp']) return await withManagedUsageBrowser(label, emit, run);
    const endpoint = new URL(values['browser-cdp']);
    assert.equal(endpoint.hostname, '127.0.0.1');
    // The owner keeps the browser and its default context. This client closes only the contexts it opens.
    const browser = await chromium.connectOverCDP(endpoint.href);
    emit('shared_browser_connected');
    await run(browser);
}

async function readSignedUsage(act, startMs, session) {
    const result = UsageQueryBatchResultSchema.parse(await act(USAGE_QUERY_ACTION_ID_V1, { queries: [{
        period: { startMs, endMs: Date.now() }, ...(session ? { session } : {}), includeComparison: false, includeQuota: false, includeQuotaHistory: false,
        includeCoach: false, includeTranscriptEvidence: false, includeSessionEvidence: false, includeWorkEvidence: false }] }));
    const accounting = result.results[0]?.accounting;
    assert(accounting, 'Signed Usage accounting is missing');
    const { tokens, eventCount } = accounting.totals;
    // The page shows the measured whole; a reported total can hide a turn counted twice.
    return { reported: tokens.total, measured: resolveUsageMeasuredTokens(tokens).total, events: eventCount };
}

const totalLabels = tokens => [new Intl.NumberFormat('en-US').format(tokens),
    new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(tokens)];

/** Mount one person's Usage page and require their own total, never the other person's. */
async function expectMountedTotal(browser, person, role, startMs, own, other, sessionId) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    observeAppMetroRevision(context, `${role}-total`);
    try {
        const page = await context.newPage();
        const storageScope = `${label}-${role}-total`;
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            auth: person.auth, serverUrl: home.origin, serverIdentityId: person.serverId, mode: authMode, storageScope,
        }));
        const reads = [];
        page.on('response', async response => {
            const url = new URL(response.url());
            if (url.origin !== home.origin || !url.pathname.startsWith('/v2/usage/') || reads.length >= 40) return;
            const read = { path: withoutIds(url.pathname), status: response.status(), totals: [] };
            reads.push(read);
            const visit = value => {
                if (!value || typeof value !== 'object' || read.totals.length >= 12) return;
                if (value.totals?.tokens) read.totals.push({ events: value.totals.eventCount, reported: value.totals.tokens.total,
                    measured: resolveUsageMeasuredTokens(value.totals.tokens).total });
                for (const child of Object.values(value)) visit(child);
            };
            // The page's read arrives as JSON lines.
            for (const line of (await response.text().catch(() => '')).split('\n')) {
                try { visit(JSON.parse(line)); } catch { /* A blank separator. */ }
            }
            read.ownAccount = response.request().headers().authorization === `Bearer ${person.auth.token}`;
        });
        const usage = new URL('/settings/usage', app);
        usage.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: storageScope,
            layoutId: 'overview', metric: 'tokens', scope: JSON.stringify({ period: { startMs, endMs: Date.now() + 1_000 } }) });
        await openAppRoute(page, usage, ['usage-page.header']);
        const board = page.getByTestId('usage-page').filter({ visible: true }).first();
        const escaped = totalLabels(own).map(text => text.replaceAll('.', '[.]')).join('|');
        // A page total that differs from the signed read is a finding: record both sides, never adjust the expectation.
        const recordDifference = async () => emit('mounted_usage_differs', { role, signedAccount: await readSignedUsage(person.act, startMs),
            signedSession: await readSignedUsage(person.act, startMs, sessionId),
            homeReads: reads, mountedNumbers: [...new Set((await board.innerText()).match(/\d[\d,.]*K?/gu) ?? [])].slice(0, 40) });
        await expect(board.getByText(new RegExp(`(?<![\\d.,])(?:${escaped})(?![\\d.,])`, 'u')).filter({ visible: true }).first())
            .toBeVisible({ timeout: 120_000 }).catch(async error => { await recordDifference(); await recordPageFailure(page, role, [], error); throw error; });
        const text = await board.innerText();
        for (const wrong of totalLabels(other)) assert(!text.includes(wrong), `${role} Usage shows the other person's total`);
        emit('mounted_usage_total', { role, tokens: own, homeReads: reads });
    } finally { await context.close(); }
}

await withBrowser(async browser => {
    const version = await fetch(new URL('/v1/version', home), { redirect: 'error' });
    assert.equal(version.status, 200, 'Usage Home version unavailable');
    const { source_sha: homeSha } = await version.json();
    assert.equal(homeSha, values['home-sha'], 'Usage Home revision changed while awaiting Chromium');
    emit('usage_home_qualified', { homeSha });
    const ownerReport = fixtureReporter(browser, 'owner');
    await withLiveUsageAccount({ app, home, label, emit: ownerReport.emit, prepareDaemon, prepareAccount: ownerReport.prepareAccount }, async ({ auth, accountId, serverId, machineId, scratch, act,
        prepared: vendor, ownedSessions, request }) => {
        const foreignReport = fixtureReporter(browser, 'foreign');
        await withLiveUsageAccount({ app, home, label: `${label}-foreign`, emit: foreignReport.emit, prepareDaemon, prepareAccount: foreignReport.prepareAccount }, async foreign => {
            assert.notEqual(foreign.accountId, accountId);
            assert.notEqual(foreign.machineId, machineId);
            assert.equal(foreign.serverId, serverId);
            await establishFixtureFriendship({ request, accountId }, foreign);
            const executionTarget = { serverId, machineId };
            const principal = { kind: 'account', accountId: foreign.accountId };
            const grant = await request(`/v1/machines/${encodeURIComponent(machineId)}/access`, 'PUT', { principal, level: 'view' });
            assert.equal(grant.status, 200, 'Owner Machine grant request refused');
            const saved = MachineAccessMutationResultV1Schema.parse(await grant.json());
            assert.equal(saved.kind, 'saved', saved.code);
            if (saved.readiness === 'key_pending') {
                const prepared = await act('machines.access.prepareKeys', executionTarget, true);
                assert.equal(prepared.kind, 'prepared', 'Owner Machine recipient keys are unavailable');
            } else {
                assert.equal(saved.readiness, 'ready', 'Owner Machine grant is unavailable');
            }
            const requesterAccess = await foreign.request(`/v1/machines/${encodeURIComponent(machineId)}/access?includeAccessClass=1&includeGrantAccessClass=1`);
            assert.equal(requesterAccess.status, 200, 'Home requester Machine access read refused');
            const access = MachineAccessGrantsListResultV1Schema.parse(await requesterAccess.json());
            assert(!('kind' in access) && access.access.accessState === 'ready', 'Home did not confirm usable foreign Machine access');
            assert.equal(access.custodian.accountId, accountId);
            const startNotice = access.access.sessionStart === 'scoped' ? 'scoped' : access.access.effectiveAccessClass;
            assert(startNotice === 'scoped' || startNotice === 'full', 'Home did not project a recognized first-use notice');
            emit('foreign_machine_grant_ready', { notice: startNotice });
            const startMs = Date.now() - 1_000;

            for (const [actionId, mode] of [[CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, 'allowed'], [layoutCreate, 'allowed'], [layoutSelect, 'off']]) {
                await act('actions.policy.set', { actionId, audience: 'agent', mode }, true);
            }
            await foreign.act('actions.policy.set', { actionId: CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, audience: 'agent', mode: 'allowed' }, true);
            const ownerSession = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                executionTarget, directory: { kind: 'path', path: scratch }, terminal: { mode: 'plain' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                connectedServices: { v: 2, bindingsByServiceId: {} },
            }, true));
            assert.equal(ownerSession.type, 'success', ownerSession.code ?? 'Owner Session spawn refused');
            const ownerSessionId = ownerSession.sessionId;
            ownedSessions.add(ownerSessionId);
            emit('owner_session_started');
            const foreignSessionId = await startForeignSessionFromApp(browser, foreign, machineId, startNotice, vendor.logPath);
            // This Session runs on the owner's Machine, so the other person's own Machine must not address it.
            const actInForeignSession = async (id, fields) => unwrapLiveUsageSignedAction(await foreign.cli('actions', 'invoke', id,
                '--server-id', serverId, '--input-json', JSON.stringify(fields), '--yes'), id, foreignReport.emit);
            try {
            assert.notEqual(foreignSessionId, ownerSessionId);
            let foreignRefusal;
            emit('owner_and_foreign_sessions_started');
            async function sendCommand(run, sessionId, actionId, input, person = 'owner') {
                const id = randomUUID();
                const accepted = SessionMessageSendResultV1Schema.parse(await run(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                    sessionId, reply: 'none', localId: id,
                    message: JSON.stringify({ id, person, name: 'action_execute', arguments: { actionId, input } }),
                }, true));
                assert.equal(accepted.status, 'accepted', 'Session turn input refused');
                let event;
                // Both turns must reach the vendor controlled by the owner's enrolled Machine.
                await waitFor(async () => Boolean(event = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, id)), {
                    timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, context: 'observe the admitted Session MCP turn on the owner Machine',
                });
                return parseMcpActionExecuteResult(event.result);
            }
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
            observeAppMetroRevision(context, 'owner-usage');
            try {
                const page = await context.newPage();
                await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                    auth, serverUrl: home.origin, serverIdentityId: serverId, mode: authMode, storageScope: label,
                }));
                const usage = new URL('/settings/usage', app);
                usage.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: label, layoutId: 'overview' });
                await openAppRoute(page, usage, ['usage-page.header', 'usage-views.create']);
                emit('owner_usage_mounted');
                const surface = { serverId, accountId, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } };
                const list = async () => WidgetInstanceActionOutputSchemasV1[layoutList].parse(await act(layoutList, { surface })).layouts;
                const prior = await list();
                await page.getByTestId('usage-views.create').click();
                const name = 'Save this Usage view from the Session';
                await page.getByTestId('web-prompt-input').fill(name);
                const read = await sendCommand(act, ownerSessionId, CURRENT_UI_CONTEXT_READ_ACTION_ID, {});
                assert.equal(read.ok, true, 'mounted_commands_unavailable');
                const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(entry => entry.title === 'Create view');
                assert(command, 'mounted_create_view_command_missing');
                const input = { commandId: command.id };
                const refusal = await sendCommand(actInForeignSession, foreignSessionId, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, input, foreignMarker);
                emit('foreign_usage_command_answer', { ok: refusal.ok, errorCode: refusal.errorCode, phase: refusal.failureCause?.phase });
                assert.equal(refusal.ok, false, "The other person's Agent ran a command on the owner's page");
                foreignRefusal = refusal;
                await expect(page.getByTestId('web-prompt-input')).toHaveValue(name);
                expect(await list()).toEqual(prior);
                emit('foreign_usage_command_refused_without_side_effects');
                const outcome = await sendCommand(act, ownerSessionId, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, input);
                expect(outcome).toMatchObject({ ok: false, errorCode: 'action_disabled',
                    details: { actionId: layoutSelect, reason: 'disabled_by_settings', surface: 'agent' },
                    failureCause: { phase: 'action.policy', errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' },
                });
                await expect(page).toHaveURL(url => url.searchParams.get('layoutId') === 'overview');
                await page.reload({ waitUntil: 'load', timeout: 120_000 });
                await expect(page.getByTestId('usage-page.header').filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
                const added = (await list()).filter(row => !prior.some(previous => previous.artifactId === row.artifactId));
                expect(added).toHaveLength(1);
                expect(added[0]).toMatchObject({ name });
                emit('usage_layout_saved_with_typed_selection_refusal', { homeSha });
            } finally { await context.close(); }

            // Each person has their own turn size, so a stale, repeated or summed total can't pass for a right one.
            for (let extra = 0; extra < 3; extra += 1) await sendCommand(act, ownerSessionId, CURRENT_UI_CONTEXT_READ_ACTION_ID, {});
            await sendCommand(actInForeignSession, foreignSessionId, CURRENT_UI_CONTEXT_READ_ACTION_ID, {}, foreignMarker);
            const expected = { owner: 5 * ownerTurnTokens, foreign: 3 * foreignTurnTokens };
            const readTotals = async () => ({ owner: await readSignedUsage(act, startMs), foreign: await readSignedUsage(foreign.act, startMs) });
            let totals;
            await waitFor(async () => { totals = await readTotals(); return totals.owner.reported >= expected.owner && totals.foreign.reported >= expected.foreign; },
                { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 2_000, context: 'signed Usage totals for both people' })
                .finally(() => emit('signed_usage_totals', { ...totals, ownerTurnTokens, foreignTurnTokens, expected }));
            for (const person of ['owner', 'foreign']) {
                assert.equal(totals[person].reported, expected[person], `${person} is charged for exactly their own turns`);
                assert.equal(totals[person].measured, expected[person], `${person} measured total counts each turn once`);
            }
            await expectMountedTotal(browser, { auth, serverId, act }, 'owner', startMs, expected.owner, expected.foreign, ownerSessionId);
            await expectMountedTotal(browser, foreign, 'foreign', startMs, expected.foreign, expected.owner, foreignSessionId);
            // An encrypted person's Agent is refused before any page is looked up, so its code differs.
            expect(foreignRefusal).toMatchObject(startNotice === 'scoped'
                ? { ok: false, errorCode: 'target_unavailable' } : { ok: false, errorCode: 'unavailable', error: 'noClient' });
            } catch (error) {
                emit('journey_step_failed', { cause: withoutIds(String(error?.message)).slice(0, 900),
                    location: /usage-mounted-session-commands\.spec\.mjs:\d+:\d+/u.exec(error?.stack ?? '')?.[0] });
                throw error;
            } finally {
                // Reported beside the result. Retiring both Accounts also ends this Session.
                await actInForeignSession('session.stop', { sessionId: foreignSessionId })
                    .catch(error => emit('foreign_session_stop_failed', { cause: withoutIds(String(error?.message)).slice(0, 200) }));
            }
        });
    });
});
