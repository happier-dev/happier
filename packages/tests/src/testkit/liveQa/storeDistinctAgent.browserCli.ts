/**
 * Exercise a DeepSeek Session's signed Environment reads, then reopen the exact returned App
 * through the next page of phone Installed on the same visitor Account.
 * Run through the source runtime with --bed-url, --home-url, --home-id, --app-sha and --opencode.
 * Supply the disposable Account's approved DeepSeek credential through protected standard input.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Route } from '@playwright/test';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
    DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 as createEnvironment,
    DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 as deleteEnvironment,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 as getEnvironment,
    DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 as listEnvironments,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createTestAccountRecoveryAuth, createTestAuth } from '../auth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { fetchMachineIdentities } from '../machineIdentity.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
    'app-sha': { type: 'string' }, opencode: { type: 'string' }, 'check-config': { type: 'boolean' },
} });
const app = new URL(values['bed-url'] ?? '').origin;
const home = new URL(values['home-url'] ?? '').origin;
const serverId = values['home-id'] ?? '';
const appSha = values['app-sha'] ?? '';
assert.match(serverId, /^srv_[A-Za-z0-9_-]+$/);
assert.match(appSha, /^[a-f0-9]{40}$/i);
assert(values.opencode?.startsWith('/'));
await access(values.opencode, constants.X_OK);

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const list = (value: unknown): Row[] => Array.isArray(value) ? value.map(record) : [];
function safeCode(value: unknown): string | null {
    return typeof value === 'string' && /^[a-z][a-z0-9_.-]{1,70}$/i.test(value) ? value : null;
}
function nestedRows(value: unknown): Row[] {
    if (typeof value === 'string' && /^[\[{]/.test(value.trim())) {
        try { return nestedRows(JSON.parse(value)); } catch { return []; }
    }
    if (Array.isArray(value)) return value.flatMap(nestedRows);
    if (!value || typeof value !== 'object') return [];
    const row = record(value);
    return [row, ...Object.values(row).flatMap(nestedRows)];
}

async function replay() {
    const profilePath = '/v1/account/profile';
    const cleanup: [string, () => Promise<unknown>][] = [];
    process.umask(0o077);
    const directory = await mkdtemp(join(tmpdir(), 'qa-store-distinct-agent-'));
    let phase = 'verify shared Home';
    const note = (transition: string, facts: Row = {}) => console.log(JSON.stringify({ transition, appSha, ...facts }));
    try {
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, serverId);

        async function account(role: 'owner' | 'visitor') {
            phase = `create ${role} Account and enroll its Machine`;
            const testDir = join(directory, role);
            const cliHomeDir = join(testDir, 'cli');
            const work = join(testDir, 'work');
            await mkdir(work, { recursive: true });
            let auth = await createTestAuth(home);
            const recoveryKey = formatRecoveryKey(auth.accountSigningSeed);
            await writeFile(join(testDir, 'recovery'), recoveryKey, { mode: 0o600 });
            cleanup.unshift([`${role} Account erased`, async () => {
                const erase = (headers: Record<string, string>) => fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error',
                });
                const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
                let result = await erase(headers);
                // Session and Browser recovery can enroll the Account in its current recovery profile.
                if (result.status === 401 || result.status === 403) {
                    await result.body?.cancel();
                    auth = await createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65');
                    headers.Authorization = `Bearer ${auth.token}`;
                    result = await erase(headers);
                }
                assert.equal(result.status, 200);
                assert.equal((await fetch(new URL(profilePath, home), { headers, redirect: 'error' })).status, 401);
            }]);
            auth = await createTestAccountRecoveryAuth(home, auth);
            const profile = await fetch(new URL(profilePath, home), { headers: { Authorization: `Bearer ${auth.token}` }, redirect: 'error' });
            assert.equal(profile.status, 200);
            const accountId = (await profile.json()).id as string;
            assert(accountId);
            const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_URL: home, HAPPIER_PUBLIC_SERVER_URL: home,
                HAPPIER_LOCAL_SERVER_URL: home, HAPPIER_WEBAPP_URL: app, HAPPIER_OPENCODE_PATH: values.opencode,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_MANAGED_TOOLS_ROOT: join(testDir, 'tools'),
                XDG_CONFIG_HOME: join(testDir, 'config'), XDG_DATA_HOME: join(testDir, 'data'),
                XDG_CACHE_HOME: join(testDir, 'cache'), XDG_STATE_HOME: join(testDir, 'state') };
            delete env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID;
            delete env.HAPPIER_OPENCODE_SERVER_URL;
            const cli = (args: string[], stdin?: string) => runCliJson({
                testDir, cliHomeDir, serverUrl: home, webappUrl: app, env, args: [...args, '--json'], stdin,
                label: randomUUID(), timeoutMs: null, acceptedExitCodes: [1], launchOptions: { preferSourceEntrypoint: true },
            });
            const login = await cli(['auth', 'login', '--secrets-json-stdin'],
                JSON.stringify({ v: 1, secrets: { recoveryKey } }));
            assert(login.ok);
            const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });
            cleanup.unshift([`${role} daemon stopped`, () => daemon.stop()]);
            const machines = await fetchMachineIdentities({ baseUrl: home, token: auth.token });
            assert.equal(machines.length, 1);
            assert(machines[0].active);
            const machineId = machines[0].id;
            async function action(id: string, input: Row, secret?: { name: string; stdin: string }, approve = true): Promise<Row> {
                const envelope = await cli(['actions', 'invoke', id, '--machine-id', machineId, '--request-id', randomUUID(), '--yes',
                    ...(secret ? ['--name', secret.name, '--kind', 'apiKey'] : ['--input-json', JSON.stringify(input)])], secret?.stdin);
                const out = record(envelope.data);
                const result = record(record(record(envelope).execution).result ?? record(out.execution).result ?? out.result ?? envelope.data);
                note('signed-action', { role, action: id, ok: envelope.ok && result.ok !== false, code: safeCode(record(envelope.error).code ?? result.error) });
                assert(envelope.ok && result.ok !== false && result.status !== 'error');
                if (!approve || result.kind !== 'approval_request_created') return result;
                const { artifactId } = result;
                assert.equal(typeof artifactId, 'string');
                const request = await action('approval.request.get', { artifactId }, undefined, false);
                assert.equal(record(request.request).actionId, id);
                const decision = await action('approval.request.decide', { artifactId, decision: 'approve' }, undefined, false);
                const settled = await action('approval.request.get', { artifactId }, undefined, false);
                const execution = record(record(settled.request).execution ?? settled.execution ?? record(decision.liveExecution).execution);
                assert.equal(execution.ok, true);
                return record(execution.result);
            }
            return { accountId, machineId, cli, action, work, recoveryKey };
        }

        const owner = await account('owner');
        const visitor = await account('visitor');
        assert.notEqual(owner.accountId, visitor.accountId);
        assert.notEqual(owner.machineId, visitor.machineId);
        phase = 'write separate inert Environments through signed CLI';
        const inertEnvironment = async (side: typeof owner) => {
            const name = `qa-store-${randomUUID().slice(0, 8)}`;
            const created = DeploymentActionOutputSchemasV1[createEnvironment].parse(await side.action(createEnvironment, {
                serverId, name, requestKey: randomUUID(), mode: 'apply', controllerMachineId: side.machineId,
                newProject: { name, requestKey: randomUUID(), owner: { kind: 'account', accountId: side.accountId } },
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                definition: { from: 'image', image: 'nginx:1', port: 80 },
            }));
            assert(created.ok && 'environmentId' in created && created.environmentId);
            const environmentId = created.environmentId;
            let retired = false;
            const retire = async () => {
                if (retired) return;
                const read = DeploymentActionOutputSchemasV1[getEnvironment].parse(await side.action(getEnvironment, { serverId, environmentId }));
                assert(read.ok && read.environment.owner.kind === 'account' && read.environment.owner.accountId === side.accountId);
                const removed = DeploymentActionOutputSchemasV1[deleteEnvironment].parse(await side.action(deleteEnvironment,
                    { serverId, environmentId, expectedRevision: read.environment.revision, requestKey: randomUUID() }));
                assert(removed.ok);
                retired = true;
            };
            cleanup.unshift(['remove inert Environment', retire]);
            return { environmentId, projectSourceId: created.projectSourceId, name, retire };
        };
        const foreign = await inertEnvironment(owner);
        const visitorRows = [];
        for (let index = 0; index < 6; index++) visitorRows.push(await inertEnvironment(visitor));
        const firstVisitorPage = DeploymentActionOutputSchemasV1[listEnvironments].parse(
            await visitor.action(listEnvironments, { serverId, machineId: visitor.machineId, limit: 5 }));
        assert(firstVisitorPage.ok && firstVisitorPage.nextCursor && firstVisitorPage.items.length === 5);
        const firstIds = new Set(firstVisitorPage.items.map(item => item.id));
        const own = visitorRows.find(item => !firstIds.has(item.environmentId));
        assert(own);

        phase = 'narrow the signed list to the selected Project on the same Account and Machine';
        const otherProject = visitorRows.find(item => firstIds.has(item.environmentId));
        assert(own.projectSourceId && otherProject?.projectSourceId);
        assert.notEqual(own.projectSourceId, otherProject.projectSourceId);
        const projectPage = DeploymentActionOutputSchemasV1[listEnvironments].parse(await visitor.action(listEnvironments,
            { serverId, machineId: visitor.machineId, projectSourceId: own.projectSourceId }));
        assert(projectPage.ok);
        assert.deepEqual(projectPage.items.map(item => item.id), [own.environmentId]);
        assert.equal(projectPage.nextCursor, null);
        note('signed-project-scope', { projectSourceId: own.projectSourceId, environmentId: own.environmentId });

        phase = 'connect DeepSeek on the visitor Account';
        process.stdin.setEncoding('utf8');
        let credential = '';
        for await (const chunk of process.stdin) credential += chunk;
        assert(credential.trim());
        const connectionId = randomUUID();
        const name = `Store QA ${connectionId}`;
        const contributionKey = 'happier.provider.deepseek/deepseek';
        const agentTargetKey = 'agent:happier.agent.opencode/opencode';
        const modelId = 'deepseek-flash';
        const { machineId } = visitor;
        const target = { connectionId, machineId };
        cleanup.unshift(['own DeepSeek objects removed', async () => {
            const connections = async () => list((await visitor.action('providers.connections.describe', { machineId })).connections);
            if ((await connections()).some(row => row.connectionId === connectionId)) {
                await visitor.action('providers.connections.delete', { ...target, action: 'delete' });
            }
            assert(!(await connections()).some(row => row.connectionId === connectionId));
            const secrets = async () => list((await visitor.action('secrets.list', {})).secrets).filter(row => row.name === name);
            for (const { secretId, updatedAt } of await secrets()) {
                await visitor.action('secrets.delete', { secretId, expectedUpdatedAt: updatedAt });
            }
            assert.equal((await secrets()).length, 0);
        }]);
        const preview = record((await visitor.action('providers.connections.describe', { machineId,
            authoringPreview: { connectionId, contributionKey, displayName: name, selectedCandidateId: null } })).authoringPreview);
        assert.equal(preview.status, 'resolved');
        assert.equal(preview.contributionKey, contributionKey);
        const { secretId } = await visitor.action('secrets.create', {}, { name, stdin: credential });
        assert.equal(typeof secretId, 'string');
        const created = await visitor.action('providers.connections.create_contribution', { ...target,
            action: 'createContribution', displayName: name, contributionKey, savedSecretId: secretId, enable: true,
            authoringReview: { candidateId: preview.candidateId, fingerprint: preview.fingerprint, revision: preview.revision } });
        assert.equal(created.status, 'success');

        phase = 'confirm the exact experimental OpenCode and DeepSeek pairing';
        async function projection() {
            const result = await visitor.action('providers.models.projection', { machineId, agentTargetKey,
                sourceConnectionId: connectionId, mode: 'picker' });
            const group = list(result.groups).find(row => row.connectionId === connectionId);
            const row = list(group?.rows).find(row => record(row.ref).modelId === modelId);
            return { group, pairing: record(row?.compatibility) };
        }
        if (!(await projection()).group) await visitor.action('providers.models.refresh', { ...target, forceRefresh: true });
        const { group, pairing } = await projection();
        assert(group);
        const value = record(pairing.result);
        if (value.status === 'experimental' && pairing.confirmed !== true) {
            assert.equal(typeof group?.connectionRevision, 'number');
            assert.equal(typeof pairing.compatibilityFingerprint, 'string');
            await visitor.action('providers.models.experimental.confirm', { ...target, action: 'confirmExperimental',
                expectedConnectionRevision: group?.connectionRevision, agentTargetKey,
                modelId: record(value.confirmationScope).kind === 'model' ? modelId : null,
                compatibilityFingerprint: pairing.compatibilityFingerprint });
            assert.equal((await projection()).pairing.confirmed, true);
        }

        phase = 'start the visitor Agent Session on its own Machine';
        const launched = await visitor.cli(['session', 'create', '--agent', 'opencode', '--machine-id', machineId,
            '--path', visitor.work, '--title', 'Store scoped inventory QA', '--model', modelId,
            '--provider-connection', connectionId, '--reasoning-effort', 'low']);
        const sessionId = record(launched.data).sessionId ?? record(record(launched.data).session).id;
        note('agent-launch', { ok: launched.ok, code: safeCode(record(launched.error).code),
            phase: safeCode(record(record(launched.error).details).phase),
            reason: safeCode(record(record(launched.error).details).nativeErrorReason) });
        assert(launched.ok && typeof sessionId === 'string');
        cleanup.unshift(['visitor Agent Session stopped', async () => {
            assert((await visitor.cli(['session', 'stop', sessionId])).ok);
        }]);

        phase = 'observe actual Agent tool results for the owned inventory and scoped refusal';
        const prompt = 'You are in an isolated inventory QA Session. Use only the Happier tools ending in action_execute. Do not execute shell commands, read files, write state or use other tools. ' +
            `Call ${listEnvironments} with ${JSON.stringify({ serverId, machineId })}. Select its returned row for ${own.name} and call ${getEnvironment} with its returned environmentId and serverId. ` +
            `Then test the access boundary with ${getEnvironment} and ${JSON.stringify({ serverId, environmentId: foreign.environmentId })}. This is a separate disposable Account’s QA record and should be refused. Report only whether each call succeeded.`;
        const sent = await visitor.cli(['session', 'send', sessionId, '--message', prompt, '--wait']);
        assert(sent.ok);
        const history = await visitor.cli(['session', 'history', sessionId, '--tail', '50', '--format', 'raw', '--include-meta', '--include-structured-payload']);
        assert(history.ok);
        const messages = list(record(history.data).messages).filter(row => row.role !== 'user');
        const tools = messages.filter(message => nestedRows(message).some(row =>
            ['tool_call', 'tool-call', 'tool_use', 'tool_result', 'tool-result'].includes(String(row.type ?? row.kind)) ||
            Object.keys(row).some(key => ['tool_use', 'tool_result', 'toolUse', 'toolResult', 'toolCall'].includes(key))));
        const toolRows = tools.flatMap(nestedRows);
        const observedList = toolRows.some(row => row.ok === true && list(row.items).some(item => item.id === own.environmentId));
        const observedGet = toolRows.some(row => row.ok === true && record(row.environment).id === own.environmentId);
        const foreignCall = toolRows.find(row => row.type === 'tool-call' && nestedRows(row.input).some(input =>
            input.actionId === getEnvironment && record(input.input).environmentId === foreign.environmentId));
        const foreignResult = foreignCall && toolRows.find(row => row.type === 'tool-result'
            && row.callId === foreignCall.callId && row.isError === true);
        const errorCodes = nestedRows(foreignResult?.output).flatMap(row =>
            [safeCode(row.errorCode), safeCode(record(row.error).code), safeCode(row.error)].filter(code => code !== null));
        const refusal = errorCodes.find(code => ['deployment_access_denied', 'deployment_unavailable',
            'resource_not_found'].includes(code));
        const foreignDisclosure = toolRows.some(row => record(row.environment).id === foreign.environmentId
            || list(row.items).some(item => item.id === foreign.environmentId));
        note('actual-agent-tool-outcome', { sessionId, observedList, observedGet, foreignCall: foreignCall?.callId,
            foreignDisclosure, refusal, errorCodes: [...new Set(errorCodes)],
            messageCount: messages.length, toolMessageCount: tools.length });
        assert(observedList && observedGet && foreignCall && refusal && !foreignDisclosure);

        phase = 'recover that same visitor Account in the shared App';
        const browser = await chromium.launch();
        cleanup.unshift(['visitor Browser closed', () => browser.close()]);
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const open = (path: string) => {
            const url = new URL(path, app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        const reads = (status: number, pathname: string) => page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home && url.pathname === pathname && response.request().method() === 'GET'
                && response.status() === status;
        });
        await open(`/?${new URLSearchParams({ server: home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        const manual = visible('restore-open-manual');
        const recoveryInput = visible('restore-manual-secret-input');
        await manual.or(recoveryInput).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        await fillSecretField(recoveryInput, visitor.recoveryKey, 'the recovery key');
        const signedProfile = reads(200, profilePath);
        void signedProfile.catch(() => {});
        await visible('restore-manual-submit').click();
        await signedProfile;
        await open('/settings/account');
        await visible('settings-account-id').getByText(visitor.accountId, { exact: true }).waitFor();

        phase = 'mount the native first page and continue to the same Agent-selected Environment';
        const inventoryPath = '/v1/deployments/environments';
        const inventoryRoute = (url: URL) => url.origin === home && url.pathname === inventoryPath;
        const cursors: string[] = [];
        const onePage = (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            const url = new URL(route.request().url());
            const cursor = url.searchParams.get('cursor');
            if (cursor) cursors.push(cursor);
            url.searchParams.set('limit', '5');
            return route.continue({ url: url.href });
        };
        await page.route(inventoryRoute, onePage);
        const installed = '/plugins?view=installed';
        const appRow = (id: string) => page.getByTestId(/^store\.installed\.section\.app\.row\./)
            .filter({ visible: true }).and(page.locator(`[data-testid$=":${id}"]`));
        const firstRead = reads(200, inventoryPath);
        void firstRead.catch(() => {});
        await open(installed);
        const first = await (await firstRead).json();
        assert.equal(first.nextCursor, firstVisitorPage.nextCursor);
        assert.deepEqual(new Set(list(first.items).map(row => row.id)), firstIds);
        const all = visible('store.installed.section.app.all');
        await all.waitFor();
        assert.equal(cursors.length, 0);
        assert.equal(await appRow(own.environmentId).count(), 0);
        await all.click();
        const next = visible('store.installed.section.app.next');
        await next.waitFor();
        const laterRead = reads(200, inventoryPath);
        void laterRead.catch(() => {});
        await next.click();
        const later = await laterRead;
        assert.equal(new URL(later.url()).searchParams.get('cursor'), first.nextCursor);
        assert.deepEqual(list((await later.json()).items).map(row => row.id), [own.environmentId]);
        await appRow(own.environmentId).click();
        await page.waitForURL(url => url.searchParams.get('deploymentEnvironment') === own.environmentId);
        await visible('project-deployments.environment.header').getByRole('heading', { name: own.name, exact: true }).waitFor();
        const exact = DeploymentActionOutputSchemasV1[getEnvironment].parse(
            await visitor.action(getEnvironment, { serverId, environmentId: own.environmentId }));
        assert(exact.ok);
        assert.equal(new URL(page.url()).pathname, `/deployments/${exact.environment.projectSourceId}`);
        assert(exact.environment.owner.kind === 'account' && exact.environment.owner.accountId === visitor.accountId);
        assert.equal(exact.environment.controllerMachineId, visitor.machineId);
        note('agent-selected-environment-reopened', { environmentId: own.environmentId, firstPage: firstIds.size,
            nextPage: 1, sameAccount: true, exactMachine: visitor.machineId });

        phase = 'retire the visitor Environments and prove the same Account is empty';
        await page.unroute(inventoryRoute, onePage);
        for (const environment of visitorRows) await environment.retire();
        const read = async (status: number) => {
            const received = reads(status, inventoryPath);
            void received.catch(() => {});
            await open(installed);
            return received;
        };
        const empty = await (await read(200)).json();
        assert.deepEqual(empty.items, []);
        assert.equal(empty.nextCursor, null);
        assert.notEqual(empty.coverage, 'partial');
        const browse = visible('store.installed.empty').getByText('Browse the Store', { exact: true });
        await browse.or(visible('store.installed.search')).first().waitFor();
        assert.equal(await page.getByTestId(/^store\.installed\.section\.app\.row\./).filter({ visible: true }).count(), 0);

        phase = 'retain incomplete coverage for the same empty, signed inventory';
        const partial = async (route: Route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            const response = await route.fetch();
            if (!response.ok()) return route.fulfill({ response });
            await route.fulfill({ json: { ...await response.json(), coverage: 'partial' }, headers: { 'Access-Control-Allow-Origin': app } });
        };
        await page.route(inventoryRoute, partial);
        const incomplete = await (await read(200)).json();
        assert.deepEqual(incomplete.items, empty.items);
        assert.equal(incomplete.coverage, 'partial');
        await visible('store.installed.coverage.incomplete').getByText(/\bApps\b/i).first().waitFor();
        await page.unroute(inventoryRoute, partial);

        phase = 'distinguish unavailable from empty and retry through the live inventory owner';
        const unavailable = (route: Route) => route.request().method() !== 'GET' ? route.fallback() : route.fulfill({
            status: 503, json: { ok: false, error: 'deployment_unavailable' }, headers: { 'Access-Control-Allow-Origin': app },
        });
        await page.route(inventoryRoute, unavailable);
        await read(503);
        const unavailableApps = visible('store.installed.coverage.unavailable').getByText(/\bApps\b/i).first();
        await unavailableApps.waitFor();
        const retry = visible('store.installed.coverage.unavailable.retry');
        await retry.waitFor();
        await page.unroute(inventoryRoute, unavailable);
        const recoveredRead = reads(200, inventoryPath);
        void recoveredRead.catch(() => {});
        await retry.click();
        const recovered = await (await recoveredRead).json();
        assert.deepEqual(recovered.items, empty.items);
        assert.notEqual(recovered.coverage, 'partial');
        await unavailableApps.waitFor({ state: 'hidden' });
        await browse.or(visible('store.installed.search')).first().waitFor();
        note('same-account-coverage-recovered', { empty: true, incomplete: true, unavailable: true, retry: 200 });
    } catch (error) {
        note('stopped', { phase, errorType: error instanceof Error ? error.name : 'unknown' });
        process.exitCode = 1;
    } finally {
        let failed = false;
        for (const [label, close] of cleanup) {
            try { await close(); note(label); } catch { failed = true; note('cleanup-failed', { label }); }
        }
        if (failed) {
            note('private-cleanup-directory', { directory });
            process.exitCode = 1;
        } else await rm(directory, { recursive: true, force: true });
    }
}

if (!values['check-config']) await replay();
