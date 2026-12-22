import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_PERMISSION_RESPOND_ACTION_ID_V1,
    SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { USAGE_SESSION_EVIDENCE_PATH, UsageSessionEvidenceRequestSchema } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { parseMcpActionExecuteResult } from '../../../src/testkit/externalMcp.ts';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
    readFakeClaudeSessionMcpToolOutcome } from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { fetchSessionV2 } from '../../../src/testkit/sessions.ts';
import { setUsername } from '../../../src/testkit/socialFriends.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' },
} });
const app = new URL(new URL(values['bed-url']).origin);
const home = new URL(values['home-url']);
assert.equal(home.protocol, 'https:');
assert.equal(home.href, `${home.origin}/`);
assert.match(values['app-sha'] ?? '', /^[0-9a-f]{40}$/u, 'Supply the observed App source SHA');
emitAppBasis();
const label = `usage-public-turn-mask-${randomUUID()}`;
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
function emitAppBasis() {
    console.log(JSON.stringify({ step: 'app_pin', sha: values['app-sha'] }));
}
const timing = { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, failFast: true };

async function prepareDaemon({ scratch, env }) {
    const sessions = join(env.CODEX_HOME, 'sessions');
    await mkdir(sessions, { recursive: true, mode: 0o700 });
    const timestamp = new Date(Date.now() - 60_000).toISOString();
    const thread = randomUUID();
    const rows = [
        { type: 'session_meta', timestamp, payload: { id: thread } },
        { type: 'token_usage_record', timestamp, payload: { thread_id: thread, response_id: randomUUID(), model: 'gpt-5.4',
            usage: { input_tokens: 41, output_tokens: 23, total_tokens: 64 } } },
    ];
    await writeFile(join(sessions, 'rollout-usage-qa.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
    const workspace = join(scratch, 'turns');
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: workspace, scenario: 'permission-prompt-write',
        captureEnvironmentKeys: [], logFullStdin: false });
    const requesterWorkspace = join(scratch, 'requester');
    const requester = await createIsolatedFakeClaudeControlShim({ testDir: requesterWorkspace, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    Object.assign(env, { HAPPIER_CLAUDE_PATH: requester.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
    return { vendor, workspace, requester, requesterWorkspace };
}

async function open(page, path, params = {}) {
    const url = new URL(path, app);
    url.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', ...params });
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    assert(response?.ok(), 'app_document_unavailable');
    assert.equal(new URL(page.url()).origin, app.origin, 'wrong_loaded_app');
    if (path === '/settings/usage') {
        await waitForAuthenticatedRouteUi({ page, expectedPathname: path, requiredTestIds: ['usage-page.header'], reloadOnFailure: false });
    }
}

async function admitNativeAccounting(page, machineId, request) {
    const read = async () => {
        const response = await request('/v2/usage/query', 'POST', {
            dateRange: { startMs: Date.now() - 86_400_000, endMs: Date.now() + 1_000 }, filters: { machineIds: [machineId] },
        });
        assert.equal(response.status, 200, 'signed_usage_query_failed');
        return UsageAnalyticsQueryResponseSchema.parse(await response.json()).totals.tokens.total;
    };
    assert.equal(await read(), 0, 'native_usage_published_before_consent');
    await open(page, '/settings/usage', { layoutId: 'sources', period: '7days' });
    const add = page.getByRole('button', { name: /^Add: Codex,/i })
        .and(page.locator(`[data-testid*=".body.machine.${machineId}.source."][data-testid$=".add"]`)).filter({ visible: true });
    await expect(add).toHaveCount(1, { timeout: 65_000 });
    await add.click();
    const modal = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ visible: true }).last();
    await expect(modal.getByText('Allow or stop usage collection', { exact: false }).first()).toBeVisible();
    await modal.getByTestId('actions.confirmation-review.decision-approve').or(modal.getByTestId('web-modal-confirm'))
        .filter({ visible: true }).last().click();
    await expect(modal).toBeHidden({ timeout: 35_000 });
    await expect.poll(read, { timeout: 55_000 }).toBe(64);
    emit('native_accounting_available', { signedTotal: 64 });
}

async function createTurnEvidence({ act, auth, request, prepared: { vendor, workspace }, machineId, serverId, ownedSessions }) {
    const born = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: workspace }, terminal: { mode: 'plain' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
        environmentVariables: { HAPPIER_CLAUDE_PATH: vendor.executablePath, CLAUDE_CONFIG_DIR: vendor.configDir,
            HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: join(workspace, 'owned-note.txt') },
    }));
    assert.equal(born.type, 'success', 'permission_session_spawn_refused');
    const { sessionId } = born;
    ownedSessions.add(sessionId);
    const read = () => fetchSessionV2(home.origin, auth.token, sessionId);
    const observedTurns = [];
    for (const decision of ['allow', 'deny', 'hold']) {
        const sent = await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, reply: 'none',
            message: 'Ask to write the owned QA note.', localId: randomUUID() });
        assert.equal(sent.status, 'accepted', 'permission_turn_input_refused');
        let turnId;
        let requestId;
        await waitFor(async () => {
            turnId = (await read()).latestTurnId;
            if (!turnId || observedTurns.includes(turnId)) return false;
            const status = SessionStatusActionResultV1Schema.parse(await act(SESSION_STATUS_GET_ACTION_ID_V1,
                { sessionId, live: true }, true));
            const requests = status.pendingRequests?.filter(row => row.kind === 'permission' && row.turnId === turnId) ?? [];
            assert(requests.length <= 1, 'permission_turn_duplicate_requests');
            requestId = requests[0]?.requestId;
            return Boolean(requestId);
        }, { ...timing, context: 'observe exact signed permission request' });
        observedTurns.push(turnId);
        if (decision === 'hold') break;
        await act(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, { sessionId, requestId, turnId, decision }, true);
        await waitFor(async () => {
            const turn = await read();
            return turn.latestTurnId === turnId && turn.latestTurnStatus === 'completed';
        }, { ...timing, context: 'permission choice settles original turn' });
    }
    const response = await request(`/v1/sessions/${encodeURIComponent(sessionId)}/turns`);
    assert.equal(response.status, 200, 'permission_native_turns_unavailable');
    const { turns } = SessionTurnsProjectionV1Schema.parse(await response.json());
    const [cropped, closed, held] = observedTurns.map(turnId => turns.find(turn => turn.turnId === turnId));
    assert(cropped?.status === 'completed' && closed?.status === 'completed' && held?.terminalAt === undefined
        && (held?.status === 'waiting' || held?.status === 'in_progress'), 'native_turn_states_missing');
    const period = { startMs: cropped.startedAt + 1, endMs: held.startedAt + 1 };
    const durationMs = closed.terminalAt - closed.startedAt;
    assert(cropped.terminalAt > period.startMs && closed.startedAt > period.startMs
        && durationMs > 0 && held.startedAt > closed.terminalAt, 'native_turn_bounds_invalid');
    return { sessionId, period, durationMs };
}

