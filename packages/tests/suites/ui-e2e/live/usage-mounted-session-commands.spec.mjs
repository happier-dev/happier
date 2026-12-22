import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import {
    CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID,
    SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets';
import { parseMcpActionExecuteResult } from '../../../src/testkit/externalMcp.ts';
import {
    createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeSessionMcpToolOutcome,
} from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { withManagedUsageBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: { 'app-url': { type: 'string' }, 'home-url': { type: 'string' }, 'app-sha': { type: 'string' }, 'home-sha': { type: 'string' } } });
const app = new URL(values['app-url']);
const home = new URL(values['home-url']);
assert.equal(home.protocol, 'https:');
for (const url of [app, home]) assert(!url.username && !url.password && url.href === `${url.origin}/`);
assert.match(values['app-sha'], /^[0-9a-f]{40}$/u);
assert.match(values['home-sha'], /^[0-9a-f]{40}$/u);
const label = `usage-ar4-${randomUUID()}`;
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const layoutCreate = 'widgets.area.layout.create';
const layoutSelect = 'widgets.area.layout.select';
const layoutList = 'widgets.area.layout.list';

async function prepareDaemon({ scratch, env }) {
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    Object.assign(env, { HAPPIER_CLAUDE_PATH: vendor.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
    return vendor;
}

const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const { prepareCliSourceNativeCustody } = await source('apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs');
await prepareCliSourceNativeCustody(repo, process.env, { sessionTargets: false });
const { resolveProcessCustodySupportExecutable } = await source('apps/cli/src/subprocess/supervision/processCustody.ts');
assert(resolveProcessCustodySupportExecutable(), 'Prepared process custody executable is unavailable to the CLI runtime');
emit('host_native_session_custody_ready');

await withManagedUsageBrowser(label, emit, async browser => {
    const version = await fetch(new URL('/v1/version', home), { redirect: 'error' });
    assert.equal(version.status, 200, 'Usage Home version unavailable');
    const { source_sha: homeSha } = await version.json();
    assert.equal(homeSha, values['home-sha'], 'Usage Home revision changed while awaiting Chromium');
    emit('usage_home_qualified', { homeSha });
    await withLiveUsageAccount({ app, home, label, emit, prepareDaemon }, async ({ auth, accountId, serverId, machineId, scratch, act,
        prepared: vendor, ownedSessions }) => {
        emit('disposable_account_ready', { accountId });
        for (const [actionId, mode] of [[CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, 'allowed'], [layoutCreate, 'allowed'], [layoutSelect, 'off']]) {
            await act('actions.policy.set', { actionId, audience: 'agent', mode }, true);
        }
        const session = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
            executionTarget: { serverId, machineId }, directory: { kind: 'path', path: scratch }, terminal: { mode: 'plain' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            connectedServices: { v: 2, bindingsByServiceId: {} },
        }, true));
        assert.equal(session.type, 'success', 'session_spawn_refused');
        ownedSessions.add(session.sessionId);
        async function sendCommand(actionId, input) {
            const id = randomUUID();
            const accepted = SessionMessageSendResultV1Schema.parse(await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
                sessionId: session.sessionId, reply: 'none', localId: id,
                message: JSON.stringify({ id, name: 'action_execute', arguments: { actionId, input } }),
            }, true));
            assert.equal(accepted.status, 'accepted', 'session_turn_input_refused');
            let event;
            await waitFor(async () => Boolean(event = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, id)), {
                timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, context: 'observe the admitted Session MCP turn',
            });
            return parseMcpActionExecuteResult(event.result);
        }
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        try {
            const page = await context.newPage();
            page.on('requestfinished', request => {
                const url = new URL(request.url());
                if (url.origin !== home.origin) return;
                const { startTime, responseEnd } = request.timing();
                emit('home_request', { method: request.method(), path: url.pathname, startTime, durationMs: responseEnd });
            });
            await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                auth, serverUrl: home.origin, serverIdentityId: serverId, mode: 'dataKey', storageScope: label,
            }));
            const usage = new URL('/settings/usage', app);
            usage.search = new URLSearchParams({ server: home.origin, happier_hmr: '0', happier_storage_scope: label, layoutId: 'overview' });
            await page.goto(usage.href, { waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedRouteUi({ page, expectedPathname: '/settings/usage', requiredTestIds: ['usage-page.header', 'usage-views.create'] });
            const surface = { serverId, accountId, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } };
            const list = async () => WidgetInstanceActionOutputSchemasV1[layoutList].parse(await act(layoutList, { surface })).layouts;
            const prior = await list();
            await page.getByTestId('usage-views.create').click();
            const name = 'Save this Usage view from the Session';
            await page.getByTestId('web-prompt-input').fill(name);
            const read = await sendCommand(CURRENT_UI_CONTEXT_READ_ACTION_ID, {});
            assert.equal(read.ok, true, 'mounted_commands_unavailable');
            const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(entry => entry.title === 'Create view');
            assert(command, 'mounted_create_view_command_missing');
            const outcome = await sendCommand(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId: command.id });
            expect(outcome).toMatchObject({ ok: false, errorCode: 'action_disabled',
                details: { actionId: layoutSelect, reason: 'disabled_by_settings', surface: 'agent' },
                failureCause: { phase: 'action.policy', errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' },
            });
            await expect(page).toHaveURL(url => url.searchParams.get('layoutId') === 'overview');
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedRouteUi({ page, expectedPathname: '/settings/usage', requiredTestIds: ['usage-page.header'] });
            const added = (await list()).filter(row => !prior.some(previous => previous.artifactId === row.artifactId));
            expect(added).toHaveLength(1);
            expect(added[0]).toMatchObject({ name });
            emit('usage_layout_saved_with_typed_selection_refusal', { homeSha, observedAppSourceSha: values['app-sha'] });
        } finally { await context.close(); }
    });
});
