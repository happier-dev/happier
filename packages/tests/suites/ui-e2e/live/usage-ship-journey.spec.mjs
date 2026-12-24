import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, chmod, cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import {
    SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_PENDING_RESET_START_CANCEL_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import {
    CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION, CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1,
    CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1,
} from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { resolveProviderAccountUsagePaceWindow } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import {
    ConnectedServiceQuotaGetResultV1Schema, getProviderAccountUsageQuotaPageFactsV1,
} from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1 } from '@happier-dev/protocol/widgets';
import { CLAUDE_SUBSCRIPTION_SERVICE_ID, createQualifiedConnectedAccountGroup } from '../../../src/testkit/connectedServicesRecovery.ts';
import { readDaemonState } from '../../../src/testkit/daemon/daemon.ts';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeLogEvents } from '../../../src/testkit/fakeClaude.ts';
import { startGithubCliBoundary } from '../../../src/testkit/githubCliBoundary.ts';
import { withLiveUsageAccount, withLiveUsageAccountLifetime } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { approveInApp, openLiveUsageApp } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { prepareCoachReceiptVendor, replayCoachReceipt } from '../../../src/testkit/liveQa/usageLiveCoachReceipt.mjs';
import {
    connectClaudeQuotaAccounts, QUOTA_METER_ID, readFixtureCliCredentials, startClaudeQuotaVendor,
} from '../../../src/testkit/liveQa/usageLiveQuotaVendor.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { listPendingQueueV2 } from '../../../src/testkit/pendingQueueV2.ts';
import { fetchSessionV2 } from '../../../src/testkit/sessions.ts';
import { waitFor } from '../../../src/testkit/timing.ts';

// One composed Usage journey on a loaded Home and App, with one Account, one Machine and real
// producers throughout: native source files as Codex and Claude write them, mounted consent, scripted
// vendor turns, a real Git merge and signed reads. Only the vendors' executables and HTTPS APIs are
// substituted. Run from committed source with the workspace source runtime. Both Account modes.
const { values } = parseArgs({ options: {
    'app-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-sha': { type: 'string' },
    'account-mode': { type: 'string', default: 'e2ee' }, 'cdp-url': { type: 'string' }, captures: { type: 'string' },
    // A plugin project from `happier plugins create`, holding the sources in
    // fixtures/plugin-platform/usage-snapshot-chart and built with `happier plugins dev build`. Without it the step is left out.
    'snapshot-plugin': { type: 'string' },
    // Diagnosis only: replay chosen steps, or record a failed step and run the rest. Only an unbroken
    // run of every step reports the journey as passed.
    steps: { type: 'string' }, 'keep-going': { type: 'boolean', default: false },
} });
const app = new URL(values['app-url']);
const home = new URL(values['home-url']);
const accountMode = values['account-mode'];
assert.equal(home.protocol, 'https:');
for (const url of [app, home]) assert(!url.username && !url.password && url.href === `${url.origin}/`);
// A Home that runs straight from source names no revision; leave --home-sha out there.
assert.match(values['home-sha'] ?? '0'.repeat(40), /^[0-9a-f]{40}$/u);

const label = `usage-ship-journey-${accountMode}-${randomUUID()}`;
const began = performance.now();
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, atS: Number(((performance.now() - began) / 1000).toFixed(1)), ...facts }));
const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const observed = { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000 };
const minute = 60_000;
const day = 86_400_000;

const presets = createUsageWidgetPresets();
const placement = (preset, definition) => {
    const placed = flattenWidgetLayoutWidgetsV1(preset.items).find(({ instance }) =>
        instance.definition.kind === 'builtin' && instance.definition.id === definition);
    assert(placed, `The ${preset.id} preset must place ${definition}`);
    return placed.instance;
};
const widget = (layout, definition) => `usage-area.widget.${placement(presets.find(preset => preset.id === layout), definition).id}`;
const summary = widget('overview', 'usage_period_summary');
const daily = widget('overview', 'usage_daily');
const hero = `${summary}.body.hero-value`;

const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const codexUsage = (input, output) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: output,
    reasoning_output_tokens: 0, total_tokens: input + output });

/** Native history: per-response Codex records for two models, and Claude records from today and ten days ago. */
async function seedNativeSources({ scratch, env, claude }) {
    const now = Date.now();
    const at = age => new Date(now - age).toISOString();
    const sessions = join(env.CODEX_HOME, 'sessions');
    await mkdir(sessions, { recursive: true });
    const recent = join(sessions, `rollout-${randomUUID()}.jsonl`);
    const thread = randomUUID();
    const turns = [randomUUID(), randomUUID()];
    await writeFile(recent, jsonl([
        { timestamp: at(3 * minute), type: 'session_meta', payload: { id: thread, timestamp: at(3 * minute), cwd: scratch, originator: 'codex_cli_rs' } },
        ...[['gpt-5.4', 41, 23], ['gpt-5.4-mini', 9, 7]].flatMap(([model, input, output], index) => [
            { timestamp: at((2 - index) * minute), type: 'turn_context', payload: { turn_id: turns[index], cwd: scratch, model } },
            { timestamp: at((2 - index) * minute), type: 'token_usage_record', payload: { thread_id: thread, turn_id: turns[index],
                response_id: `resp_${randomUUID()}`, usage: codexUsage(input, output) } },
        ]),
    ]));
    const project = join(claude.configDir, 'projects', scratch.replaceAll(/[^a-zA-Z0-9]/gu, '-'));
    await mkdir(project, { recursive: true });
    const claudeSession = randomUUID();
    await writeFile(join(project, `${claudeSession}.jsonl`), jsonl([[2 * minute, 10, 5], [10 * day, 100, 20]].map(([age, input, output]) => ({
        parentUuid: null, isSidechain: false, userType: 'external', cwd: scratch, sessionId: claudeSession, version: '2.0.14',
        type: 'assistant', timestamp: at(age), uuid: randomUUID(), requestId: `req_${randomUUID()}`,
        message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-20250514',
            content: [{ type: 'text', text: 'Done.' }],
            usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    }))));
    return { codex: { sessions, recent, thread, tokens: 80 }, claude: { projects: join(claude.configDir, 'projects'), recent: 15, older: 120 } };
}

async function appendCodexTurn({ recent, thread }, input, output) {
    const turn_id = randomUUID();
    const timestamp = new Date().toISOString();
    await appendFile(recent, jsonl([
        { timestamp, type: 'turn_context', payload: { turn_id, model: 'gpt-5.4' } },
        { timestamp, type: 'token_usage_record', payload: { thread_id: thread, turn_id, response_id: `resp_${randomUUID()}`, usage: codexUsage(input, output) } },
    ]));
}

const claudeShim = (testDir, scenario) => createIsolatedFakeClaudeControlShim({ testDir, scenario, captureEnvironmentKeys: [], logFullStdin: false });