async function verifySignedPrivacy({ act, prepared: { requester, requesterWorkspace }, serverId, machineId, ownedSessions },
    { sessionId, period }) {
    const caller = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: requesterWorkspace }, terminal: { mode: 'plain' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
    }));
    assert.equal(caller.type, 'success', 'privacy_requester_spawn_refused');
    ownedSessions.add(caller.sessionId);
    assert(caller.sessionId !== sessionId, 'privacy_requester_must_differ');
    const id = randomUUID();
    const input = { queries: [{ session: sessionId, period, includeAccounting: true, includeComparison: false, includeQuota: false,
        includeQuotaHistory: false, includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: true }] };
    await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: caller.sessionId, reply: 'none',
        message: JSON.stringify({ id, name: 'action_execute', arguments: { actionId: USAGE_QUERY_ACTION_ID_V1, input } }) }, true);
    let event;
    await waitFor(async () => Boolean(event = await readFakeClaudeSessionMcpToolOutcome(requester.logPath, id)),
        { ...timing, context: 'signed privacy requester delivery' });
    assert(event?.result, 'signed_privacy_receipt_missing');
    const result = parseMcpActionExecuteResult(event.result);
    assert(result.ok, 'signed_privacy_query_refused');
    const { results: [slice] } = UsageQueryBatchResultSchema.parse(result.result);
    assert(slice.sources.some(({ source, status }) => source === 'accounting' && status === 'available'), 'signed_accounting_unavailable');
    const detail = slice.howYouWork;
    assert(detail?.detailStatus === 'unknown' && detail.runLengths == null && detail.permissions == null, 'signed_private_detail_disclosed');
    emit('signed_privacy', { accountingAvailable: true, privateDetailUnknown: true });
}

