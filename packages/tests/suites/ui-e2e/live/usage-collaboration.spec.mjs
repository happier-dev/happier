import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import {
    SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { parseMcpActionExecuteResult } from '../../../src/testkit/externalMcp.ts';
import {
    createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeSessionMcpToolOutcome,
} from '../../../src/testkit/fakeClaude.ts';
import { collaboration, prepareCollaborator } from '../../../src/testkit/liveQa/usageCollaborationVendor.mjs';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { fetchSessionV2 } from '../../../src/testkit/sessions.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Run on a Chromium worker using hstack-exec. Point --bed-url at the App as
// seen by that worker, including a forwarded loopback address when needed.
const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' },
} });
const app = readOrigin(values['bed-url'], { allowLaunchPath: true });
const home = readOrigin(values['home-url']);
assert.equal(home.protocol, 'https:', 'Use a qualified HTTPS QA Home');
assert.match(values['app-sha'] ?? '', /^[0-9a-f]{40}$/u, 'Supply the observed App source SHA');

const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const timing = { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, failFast: true };
const safe = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,65}$/u.test(value) ? value : undefined;
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));

function readOrigin(raw, { allowLaunchPath = false } = {}) {
    const url = new URL(raw);
    assert(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
        && (allowLaunchPath || url.href === `${url.origin}/`), 'Expected an App or Home origin');
    return new URL(url.origin);
}

async function openValues(page, chart) {
    const chartId = await chart.getAttribute('data-testid');
    const frameId = chartId?.split('.body.')[0];
    assert(frameId && frameId !== chartId, 'The chart must be mounted in its widget frame');
    await page.getByTestId(frameId).hover({ timeout: 25_000 });
    await page.getByTestId(`${frameId}.menuTrigger`).click({ timeout: 25_000 });
    const action = page.locator('[data-testid^="values"]').filter({ visible: true });
    await expect(action).toHaveCount(1, { timeout: 15_000 });
    await action.click();
}

async function verifyMountedCollaboration(browser, auth, serverId, label) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    try {
        const page = await context.newPage();
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            auth, serverUrl: home.origin, serverIdentityId: serverId, mode: 'dataKey', storageScope: label,
        }));
        for (const [layout, chartId, rowText] of [
            ['agents', 'constellationChart', /Claude(?: Code)?\s*→\s*Codex.*\brun\b/i],
            ['how-you-work', 'steeringChart', /\bCodex\b/i],
        ]) {
            const usage = new URL('/settings/usage', app);
            usage.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', layoutId: layout, period: '7days' });
            const homeRead = layout === 'agents' ? page.waitForResponse(response => response.ok()
                && new URL(response.url()).origin === home.origin
                && /\/v1\/features(?:\/authenticated)?$/u.test(new URL(response.url()).pathname), { timeout: 55_000 }) : undefined;
            void homeRead?.catch(() => {});
            await page.goto(usage.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
            await waitForAuthenticatedRouteUi({ page, expectedPathname: '/settings/usage',
                requiredTestIds: ['usage-page.header'], reloadOnFailure: false });
            await homeRead;
            assert.equal(new URL(page.url()).origin, app.origin);
            const chart = page.locator(`[data-testid$=".${chartId}"]`).filter({ visible: true });
            await expect(chart).toBeVisible({ timeout: 55_000 });
            await openValues(page, chart);
            const valuesTable = chart.locator(`[data-testid$=".${chartId}-values"]`);
            const count = valuesTable.getByRole('row').filter({ hasText: rowText }).getByRole('cell', { name: '1', exact: true });
            await expect(count).toHaveCount(1, { timeout: 25_000 });
            emit('mounted_collaboration_value', { chart: chartId, count: 1 });
        }
    } finally { await context.close(); }
}