async function prepareDaemon({ scratch, env }) {
    const claude = await claudeShim(scratch, 'usage-accounting');
    Object.assign(env, { HAPPIER_CLAUDE_PATH: claude.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: claude.configDir,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'synthetic-only' });
    return { claude, native: await seedNativeSources({ scratch, env, claude }), cliHomeDir: env.HAPPIER_HOME_DIR, baseEnv: { ...env } };
}

function journey(live, fixture) {
    const { auth, accountId, serverId, machineId, scratch, act, cli, request, ownedSessions, prepared, restartDaemon } = fixture;
    const { native, claude } = prepared;
    const machine = { serverId, machineId };
    let page;

    // The page counts every measured token, including records that report parts but no total of their own.
    const tokensOf = ({ tokens }) => resolveUsageMeasuredTokens(tokens).total;
    const readUsage = async (days, filters, as = request) => {
        const endMs = Date.now() + minute;
        const response = await as('/v2/usage/query', 'POST', { dateRange: { startMs: endMs - days * day, endMs },
            breakdowns: ['source', 'model'], ...(filters ? { filters } : {}) });
        assert.equal(response.status, 200, 'signed_usage_refused');
        const usage = UsageAnalyticsQueryResponseSchema.parse(await response.json());
        const by = dimension => Object.fromEntries((usage.breakdowns?.[dimension] ?? []).map(row => [row.key, tokensOf(row)]));
        return { total: tokensOf(usage.totals), events: usage.totals.eventCount, source: by('source'), model: by('model') };
    };
    const reaches = async (total, context, days = 30) => {
        let usage;
        try {
            await waitFor(async () => (usage = await readUsage(days)).total === total, { ...observed, timeoutMs: 2 * minute, context });
        } catch (error) {
            emit('signed_total_mismatch', { context, wanted: total, usage });
            throw error;
        }
        return usage;
    };
    const openUsage = async (layoutId, params = {}) => {
        page = await live.openMounted('/settings/usage', { layoutId, ...params }, ['usage-page.header'], { page });
        return page;
    };
    const showsTotal = total => expect(page.getByTestId(hero)).toHaveText(new Intl.NumberFormat('en-US').format(total), { timeout: 90_000 });
    const openOverview = async (total, params = {}) => {
        await openUsage('overview', { period: '30days', metric: 'tokens', ...params });
        await showsTotal(total);
    };
    const usageQuery = async query => {
        const { results: [slice] } = UsageQueryBatchResultSchema.parse(await act(USAGE_QUERY_ACTION_ID_V1, { queries: [query] }));
        return slice;
    };
    const spawn = async ({ directory = scratch, agent = 'claude', bindings = {} } = {}) => {
        const born = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
            executionTarget: machine, directory: { kind: 'path', path: directory }, terminal: { mode: 'plain' },
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agent}`, localId: agent } },
            connectedServices: { v: 2, bindingsByServiceId: bindings },
        }, true));
        assert.equal(born.type, 'success', 'session_spawn_refused');
        ownedSessions.add(born.sessionId);
        return born.sessionId;
    };
    const stop = async sessionId => {
        await act('session.stop', { sessionId }, true);
        ownedSessions.delete(sessionId);
    };
    const readSession = sessionId => fetchSessionV2(home.origin, auth.token, sessionId);
    const send = async (sessionId, message) => assert.equal(SessionMessageSendResultV1Schema.parse(
        await act(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message, reply: 'none' }, true)).status, 'accepted', 'session_turn_input_refused');
    const settles = async (sessionId, status, previous) => {
        let session;
        await waitFor(async () => {
            session = await readSession(sessionId);
            return session.latestTurnStatus === status && session.latestTurnId && session.latestTurnId !== previous;
        }, { ...observed, timeoutMs: 3 * minute, context: `native turn ${status}` });
        return session.latestTurnId;
    };
    /** Restart the Machine with this step's vendor boundary and nothing left from the previous one. */
    const relaunch = prepare => restartDaemon(async ({ env }) => {
        for (const key of Object.keys(env)) delete env[key];
        Object.assign(env, prepared.baseEnv);
        await prepare?.(env);
    });
    /** Record a quiet daemon and the mounted first number. Timings carry the host's load and are never judged. */
    const measure = async phase => {
        const { pid } = await readDaemonState(prepared.cliHomeDir);
        const cpuSeconds = async () => {
            const [user, system] = (await readFile(`/proc/${pid}/stat`, 'utf8')).split(') ')[1].split(' ').slice(11, 13).map(Number);
            return (user + system) / 100;
        };
        const usage = await readUsage(30);
        await wait(30_000);
        const from = await cpuSeconds();
        await wait(30_000);
        const daemonCpuSecondsPer30s = Number((await cpuSeconds() - from).toFixed(2));
        const daemonRssMiB = Math.round(Number(/VmRSS:\s+(\d+)/u.exec(await readFile(`/proc/${pid}/status`, 'utf8'))[1]) / 1024);
        assert.deepEqual(await readUsage(30), usage, 'A quiet Machine must not change usage');
        const opened = performance.now();
        if (usage.total) await openOverview(usage.total);
        else await openUsage('overview', { period: '30days', metric: 'tokens' });
        const firstNumberMs = usage.total ? Math.round(performance.now() - opened) : null;
        await expect(page.locator('[data-testid$=".body.loading"]')).toHaveCount(0, { timeout: 90_000 });
        emit('usage_measured', { phase, tokens: usage.total, daemonCpuSecondsPer30s, daemonRssMiB, liveSessions: ownedSessions.size,
            firstNumberMs, settledMs: Math.round(performance.now() - opened), hostLoad: loadavg()[0] });
        return usage;
    };
    let total;

    const steps = {
        async overview() {
            assert.equal((await readUsage(30)).total, 0, 'Usage must start empty');
            await openUsage('overview');
            const tabs = page.getByTestId('usage-views').getByRole('tab');
            await expect(tabs).toHaveCount(presets.length, { timeout: minute });
            for (const { name } of presets) await expect(page.getByTestId('usage-views').getByRole('tab', { name, exact: true })).toBeVisible();
            const [area, bars, composition] = await Promise.all(['usage-area', daily, summary].map(id => page.getByTestId(id).boundingBox()));
            assert(bars.x + bars.width <= area.x + area.width / 2 + 24 && composition.x >= bars.x + bars.width - 1, 'Daily bars take the left half');
            await expect(page.getByTestId('usage-filters')).toBeVisible();
            await expect(page.getByRole('dialog').filter({ visible: true })).toHaveCount(0);
            await live.capture(page, 'overview-empty');
            await measure('before_consent');
        },

        async consent() {
            await openUsage('sources');
            const rows = `${widget('sources', 'usage_sources')}.body.machine.${machineId}.source.`;
            const row = async name => {
                const add = page.locator(`[data-testid^="${rows}"][data-testid$=".add"]`).and(page.getByRole('button', { name }));
                await add.waitFor({ timeout: 2 * minute });
                return (await add.getAttribute('data-testid')).slice(0, -'.add'.length);
            };
            const [codex, claudeRow] = [await row(/codex/iu), await row(/fake-claude-config/iu)];
            const add = page.getByTestId(`${codex}.add`);
            await add.click();
            await approveInApp(page, 'reject');
            await expect(add).toBeVisible();
            assert.equal((await readUsage(30)).total, 0, 'Declining must not import');
            await add.click();
            await approveInApp(page);
            const imported = await reaches(native.codex.tokens, 'consented Codex history');
            assert.deepEqual([imported.model['gpt-5.4'], imported.model['gpt-5.4-mini']], [64, 16]);
            await expect(page.getByTestId(`${codex}.counted`)).toHaveAttribute('aria-checked', 'true', { timeout: minute });
            emit('consented_source_imported', { total: imported.total, models: 2 });

            // Hold the second source at its folder: the settled one keeps its number and nothing reads as zero.
            await chmod(native.claude.projects, 0o000);
            try {
                await page.getByTestId(`${claudeRow}.add`).click();
                await approveInApp(page);
                await expect(page.getByTestId(`${claudeRow}.failed`)).toBeVisible({ timeout: 2 * minute });
                emit('held_source_named', { copy: await page.getByTestId(`${claudeRow}.failed`).innerText() });
                await openOverview(native.codex.tokens);
                await expect(page.getByTestId('usage-page.header')).toContainText(/partial/iu);
                await expect(page.getByTestId(daily)).toBeVisible();
                // Opening Sources looks again by itself, so the page is open before the folder can be read.
                await openUsage('sources');
                await expect(page.getByTestId(`${claudeRow}.failed`)).toBeVisible({ timeout: 2 * minute });
            } finally { await chmod(native.claude.projects, 0o755); }
            // The source is allowed already: Retry reads it without another question.
            await page.getByTestId(`${claudeRow}.failed`).getByRole('button', { name: 'Retry', exact: true }).click();
            await expect(page.getByTestId(`${claudeRow}.failed`)).toHaveCount(0, { timeout: minute });
            total = native.codex.tokens + native.claude.recent + native.claude.older;
            await reaches(total, 'released source');
            await openOverview(total);
        },

        async revisions() {
            const before = await readUsage(30);
            const session = await spawn();
            await send(session, 'Reply ready.');
            await settles(session, 'completed');
            // Claude reports this turn live and in its own transcript. It counts once.
            total = before.total + 34;
            await reaches(total, 'scripted native turn');
            await rm(native.codex.recent);
            await restartDaemon();
            await wait(10_000);
            assert.equal((await readUsage(30)).total, total, 'Restart and vendor cleanup must neither lose nor repeat usage');
            const next = { ...native.codex, recent: join(native.codex.sessions, `rollout-${randomUUID()}.jsonl`), thread: randomUUID() };
            await writeFile(next.recent, jsonl([{ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id: next.thread, cwd: scratch } }]));
            await appendCodexTurn(next, 6, 4);
            native.codex = next;
            total += 10;
            await reaches(total, 'append after restart');
            emit('restart_kept_usage', { total });
            this.session = session;
        },

        async scopes() {
            const [month, week] = [await readUsage(30), await readUsage(7)];
            assert.equal(month.total - week.total, native.claude.older, 'Seven days leave the older record out');
            total = month.total;
            await openOverview(month.total);
            const option = page.getByTestId('usage-filters.period:7days');
            if (!(await option.isVisible())) await page.getByTestId('usage-filters.period').click();
            await option.click();
            await showsTotal(week.total);
            assert.equal(tokensOf((await usageQuery({ period: { relative: '7days' } })).accounting.totals), week.total);
            const codex = month.source['codex-native-accounting'];
            assert.equal((await readUsage(30, { sources: ['codex-native-accounting'] })).total, codex);
            assert.equal(tokensOf((await usageQuery({ period: { relative: '30days' }, sources: ['codex-native-accounting'] })).accounting.totals), codex);
            await openOverview(codex, { scope: JSON.stringify({ sources: ['codex-native-accounting'], machines: [machineId] }) });

            // Another person's Account sees neither this Machine's usage nor its sources.
            await withLiveUsageAccountLifetime({ home, label: `${label}-other`, emit }, async other => {
                assert.notEqual(other.accountId, accountId);
                assert.equal((await readUsage(30, { machineIds: [machineId] }, other.request)).total, 0);
                const denied = await other.request(`/v1/actions/${USAGE_SOURCE_GET_ACTION_ID}`, 'POST',
                    { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId }, input: machine });
                const refusal = await denied.json();
                assert(!denied.ok || refusal.execution?.ok === false, 'Another Account must not read these sources');
                emit('other_account_refused', { httpStatus: denied.status, code: refusal.error?.code ?? refusal.error ?? refusal.execution?.errorCode });
            });

            // A failed read keeps the authorized number on screen, says so and recovers on Retry.
            await openOverview(month.total);
            const reads = url => url.origin === home.origin && url.pathname.startsWith('/v2/usage/');
            await page.route(reads, route => route.request().method() === 'OPTIONS' ? route.continue()
                : route.fulfill({ status: 503, json: { error: 'unavailable' }, headers: { 'access-control-allow-origin': '*' } }));
            try {
                await appendCodexTurn(native.codex, 3, 2);
                total += 5;
                await reaches(total, 'append during a failed refresh');
                const retry = page.getByTestId('usage-page.header.retry');
                await expect(retry).toBeVisible({ timeout: 2 * minute });
                await showsTotal(month.total);
                await expect(page.getByTestId(daily)).toBeVisible();
                await page.unrouteAll({ behavior: 'wait' });
                await retry.click();
                await showsTotal(total);
            } finally { await page.unrouteAll({ behavior: 'wait' }); }
            emit('stale_read_recovered', { from: month.total, to: total });
        },

        async work() {
            const directory = join(scratch, 'work');
            const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
            const file = join(directory, 'release.txt');
            const repository = 'usage-fixture/merged-work';
            const title = 'Fix the reconnect report';
            const sessionTitle = 'Release report Session';
            await mkdir(directory);
            git('init', '-b', 'main');
            git('config', 'user.name', 'Usage Work fixture');
            git('config', 'user.email', 'work-fixture@example.invalid');
            await writeFile(file, 'original\n');
            git('add', '--', 'release.txt');
            git('commit', '-m', 'Initial work');
            git('remote', 'add', 'origin', `https://github.com/${repository}.git`);
            const base = git('rev-parse', 'HEAD');
            git('checkout', '-b', 'work');
            let merged;
            const github = await startGithubCliBoundary({ responseForRequest(call) {
                const { pathname, searchParams } = new URL(call.path, 'https://api.github.com');
                const html_url = `https://github.com/${repository}`;
                if (pathname === `/repos/${repository}`) return { statusCode: 200, body: { full_name: repository, html_url, default_branch: 'main', private: true } };
                if (pathname !== `/repos/${repository}/pulls`) return undefined;
                const pull = number => ({ number, title, state: 'closed', merged: true, draft: false, merged_at: merged.at,
                    html_url: `${html_url}/pull/${number}`, merge_commit_sha: merged.merge,
                    base: { ref: 'main', sha: base }, head: { ref: 'work', sha: merged.head } });
                return { statusCode: 200, body: merged && searchParams.get('state') !== 'open' ? merged.pulls.map(pull) : [] };
            } });
            try {
                const bin = join(scratch, 'bin');
                await mkdir(bin);
                const vendor = join(scratch, 'grok-vendor.mjs');
                await writeFile(vendor, `#!${process.execPath}\n${await readFile(join(repo, 'packages/tests/src/fixtures/fake-grok-usage-work.mjs'), 'utf8')}`, { mode: 0o700 });
                await symlink(vendor, join(bin, 'grok'));
                await relaunch(env => Object.assign(env, github.env, {
                    NODE_OPTIONS: `${env.NODE_OPTIONS} ${github.env.NODE_OPTIONS}`,
                    NO_PROXY: `${github.env.NO_PROXY},${home.hostname}`, no_proxy: `${github.env.no_proxy},${home.hostname}`,
                    PATH: `${bin}:${env.PATH}`, HAPPIER_GROK_PATH: vendor, GROK_CONNECTED_ACCOUNT_MODE: 'api-key',
                    XAI_API_KEY: 'synthetic-only', XAI_BASE_URL: 'http://127.0.0.1:1', GH_CONFIG_DIR: join(scratch, 'gh'),
                }));
                const { GITHUB_CONNECTED_ACCOUNT_SERVICE: service, GITHUB_PLUGIN_ID } = await source('packages/plugins/scm-github/src/observations/githubProviderContracts.ts');
                const { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID: localId } = await source('packages/plugins/scm-github/src/adapter.ts');
                const begun = ConnectedAccountAttemptResponseSchema.parse(await act(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.beginConnect,
                    { service, modeId: 'fine-grained-pat' }, true));
                assert.equal(begun.status, 'awaitingManual');
                await act(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.submitManual,
                    { attemptId: begun.attemptId, fields: { token: 'constructed-usage-work-forge-credential' } }, true);
                const { accounts: [connected] } = await act(CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1, { service });
                const { purpose } = resolveScmHostingConnectedAccountPurposeV1({ pluginId: GITHUB_PLUGIN_ID, localId }, service);
                await act('connectedServices.purposes.default.set', { purpose, machineId, target: { kind: 'account', account: connected.account.ref } }, true);

                const session = await spawn({ directory, agent: 'grok' });
                await send(session, 'Write the release report.');
                const turnId = await settles(session, 'completed');
                assert.equal(await readFile(file, 'utf8'), 'Written by the Work provider');
                await act('session.title.set', { sessionId: session, title: sessionTitle }, true);
                git('add', '--', 'release.txt');
                git('commit', '-m', title);
                const head = git('rev-parse', 'HEAD');
                const merge = git('commit-tree', `${head}^{tree}`, '-p', base, '-p', head, '-m', title);
                git('update-ref', 'refs/heads/main', merge, base);
                const outcome = async sessionId => {
                    const slice = await usageQuery({ session: sessionId, period: { relative: '30days' }, includeWorkEvidence: true, includeSessionEvidence: true,
                        includeContributions: true, includeComparison: false, includeQuota: false, includeQuotaHistory: false });
                    const row = slice.work?.outcomes.find(entry => entry.pullRequest.mergeCommitSha === merge);
                    const linked = new Set(row?.contributionIds);
                    const cost = (slice.accounting?.contributions ?? []).filter(entry => linked.has(entry.id) && entry.turnId === turnId)
                        .reduce((sum, entry) => sum + (entry.cost.reportedUsd ?? 0), 0);
                    return { state: row?.pullRequest.state, cost };
                };
                assert.deepEqual(await outcome(session), { state: undefined, cost: 0 }, 'Nothing is allocated before the merge');
                merged = { head, merge, at: new Date().toISOString(), pulls: [1] };
                let seen;
                await waitFor(async () => (seen = await outcome(session)).state === 'merged' && seen.cost === 1.25,
                    { ...observed, timeoutMs: 3 * minute, context: 'merged Work outcome' }).catch(error => { emit('work_outcome', seen); throw error; });
                assert.deepEqual(await outcome(this.session), { state: undefined, cost: 0 }, 'An unlinked Session stays unallocated');
                await openUsage('work', { period: '30days', metric: 'cost' });
                const row = page.getByTestId(/\.body\.merged-row-[0-9]+$/u).filter({ hasText: sessionTitle });
                await expect(row.getByText('$1.25', { exact: true })).toBeVisible({ timeout: 2 * minute });
                emit('merged_work_allocated', { cost: seen.cost });
                // Two merged pull requests claim the same commit: the turn belongs to neither, so its cost goes to none.
                merged.pulls = [1, 2];
                await waitFor(async () => (seen = await outcome(session)).cost === 0,
                    { ...observed, timeoutMs: 3 * minute, context: 'conflicting Work stays unallocated' }).catch(error => { emit('work_outcome', seen); throw error; });
                emit('conflicting_work_unallocated');
                await stop(session);
                await relaunch();
            } finally { await github.stop(); }
        },

        async plans() {
            const retire = [];
            const [lead, spare] = ['usage-ship-lead', 'usage-ship-spare'];
            const groupId = 'usage-ship-pool';
            const resetDelayMs = 3 * FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS;
            let vendor;
            try {
                await relaunch(async env => {
                    vendor = await startClaudeQuotaVendor({ scratch, env, accountIds: [lead, spare] }, retire);
                    Object.assign(env, { HAPPIER_E2E_FAKE_CLAUDE_NATIVE_SIGNED_OUT: '1', HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1' });
                    const shim = await claudeShim(scratch, 'usage-limit-once');
                    // The provider launches with a scoped environment, so its clock lives in the owned shim.
                    await writeFile(shim.executablePath, `process.env.HAPPIER_E2E_FAKE_CLAUDE_RESET_DELAY_MS = '${resetDelayMs}';\n${await readFile(shim.executablePath, 'utf8')}`);
                });
                const credentials = await readFixtureCliCredentials({ home, cliHomeDir: prepared.cliHomeDir });
                const serviceKey = buildQualifiedPluginContributionKey(vendor.service);
                await act('settings.set', { anchor: 'agents.accountStatus', value: { serviceKey, value: true } }, true);
                const reset = Math.ceil(Date.now() / 1000) * 1000 + 2 * 3_600_000;
                vendor.expose(lead, reset, 40);
                vendor.expose(spare, reset + 30 * minute, 10);
                await connectClaudeQuotaAccounts({ home, credentials, vendor, settings: {
                    usageLimitRecoverySettingsV1: { v: 1, mode: 'ask', resumePromptMode: 'standard' },
                    featureToggles: { 'sessions.usageLimitRecovery': true } } });
                const pool = await createQualifiedConnectedAccountGroup({ serverBaseUrl: home.origin, authToken: credentials.token,
                    legacyServiceId: CLAUDE_SUBSCRIPTION_SERVICE_ID, groupId, activeConnectedAccountId: lead, memberConnectedAccountIds: [lead, spare] });
                const ref = accountId => ({ service: vendor.service, accountId });
                const since = Date.now() - minute;
                const quota = async accountId => ConnectedServiceQuotaGetResultV1Schema.parse(await act(CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, {
                    source: { bindingKind: 'account', ref: ref(accountId) }, history: { range: { startAtMs: since, endAtMs: Date.now() + 1 }, pageSize: 50 } }));
                const accept = async (accountId, resetAt, pct, refresh = true) => {
                    vendor.expose(accountId, resetAt, pct);
                    if (refresh) await act(CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1, { account: ref(accountId), machineId }, true);
                    let accepted;
                    await waitFor(async () => {
                        accepted = await quota(accountId);
                        const meter = accepted.current?.meters.find(row => row.meterId === QUOTA_METER_ID);
                        return meter?.resetsAt === resetAt && meter.utilizationPct === pct;
                    }, { ...observed, context: `accepted vendor quota ${pct}` });
                    return accepted;
                };
                const pooled = await spawn({ bindings: { [serviceKey]: { source: 'connected', selection: 'group', groupId } } });
                await accept(lead, reset, 40, false);
                await accept(spare, reset + 30 * minute, 10, false);

                const select = async () => ConnectedServicePoolSelectionGetResponseV1Schema.parse(
                    await act('connectedServices.pools.selection.get', { machineId, group: pool.ref })).selection;
                const mountedOrder = async selection => {
                    const order = selection.decisionTrace.orderedEligibleCandidates.map(row => row.profileId);
                    await openUsage('plans');
                    const members = page.locator(`[data-testid^="${widget('plans', 'usage_capacity')}.body"]`);
                    const place = accountId => members.and(page.locator(`[data-testid$=".${accountId}"]`)).first();
                    await expect(place(order[0])).toBeVisible({ timeout: 90_000 });
                    const tops = [];
                    for (const accountId of order) tops.push((await place(accountId).boundingBox()).y);
                    assert.deepEqual(tops, [...tops].sort((left, right) => left - right), 'Plans must keep the selector order');
                    return order;
                };
                const before = await select();
                assert.equal(before.decisionTrace.activeProfileId, lead);
                const order = await mountedOrder(before);
                assert.deepEqual([...order].sort(), [lead, spare].sort());
                emit('mounted_selector_order', { selected: before.selected?.profileId, basis: before.decisionTrace.selectionBasis, order });

                // The picker hint is presentation only.
                for (const enabled of [false, true]) {
                    await act('settings.set', { anchor: 'session.providerLimits.routingHints', value: enabled }, true);
                    assert.equal((await act('settings.get', { anchor: 'session.providerLimits.routingHints' })).value, enabled);
                    const after = await select();
                    assert.deepEqual([after.selected, after.decisionTrace.activeProfileId], [before.selected, lead], 'The hint must not change the selection');
                }

                // The browser may run on another host, so read the saved bytes in the page.
                await page.evaluate(() => {
                    const create = URL.createObjectURL.bind(URL);
                    URL.createObjectURL = blob => { globalThis.usageSavedFile = blob; return create(blob); };
                });
                const download = page.waitForEvent('download', { timeout: 90_000 });
                void download.catch(() => undefined);
                await page.locator('[data-testid$=".calendarExport"]:visible').first().click();
                assert.match((await download).suggestedFilename(), /\.ics$/u);
                const calendar = await page.evaluate(() => globalThis.usageSavedFile.text());
                const stamp = new Date(reset).toISOString().replaceAll(/[-:]|\.\d+/gu, '');
                assert(calendar.startsWith('BEGIN:VCALENDAR') && calendar.includes(stamp), 'The calendar must name the reset');
                emit('calendar_exported');

                // Bind the held work to one Account, so a pool switch can't move it.
                await stop(pooled);
                const session = await spawn({ bindings: { [serviceKey]: { source: 'connected', selection: 'profile', profileId: lead } } });
                await send(session, 'Reach the fake provider limit.');
                const failed = await settles(session, 'failed');
                const limit = (await readFakeClaudeLogEvents(claude.logPath)).find(row => row.type === 'sdk_usage_limit');
                assert.equal(limit.resetAtMs - limit.ts, resetDelayMs);
                let accepted = await accept(lead, limit.resetAtMs, 100);
                let witness;
                await waitFor(async () => {
                    // The earlier window has a witness too. Hold the work on this reset only.
                    witness = getProviderAccountUsageQuotaPageFactsV1(accepted)?.resetWitness;
                    if (witness?.snapshot.recordId === accepted.current.recordId
                        && resolveProviderAccountUsagePaceWindow(witness.snapshot, QUOTA_METER_ID)?.resetAtMs === limit.resetAtMs) return true;
                    accepted = await quota(lead);
                    return false;
                }, { ...observed, context: 'reset witness' });
                const seal = await pendingSealer({ credentials, session: await readSession(session) });
                const [kept, cancelled] = [randomUUID(), randomUUID()];
                for (const [localId, text] of [[kept, 'Deliver this after the reset.'], [cancelled, 'Cancel this input.']]) {
                    assert.equal((await act('session.pending.resetStart.set', { sessionId: session, localId, serverId,
                        reset: { source: accepted.source, meterId: QUOTA_METER_ID, recordId: accepted.current.recordId,
                            witness: { id: witness.id, observedAtMs: witness.observedAtMs } },
                        initialInput: { content: seal({ role: 'user', content: { type: 'text', text }, localId }), targetMachineId: machineId } }, true)).didUpdate, true);
                }
                const queued = async () => (await listPendingQueueV2({ baseUrl: home.origin, token: auth.token, sessionId: session })).data.pending
                    .filter(row => row.requestedAction?.kind === 'reset_start').map(row => row.localId);
                assert.deepEqual((await queued()).sort(), [kept, cancelled].sort());
                assert.equal((await act(SESSION_PENDING_RESET_START_CANCEL_ACTION_ID_V1, { sessionId: session, localId: cancelled, serverId }, true)).outcome, 'removed');
                assert.deepEqual(await queued(), [kept]);
                const delivered = async () => (await readFakeClaudeLogEvents(claude.logPath)).filter(row =>
                    row.type === 'sdk_stdin' && row.hasUserText && row.userTextPreview?.includes('Deliver this after the reset.')).length;
                assert.equal(await delivered(), 0, 'Held work must wait for the reset');
                await wait(Math.max(0, limit.resetAtMs - Date.now() + 1_000));
                await accept(lead, limit.resetAtMs + 5 * 3_600_000, 5);
                await settles(session, 'completed', failed);
                assert.equal(await delivered(), 1);
                assert.deepEqual(await queued(), []);
                emit('reset_bound_start_delivered', { delivered: 1, cancelled: 1 });
                await stop(session);
                await relaunch();
            } finally {
                for (const release of retire) await release().catch(() => emit('fixture_retirement_failed', { owner: 'fake_vendor' }));
            }
        },

        async coach() {
            let vendor;
            await relaunch(async env => {
                vendor = await prepareCoachReceiptVendor({ scratch, env });
            });
            const before = await readUsage(30);
            await replayCoachReceipt({ home, live, label, emit, vendor, fixture });
            // This vendor reports parts without a total. The signed read and the page must both count them.
            const after = await readUsage(30);
            assert.equal(after.total - before.total, 2 * (after.events - before.events));
            await openOverview(after.total);
            emit('parts_only_usage_shown', { from: before.total, to: after.total });
        },

        async widgets() {
            await openUsage('overview', { period: '30days', metric: 'tokens' });
            const title = page.getByTestId(`${summary}.frame.title`);
            const original = await title.innerText();
            const menu = async id => {
                await page.getByTestId(id).hover();
                await page.getByTestId(`${id}.menuTrigger`).click();
            };
            await menu(summary);
            await page.getByTestId('rename').click();
            await page.getByTestId(`${summary}-title-input`).fill('Edited summary');
            await page.getByTestId(`${summary}-title-input`).press('Enter');
            await expect(title).toHaveText('Edited summary');
            await menu(daily);
            await page.getByTestId('remove').click();
            await expect(page.getByTestId(daily)).toHaveCount(0);
            await openUsage('overview');
            await expect(title).toHaveText('Edited summary', { timeout: 90_000 });
            await expect(page.getByTestId(daily)).toHaveCount(0);
            await page.getByTestId('usage-area.preset.reset').click();
            // The notice stays for four seconds, or for as long as the pointer rests on Undo.
            const undo = page.getByTestId('current-session-presentation-notice-undo');
            await undo.hover();
            await expect(page.getByTestId(daily)).toBeVisible({ timeout: minute });
            await undo.click();
            await expect(page.getByTestId(daily)).toHaveCount(0);
            await openUsage('overview');
            await expect(title).toHaveText('Edited summary', { timeout: 90_000 });
            await page.getByTestId('usage-area.preset.reset').click();
            await expect(title).toHaveText(original, { timeout: minute });
            await expect(page.getByTestId(daily)).toBeVisible();
            emit('preset_edit_reset_undo');

            // One definition everywhere: a page group pins its period, Home and the Project hold their own values.
            const account = { serverId, accountId };
            const { definition, bindings } = placement(presets.find(preset => preset.id === 'overview'), 'usage_period_summary');
            const place = async (surface, overrides = {}) => {
                const id = randomUUID();
                await act('widgets.item.add', { surface, instance: { v: 1, id, definition, bindings: { ...bindings, ...overrides } } }, true);
                return id;
            };
            const value = entry => ({ kind: 'value', value: entry });
            const own = Object.fromEntries(Object.entries({ agents: [], machines: [], projects: [], sources: [], session: null, costBasis: 'auto' })
                .map(([path, entry]) => [path, value(entry)]));
            // Each host names the card its own way and draws its body only near the viewport. Sections loading
            // above can push it out again, so keep it in view as a reader would; in view it must show its number.
            const shows = async (id, tokens) => {
                const card = page.locator(`[data-testid$=".widget.${id}"], [data-testid^="home-hub.section."][data-testid$="${id}"]`).filter({ visible: true }).first();
                const figure = new Intl.NumberFormat('en-US').format(tokens);
                await expect(async () => {
                    await card.scrollIntoViewIfNeeded({ timeout: 10_000 });
                    // The figure is a text of its own; the card's joined text runs it into the next line's number.
                    await expect(card.getByText(figure, { exact: true }).first()).toBeVisible({ timeout: 10_000 });
                }).toPass({ timeout: 90_000 });
            };

            const layoutId = randomUUID();
            const usageArea = { kind: 'corePage', pageId: 'usage', area: 'main' };
            await act('widgets.area.layout.create', { surface: { ...account, owner: usageArea }, layoutId, name: 'Pinned group' }, true);
            const saved = { ...account, owner: { ...usageArea, layoutId } };
            const [grouped, following] = [await place(saved), await place(saved)];
            await act('widgets.group.create', { surface: saved, groupId: randomUUID(), instanceIds: [grouped], title: 'Thirty days',
                context: { period: value({ relative: '30days' }) } }, true);
            const claudeOnly = { sources: ['claude-assistant-usage'] };
            const [claudeMonth, claudeWeek] = [(await readUsage(30, claudeOnly)).total, (await readUsage(7, claudeOnly)).total];
            assert.equal(claudeMonth - claudeWeek, native.claude.older);
            await openUsage(layoutId, { period: '7days', metric: 'tokens', scope: JSON.stringify(claudeOnly) });
            await shows(grouped, claudeMonth);
            await shows(following, claudeWeek);
            emit('group_pinned_period', { grouped: claudeMonth, following: claudeWeek });

            const homeSurface = { ...account, owner: { kind: 'home' } };
            const [month, week] = [await readUsage(30), await readUsage(7)];
            const onHome = [await place(homeSurface, { ...own, period: value({ relative: '30days' }) }),
                await place(homeSurface, { ...own, period: value({ relative: '7days' }) })];
            await live.openMounted('/home', {}, ['home-hub'], { page });
            await shows(onHome[0], month.total);
            await shows(onHome[1], week.total);

            const directory = join(scratch, 'work');
            const opened = await act('projects.open', { serverId, machineId, source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' } }, true);
            assert.equal(opened.kind, 'opened');
            const { items } = await act('projects.list', { serverId });
            const { project: { projectKey } } = items.find(item => item.workspaceAddress.workspaceId === opened.workspace.workspaceId);
            const projectTotal = tokensOf((await usageQuery({ period: { relative: '30days' }, projects: [projectKey] })).accounting.totals);
            assert(projectTotal > 0 && projectTotal < month.total, 'The Project must hold only its own work');
            const onProject = await place({ ...account, owner: { kind: 'project', projectId: projectKey } },
                { ...own, projects: bindings.projects, period: value({ relative: '30days' }) });
            await live.openMounted(`/projects/${encodeURIComponent(opened.workspace.workspaceId)}/overview`, {}, ['project-overview-main'], { page });
            await shows(onProject, projectTotal);
            emit('home_and_project_copies', { home: [month.total, week.total], project: projectTotal });

            await live.openMounted(`/session/${encodeURIComponent(this.session)}/usage`, {}, ['usage-page.header'], { page });
            await expect(page.locator('[data-testid$=".body.autopsy.summary"]:visible').first()).toContainText('34', { timeout: 90_000 });
            emit('session_usage_scoped', { tokens: 34 });
        },

        async snapshot() {
            // An installed external plugin's widget, posted to its own Session's Board as a snapshot.
            const pluginId = 'qa.usage-placement-plots';
            const title = 'Placement snapshot chart';
            const project = join(scratch, 'snapshot-plugin');
            await cp(values['snapshot-plugin'], project, { recursive: true, verbatimSymlinks: true });
            const installed = await cli('plugins', 'install', project, '--dev');
            const { artifactId } = installed.data ?? {};
            if (artifactId) {
                const { request: review } = await act('approval.request.get', { artifactId });
                assert.deepEqual([review.actionId, review.actionArgs.path, review.preview.pluginInstall.pendingReview.review.pluginId],
                    ['plugins.install', project, pluginId]);
                assert.equal((await act('approval.request.decide', { artifactId, decision: 'approve' }, true)).status, 'executed');
            } else assert(installed.ok, 'plugin_install_refused');
            const { plugins } = await act('plugins.list', {});
            assert.equal(plugins.find(plugin => plugin.pluginId === pluginId)?.enabled, true);
            emit('external_plugin_installed');

            const session = await spawn();
            const route = `/session/${encodeURIComponent(session)}/details`;
            const board = async options => {
                const opened = await live.openMounted(route, { details: 'board' }, ['session-board-pane-surface-add-trigger'], options);
                return { opened, cards: opened.getByTestId(/^session-board-item-[a-f0-9-]{36}$/u).filter({ hasText: title }) };
            };
            const reads = async card => {
                // The reading layer lies over the bars, so point at the bar's place as a mouse would. Its text floats over the page.
                await card.getByTestId('plugin-declarative-chart-bucket-"Station one"').hover({ force: true });
                const reading = page.getByTestId('plugin-declarative-chart-lens-lens').filter({ visible: true });
                await expect(reading).toHaveText(/^Station one.*[^0-9]731$/u);
                await page.mouse.move(0, 0);
                await expect(reading).toHaveCount(0);
            };
            const { opened, cards } = await board({ page });
            page = opened;
            await page.getByTestId('session-board-pane-surface-add-trigger').click();
            await page.getByText(title, { exact: true }).filter({ visible: true }).last().click();
            await page.getByRole('button', { name: 'Add to the board', exact: true }).filter({ visible: true }).last().click();
            await expect(cards).toHaveCount(1, { timeout: minute });
            // The panel stays open to add another. Close it as a person would.
            await page.keyboard.press('Escape');
            await expect(page.getByTestId('session-board-pane-surface-add-popover')).toBeHidden();
            await reads(cards.first());
            await cards.first().getByTestId(/-actions$/u).filter({ visible: true }).first().click();
            await page.getByText(/^Post a snapshot to this board/u).filter({ visible: true }).last().click();
            await reads(page.getByTestId(/\.snapshot\.document$/u));
            await expect(cards).toHaveCount(1);
            await page.getByTestId(/\.snapshot\.primary$/u).click();
            await expect(cards).toHaveCount(2, { timeout: minute });
            await page.close();

            // A cold page still holds the posted numbers.
            page = undefined;
            const cold = await board();
            page = cold.opened;
            await expect(cold.cards).toHaveCount(2, { timeout: minute });
            const posted = cold.cards.filter({ hasText: /\bas of\b|\bposted by\b/iu });
            await expect(posted).toHaveCount(1);
            await reads(posted);
            await live.capture(page, 'snapshot-posted');
            await stop(session);
            emit('snapshot_posted_and_reopened', { value: 731 });
        },

        async choices() {
            // Dismiss and Snooze change what a person sees of one finding, never its evidence, and can be taken back.
            const query = { period: { endMs: Date.now() }, includeComparison: false, includeQuota: false };
            const coach = async () => (await usageQuery(query)).coach;
            const { findings: [found], evaluations } = await coach();
            assert(found, 'Imported native history must give Coach a finding');
            const insufficient = evaluations.filter(concept => concept.status === 'insufficient_evidence');
            assert(insufficient.length > 0 && insufficient.every(concept => concept.missingEvidence.length > 0),
                'A check without evidence must name what is missing');
            const reads = async () => (await coach()).findings.find(finding => finding.evidenceKey === found.evidenceKey);
            const reference = { query, evidenceKey: found.evidenceKey };
            for (const dismissed of [true, false]) {
                await act('usage.coach.dismiss', { ...reference, dismissed }, true);
                assert.equal((await reads()).state.dismissed, dismissed);
            }
            for (const untilMs of [Date.now() + day, null]) {
                await act('usage.coach.snooze', { ...reference, untilMs }, true);
                const seen = await reads();
                assert.deepEqual([seen.state.snoozedUntilMs, seen.evidence], [untilMs, found.evidence]);
            }
            emit('coach_choices_kept', { detector: found.detectorId, insufficient: insufficient.length });
        },

        async recap() {
            // The recap and the file a person saves carry the same signed total, and only the fields that were picked.
            const month = await readUsage(30);
            const query = { period: { relative: '30days' } };
            const made = await act('usage.recap.private.compose', { query, selectedFields: ['tokens', 'modelMix'] });
            assert.deepEqual([made.kind, made.selectedFields, made.unavailableFields], ['composed', ['tokens', 'modelMix'], []]);
            const exported = await act('usage.export', { query, format: 'json', fields: ['totals'] });
            const file = JSON.parse(Buffer.from(exported.base64, 'base64').toString('utf8'));
            assert.deepEqual([exported.mediaType, exported.fields], ['application/json', ['totals']]);
            assert.equal(resolveUsageMeasuredTokens(made.facts.tokens).total, month.total);
            assert.equal(made.facts.modelMix.reduce((sum, row) => sum + row.tokens, 0), month.total);
            assert.deepEqual([Object.keys(file.accounting), tokensOf(file.accounting.totals)], [['totals'], month.total]);
            const { accounting } = await usageQuery(query);
            const amounts = ({ cost }) => [cost.reportedUsd, cost.estimatedUsd, cost.costSource];
            assert.deepEqual(amounts(file.accounting.totals), amounts(accounting.totals));
            emit('recap_and_export_agree', { total: month.total });
        },

        async views() {
            // A person's own view: rename, reorder, select, reread and delete through the same Actions the App uses.
            const surface = { serverId, accountId, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } };
            const list = async () => (await act('widgets.area.layout.list', { surface })).layouts;
            const known = (await list()).length;
            const [first, second] = [randomUUID(), randomUUID()];
            for (const [layoutId, name] of [[first, 'First view'], [second, 'Second view']]) {
                await act('widgets.area.layout.create', { surface, layoutId, name }, true);
            }
            const at = async layoutId => (await list()).find(layout => layout.surface.owner.layoutId === layoutId);
            const change = async (action, layoutId, fields = {}) => act(`widgets.area.layout.${action}`,
                { surface: { ...surface, owner: { ...surface.owner, layoutId } }, expectedRevision: (await at(layoutId)).revision, ...fields }, true);
            const outdated = (await at(first)).revision;
            await change('rename', first, { name: 'Renamed view' });
            await change('reorder', second, { position: { anchorId: (await at(first)).artifactId, placement: 'before' } });
            const layouts = await list();
            assert.equal(layouts.length, known + 2);
            assert.equal(layouts.find(layout => layout.surface.owner.layoutId === first).name, 'Renamed view');
            const order = layouts.map(layout => layout.surface.owner.layoutId);
            assert(order.indexOf(second) < order.indexOf(first), 'The moved view must come first');
            const stale = await act('widgets.area.layout.rename', { surface: { ...surface, owner: { ...surface.owner, layoutId: first } },
                expectedRevision: outdated, name: 'Lost edit' }, true).then(() => 'accepted', () => 'refused');
            assert.equal(stale, 'refused', 'A rename from an outdated view must not win');
            for (const layoutId of [first, second]) await change('delete', layoutId);
            assert.equal((await list()).length, known);
            emit('user_views_managed', { created: 2, deleted: 2 });
        },

        async baselines() {
            // An older Codex rollout reports its Session's running total. A period counts only what was added inside it.
            const [month, week] = [await readUsage(30), await readUsage(7)];
            const id = randomUUID();
            const rollout = join(native.codex.sessions, `rollout-${id}.jsonl`);
            const running = (age, input, output) => ({ timestamp: new Date(Date.now() - age).toISOString(), type: 'event_msg',
                payload: { type: 'token_count', info: { total_token_usage: codexUsage(input, output) } } });
            await writeFile(rollout, jsonl([
                { timestamp: new Date(Date.now() - 10 * day).toISOString(), type: 'session_meta', payload: { id, cwd: scratch } },
                { timestamp: new Date(Date.now() - 10 * day).toISOString(), type: 'turn_context', payload: { turn_id: randomUUID(), cwd: scratch, model: 'gpt-5.4' } },
                running(10 * day, 400, 100), running(minute, 440, 120),
            ]));
            await reaches(month.total + 560, 'spanning cumulative Session');
            await reaches(week.total + 60, 'cumulative Session inside the period', 7);
            await appendFile(rollout, jsonl([running(0, 450, 125)]));
            await reaches(month.total + 575, 'appended cumulative total');
            await reaches(week.total + 75, 'appended cumulative total inside the period', 7);
            total = month.total + 575;
            await openOverview(total);
            emit('cumulative_baseline_kept', { month: 575, week: 75 });
        },

        async remeasure() {
            const usage = await measure('unchanged_after_import');
            const appendedAt = performance.now();
            await appendCodexTurn(native.codex, 5, 2);
            await reaches(usage.total + 7, 'measured append');
            emit('append_counted', { ms: Math.round(performance.now() - appendedAt) });
            await measure('after_append');
            // Limits always says something, read or not: never a title over nothing.
            const limits = page.locator(`[data-testid^="${widget('overview', 'usage_capacity')}.body"]`).first();
            await limits.scrollIntoViewIfNeeded();
            await expect(limits).toHaveText(/\S/u, { timeout: minute });
            await live.capture(page, 'overview-data');
            await openUsage('sources');
            await live.capture(page, 'sources');
        },
    };
    /** Give the next step a clean vendor boundary and page after a recorded failure. */
    const recover = async () => {
        await page?.close();
        page = undefined;
        await relaunch();
    };
    return { steps, recover };
}

/** Pending input takes the Session's own content envelope in either Account mode. */
async function pendingSealer({ credentials, session }) {
    if (accountMode === 'plain') return payload => ({ t: 'plain', v: payload });
    const { encryptStoredSessionPayload, openSessionEncryptionContextFromCredentials } =
        await source('apps/cli/src/session/transport/encryption/sessionEncryptionContext.ts');
    const ctx = await openSessionEncryptionContextFromCredentials(credentials, session);
    assert(ctx, 'pending_session_key_unavailable');
    return payload => ({ t: 'encrypted', c: encryptStoredSessionPayload({ mode: 'e2ee', ctx, payload }) });
}

const { prepareCliSourceNativeCustody } = await source('apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs');
await prepareCliSourceNativeCustody(repo, process.env, { sessionTargets: false });
const version = await fetch(new URL('/v1/version', home), { redirect: 'error' });
assert.equal((await version.json()).source_sha, values['home-sha'], 'Usage Home revision is not the named cut');

const live = await openLiveUsageApp({ app, home, label, accountMode, emit, cdpUrl: values['cdp-url'], captureDir: values.captures });
let failed = true;
try {
    await withLiveUsageAccount({ app, home, label, emit, prepareDaemon, prepareAccount: live.prepareAccount }, async fixture => {
        assert.equal((await (await fixture.request('/v1/account/encryption')).json()).mode, accountMode, 'account_mode_mismatch');
        const { steps, recover } = journey(live, fixture);
        const chosen = values.steps?.split(',')
            ?? Object.keys(steps).filter(name => name !== 'snapshot' || values['snapshot-plugin']);
        const broken = [];
        for (const name of chosen) {
            emit('step_started', { name });
            try {
                await steps[name]();
                emit('step_passed', { name });
            } catch (error) {
                emit('step_failed', { name, message: String(error.message).slice(0, 600) });
                if (!values['keep-going']) throw error;
                broken.push(name);
                await recover();
            }
        }
        assert.deepEqual(broken, [], 'Some journey steps failed');
        if (!values.steps) emit('usage_ship_journey_passed', { mode: accountMode, homeSha: values['home-sha'], steps: chosen.length });
    });
    failed = false;
} finally {
    await live.close().catch(error => {
        emit('fixture_retirement_failed', { owner: 'worker_browser' });
        if (!failed) throw error;
    });
}