async function verifyPrivateChart(page, { sessionId, period, durationMs }) {
    const delivery = page.waitForResponse(response => {
        const url = new URL(response.url());
        if (!response.ok() || url.origin !== home.origin || url.pathname !== USAGE_SESSION_EVIDENCE_PATH) return false;
        const parsed = UsageSessionEvidenceRequestSchema.safeParse(response.request().postDataJSON());
        return parsed.data?.requests.some(({ query, sessionIds }) => {
            const subjects = sessionIds ?? (typeof query.session === 'string' ? [query.session] : query.session);
            return query.includeSessionEvidence && query.population !== 'public_eligible_personal'
                && query.period.startMs === period.startMs && query.period.endMs === period.endMs
                && subjects?.length === 1 && subjects[0] === sessionId;
        });
    }, { timeout: 55_000 });
    void delivery.catch(() => {});
    await open(page, '/settings/usage', { layoutId: 'how-you-work', period: '7days', scope: JSON.stringify({ session: sessionId, period }) });
    await delivery;
    const chart = page.locator('[data-testid$=".runLengthChart"]').filter({ visible: true }).first();
    await expect(chart).toBeVisible({ timeout: 55_000 });
    const chartId = await chart.getAttribute('data-testid');
    const frameId = chartId?.split('.body.')[0];
    assert(frameId && frameId !== chartId, 'mounted_chart_frame_missing');
    await page.getByTestId(frameId).hover();
    await page.getByTestId(`${frameId}.menuTrigger`).click();
    const valuesMenu = page.locator('[data-testid^="values"]').filter({ visible: true });
    await expect(valuesMenu).toHaveCount(1);
    await valuesMenu.click();
    const reading = chart.locator('[data-testid$=".runLengthChart-reading"]');
    await expect(reading).toBeVisible({ timeout: 15_000 });
    const text = await reading.innerText();
    assert(/\b1 closed/i.test(text) && /\b1 still running/i.test(text) && /crossing the period boundary \(1\)/i.test(text),
        'mounted_turn_classes_incomplete');
    await expect(chart.locator('[data-testid$=".runLengthChart-values"]').getByRole('row', {
        name: new RegExp(`\\(ms\\): ${durationMs}(,|$)`),
    })).toHaveCount(1);
    emit('private_turn_chart', { closed: 1, open: 1, cropped: 1, exactNativeDuration: true });
}