async function verifyPermissionControl({ act, auth, permission, machineId, serverId, workspace, ownedSessions, requesterSessionId, sayMcp }) {
    const born = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: workspace }, terminal: { mode: 'plain' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
        environmentVariables: { HAPPIER_CLAUDE_PATH: permission.executablePath, CLAUDE_CONFIG_DIR: permission.configDir,
            HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: join(workspace, 'owned-note.txt') },
    }));
    assert.equal(born.type, 'success', 'permission_session_spawn_refused');
    const { sessionId } = born;
    ownedSessions.add(sessionId);
    assert.notEqual(requesterSessionId, sessionId, 'usage_requester_must_be_a_distinct_session');
    emit('permission_session_ready');
    const read = () => fetchSessionV2(home.origin, auth.token, sessionId);
    const observedTurns = [];
    let previousTurn;
    for (const decision of ['allow', 'deny', 'hold']) {
        emit('permission_control_started', { decision });
        const sent = await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, reply: 'none',
            message: 'Ask to write the owned QA note.', localId: randomUUID() });
        assert.equal(sent.status, 'accepted', 'permission_turn_input_refused');
        let currentTurn;
        let requestId;
        await waitFor(async () => {
            currentTurn = (await read()).latestTurnId;
            if (!currentTurn || currentTurn === previousTurn) return false;
            const status = SessionStatusActionResultV1Schema.parse(await act(SESSION_STATUS_GET_ACTION_ID_V1,
                { sessionId, live: true }, true));
            const requests = status.pendingRequests?.filter(row => row.kind === 'permission' && row.turnId === currentTurn) ?? [];
            assert(requests.length <= 1, 'permission_turn_duplicate_requests');
            requestId = requests[0]?.requestId;
            return Boolean(requestId);
        }, { ...timing, context: 'observe exact signed permission request' });
        observedTurns.push(currentTurn);
        if (decision === 'hold') break;
        await act('session.permission.respond', { sessionId, requestId, turnId: currentTurn, decision }, true);
        await waitFor(async () => {
            const turn = await read();
            return turn.latestTurnId === currentTurn && turn.latestTurnStatus === 'completed';
        }, { ...timing, context: 'permission choice settles original turn' });
        previousTurn = currentTurn;
        emit('permission_choice_settled', { decision });
    }
    const nativeResponse = await fetch(new URL(`/v1/sessions/${encodeURIComponent(sessionId)}/turns`, home), {
        headers: { authorization: `Bearer ${auth.token}` }, redirect: 'error',
    });
    assert.equal(nativeResponse.status, 200, 'permission_native_turns_unavailable');
    const nativeTurns = SessionTurnsProjectionV1Schema.parse(await nativeResponse.json()).turns;
    const [first, second, open] = observedTurns.map(turnId => nativeTurns.find(turn => turn.turnId === turnId));
    assert(first?.status === 'completed' && second?.status === 'completed'
        && (open?.status === 'waiting' || open?.status === 'in_progress'), 'permission_native_turn_states_missing');
    const input = { queries: [{
        session: sessionId, period: { startMs: first.startedAt + 1, endMs: open.startedAt + 1 }, includeAccounting: true,
        includeComparison: false, includeQuota: false, includeQuotaHistory: false,
        includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: true,
    }] };
    const owningCli = UsageQueryBatchResultSchema.parse(await act(USAGE_QUERY_ACTION_ID_V1, input)).results[0];
    assert(owningCli.sources.some(source => source.source === 'accounting' && source.status === 'available'),
        'signed_accounting_unavailable');
    emit('owning_cli_usage_projection', {
        detailStatus: owningCli.howYouWork?.detailStatus ?? 'absent',
        permissionsPresent: owningCli.howYouWork?.permissions != null,
        runSamples: owningCli.howYouWork?.runLengths?.sampleCount,
    });
    // The distinct Claude Session requests the same window through its signed MCP ingress.
    const execution = await sayMcp(requesterSessionId, USAGE_QUERY_ACTION_ID_V1, input);
    if (!execution.ok) {
        emit('signed_session_usage_refused', { errorCode: safe(execution.errorCode) });
        throw new Error('signed_session_usage_refused');
    }
    const result = UsageQueryBatchResultSchema.parse(execution.result).results[0];
    emit('signed_usage_projection', {
        detailStatus: result.howYouWork?.detailStatus ?? 'absent',
        permissionsPresent: result.howYouWork?.permissions != null,
        runLengthsPresent: result.howYouWork?.runLengths != null,
        evidenceSources: result.sources.filter(row => row.source === 'accounting' || row.source.startsWith('how_you_work'))
            .map(({ source, status, errorCode }) => ({ source, status, errorCode })),
    });
    assert(result.sources.some(source => source.source === 'accounting' && source.status === 'available'),
        'signed_session_accounting_unavailable');
    assert(result.howYouWork?.detailStatus === 'unknown' && result.howYouWork.permissions == null && result.howYouWork.runLengths == null,
        'signed_session_usage_disclosed_private_evidence');
}

async function journey() {
    const label = `usage-collaboration-${randomUUID()}`;
    let stage = 'signed_daemon';
    const prepareDaemon = async ({ scratch, env }) => {
        const native = await prepareCollaborator({ source, scratch, env });
        const vendor = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
            captureEnvironmentKeys: [], logFullStdin: false });
        const permissionWorkspace = join(scratch, 'permission');
        const permission = await createIsolatedFakeClaudeControlShim({ testDir: permissionWorkspace,
            scenario: 'permission-prompt-write', captureEnvironmentKeys: [], logFullStdin: false });
        Object.assign(env, { HAPPIER_CLAUDE_PATH: vendor.executablePath,
            HAPPIER_CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
        return { native, vendor, permission, permissionWorkspace };
    };
    try {
        await withLiveUsageAccount({ app, home, label, emit, prepareDaemon }, async ({ auth, serverId, machineId,
            prepared: { native, vendor, permission, permissionWorkspace }, cli, act, ownedSessions }) => {
            const sayMcp = async (sessionId, actionId, input) => {
                const id = randomUUID();
                await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, reply: 'none',
                    message: JSON.stringify({ id, name: 'action_execute', arguments: { actionId, input } }) }, true);
                let event;
                await waitFor(async () => Boolean(event = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, id)),
                    { ...timing, context: 'observe Claude Session MCP result' });
                assert(event?.result, 'The originating Claude Session must issue the MCP call');
                return parseMcpActionExecuteResult(event.result);
            };
            stage = 'collaboration';
            const facts = await collaboration({ source, origin: home.origin, serverId, machineId, credentials: auth,
                cli, act, safe, ownedSessions, native, sayMcp, emit });
            assert(facts.acceptedSteer === 1 && facts.directedRun, 'The native steer and delegation must be observed');
            stage = 'mounted';
            await withManagedUsageBrowser(label, emit, browser => verifyMountedCollaboration(browser, auth, serverId, label));
            stage = 'permissions';
            await verifyPermissionControl({ act, auth, permission, machineId, serverId, workspace: permissionWorkspace,
                ownedSessions, requesterSessionId: facts.originSessionId, sayMcp });
            emit('signed_permissions', { allow: true, deny: true, privateDetailUnknown: true });
        });
    } catch (error) {
        const check = /^([a-z][a-z0-9_]+)$/u.exec(error?.message ?? '')?.[1];
        emit('journey_failed', { stage, kind: safe(error?.name), check });
        process.exitCode = 1;
    }
    emit('usage_collaboration', { appSha: values['app-sha'], passed: process.exitCode !== 1 });
}

await journey();