async function verifyPublicMask(page, { auth, request }, durationMs) {
    await setUsername(home.origin, auth.token, `qa${randomBytes(6).toString('hex')}`);
    const openEditor = async testId => {
        await open(page, '/settings/account/public-profile');
        await page.getByTestId(testId).click({ timeout: 60_000 });
        await page.getByTestId('public-profile-editor-public-data').click({ timeout: 35_000 });
    };
    const row = page.getByTestId('public-data-row-sessionDurations');
    const durationSwitch = row.and(page.getByRole('switch')).or(row.getByRole('switch')).filter({ visible: true });
    await openEditor('settings-public-profile-preview');
    await expect(durationSwitch).toHaveAttribute('aria-checked', 'false');
    await durationSwitch.press('Space');
    await expect(durationSwitch).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await page.getByTestId('public-profile-editor-submit').filter({ visible: true }).click({ timeout: 30_000 });
    await page.getByTestId('public-profile-review-confirm').filter({ visible: true }).click({ timeout: 55_000 });
    await expect(page.getByTestId('public-profile-editor-copy-link')).toBeVisible({ timeout: 60_000 });
    const owner = await request('/v1/account/public-profile');
    const { context } = await owner.json();
    assert(owner.ok && context?.handle, 'published_profile_owner_missing');
    const url = new URL(`/v1/public/profiles/${encodeURIComponent(context.handle)}`, home);
    const read = async () => {
        const response = await fetch(url, { cache: 'no-store', redirect: 'error' });
        const body = await response.json();
        const facts = body.view?.snapshot?.facts ?? {};
        const durations = Array.isArray(facts.sessionDurations) ? facts.sessionDurations : [];
        return { published: response.ok && body.kind === 'published', hasDurations: Object.hasOwn(facts, 'sessionDurations'),
            count: durations.length, hasOwnedDuration: durations.some(row => row.durationMs === durationMs),
            privateLeaf: ['permissions', 'steering', 'collaboration', 'runLengths', 'openCount', 'croppedCount']
                .some(key => Object.hasOwn(facts, key)) };
    };
    const before = await read();
    assert(before.published && before.hasOwnedDuration && !before.privateLeaf, 'anonymous_duration_leaves_mismatch');
    await openEditor('settings-public-profile-edit');
    await expect(durationSwitch).toHaveAttribute('aria-checked', 'true');
    await durationSwitch.press('Space');
    await expect(durationSwitch).toHaveAttribute('aria-checked', 'false');
    await expect.poll(read, { timeout: 45_000 }).toEqual({ published: true, hasDurations: false, count: 0, hasOwnedDuration: false, privateLeaf: false });
    emit('anonymous_duration_mask', { allowedDurationCount: before.count, privateLeaf: false, maskedDurations: true });
}

let stage = 'enrollment';

async function runStep(name, run) {
    stage = name;
    const started = performance.now();
    try { return await run(); }
    finally { emit('step_timing', { stage: name, elapsedMs: Math.round(performance.now() - started) }); }
}

function runBrowserStep(name, { auth, serverId }, run) {
    return runStep(name, () => withManagedUsageBrowser(`${label}-${name}`, emit, async browser => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
        const requests = { app: 0, home: 0, failures: 0 };
        const statuses = {};
        try {
            const page = await context.newPage();
            const source = request => {
                const { origin } = new URL(request.url());
                return origin === home.origin ? 'home' : origin === app.origin ? 'app' : null;
            };
            page.on('request', request => {
                const origin = source(request);
                if (origin) requests[origin] += 1;
            });
            page.on('response', response => {
                const origin = source(response.request());
                if (origin) {
                    const key = `${origin}:${response.status()}`;
                    statuses[key] = (statuses[key] ?? 0) + 1;
                }
            });
            page.on('requestfailed', request => { if (source(request)) requests.failures += 1; });
            await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ auth, serverUrl: home.origin,
                serverIdentityId: serverId, mode: 'dataKey', storageScope: label }));
            await run(page);
        } finally {
            emit('mounted_request_counts', { stage: name, requests, statuses });
            await context.close();
        }
    }));
}

try {
    await withLiveUsageAccount({ app, home, label, emit, prepareDaemon }, async account => {
        const { machineId, request } = account;
        await runBrowserStep('native_accounting', account, page => admitNativeAccounting(page, machineId, request));
        const turns = await runStep('native_permission_turns', () => createTurnEvidence(account));
        emit('native_permission_turns', { allowed: 1, denied: 1, held: 1, exactNativeDuration: true });
        await runStep('signed_privacy', () => verifySignedPrivacy(account, turns));
        await runBrowserStep('mounted_turn_chart', account, page => verifyPrivateChart(page, turns));
        await runBrowserStep('public_mask', account, page => verifyPublicMask(page, account, turns.durationMs));
    });
} catch (error) {
    emit('journey_failed', { stage, kind: error?.name, check: /^[a-z][a-z0-9_]+$/u.exec(error?.message ?? '')?.[0] });
    process.exitCode = 1;
}
emit('usage_public_turn_mask', { appSha: values['app-sha'], passed: process.exitCode !== 1 });
