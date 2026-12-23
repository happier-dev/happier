import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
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
    const directory = await mkdtemp(join(tmpdir(), 'qa-store-agent-filter-'));
    let phase = 'verify shared Home';
    const note = (transition: string, facts: Row = {}) => console.log(JSON.stringify({ transition, appSha, ...facts }));
    try {
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        assert.equal((await features.json()).homeConnectionDescriptor?.homeServerIdentityId, serverId);

        async function account(role: 'visitor') {
            phase = `create ${role} Account and enroll its Machine`;
            const testDir = join(directory, role);
            const cliHomeDir = join(testDir, 'cli');
            const work = join(testDir, 'work');
            await mkdir(work, { recursive: true });
            let auth = await createTestAuth(home);
            const recoveryKey = formatRecoveryKey(auth.accountSigningSeed);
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
                const disposition = record(await result.json());
                const former = await fetch(new URL(profilePath, home), { headers, redirect: 'error' });
                note('account-retirement', { role, status: safeCode(disposition.status), formerCredential: former.status });
                assert.equal(former.status, 401);
                assert.equal(disposition.status, 'deleted');
            }]);
            await writeFile(join(testDir, 'recovery'), recoveryKey, { mode: 0o600 });
            phase = 'recover the visitor as a present user';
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
            phase = 'recover the visitor through signed CLI';
            const login = await cli(['auth', 'login', '--secrets-json-stdin'],
                JSON.stringify({ v: 1, secrets: { recoveryKey } }));
            assert(login.ok);
            phase = 'wait for enrolled daemon Machine control';
            const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env });
            cleanup.unshift([`${role} daemon stopped`, () => daemon.stop()]);
            phase = 'read the enrolled visitor Machine from Home';
            const machines = await fetchMachineIdentities({ baseUrl: home, token: auth.token });
            assert.equal(machines.length, 1);
            assert(machines[0].active);
            const machineId = machines[0].id;
            async function action(id: string, input: Row, secret?: { name: string; stdin: string }, approve = true): Promise<Row> {
                const requestId = randomUUID();
                const envelope = await cli(['actions', 'invoke', id, '--machine-id', machineId, '--request-id', requestId, '--yes',
                    ...(secret ? ['--name', secret.name, '--kind', 'apiKey'] : ['--input-json', JSON.stringify(input)])], secret?.stdin);
                const out = record(envelope.data);
                const result = record(record(record(envelope).execution).result ?? record(out.execution).result ?? out.result ?? envelope.data);
                note('signed-action', { role, action: id, requestId, ok: envelope.ok && result.ok !== false, code: safeCode(record(envelope.error).code ?? result.error) });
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

        const visitor = await account('visitor');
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
            '--path', visitor.work, '--title', 'Store scoped filter QA', '--model', modelId,
            '--provider-connection', connectionId, '--reasoning-effort', 'low']);
        const sessionId = record(launched.data).sessionId ?? record(record(launched.data).session).id;
        note('agent-launch', { ok: launched.ok, code: safeCode(record(launched.error).code),
            phase: safeCode(record(record(launched.error).details).phase),
            reason: safeCode(record(record(launched.error).details).nativeErrorReason) });
        assert(launched.ok && typeof sessionId === 'string');
        cleanup.unshift(['visitor Agent Session stopped', async () => {
            assert((await visitor.cli(['session', 'stop', sessionId])).ok);
        }]);

        phase = 'recover that same visitor Account in the shared App';
        const browser = await chromium.launch();
        cleanup.unshift(['visitor Browser closed', () => browser.close()]);
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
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

        phase = 'mount the Store search owner in the recovered App';
        await open('/plugins?view=search');
        const searchId = 'store.search.field';
        const field = page.locator(`input[data-testid="${searchId}"], [data-testid="${searchId}"] input`)
            .filter({ visible: true }).first();
        await field.waitFor();
        const builtIn = (name: string) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
        phase = 'establish the two known searchable App rows';
        const newQuery = 'dozzle';
        await field.fill(newQuery);
        await builtIn('Dozzle').waitFor();
        await field.fill('uptime');
        await builtIn('Uptime Kuma').waitFor();

        const get = 'settings.column.filter.get';
        const set = 'settings.column.filter.set';
        const scope = { column: 'store', serverId, accountId: visitor.accountId };
        const call = (actionId: string, input: unknown) => `${actionId} with ${JSON.stringify(input)}`;
        const invoke = async (prompt: string) => {
            const sent = await visitor.cli(['session', 'send', sessionId, '--message',
                'This is an isolated Store UI test. Use only the Happier tool ending in action_execute. Do not use any other tool or run commands. ' + prompt, '--wait']);
            assert(sent.ok);
            const history = await visitor.cli(['session', 'history', sessionId, '--tail', '48', '--format', 'raw', '--include-meta', '--include-structured-payload']);
            assert(history.ok);
            const messages = list(record(history.data).messages).filter(row => row.role !== 'user');
            const rows = messages.flatMap(nestedRows);
            note('agent-history-shape', {
                roles: [...new Set(messages.map(row => safeCode(row.role)).filter(Boolean))],
                types: [...new Set(rows.map(row => safeCode(row.type)).filter(Boolean))],
                toolCalls: rows.filter(row => row.type === 'tool-call').map(row => ({
                    name: safeCode(row.name ?? row.toolName ?? row.tool),
                    actions: [...new Set(nestedRows(row.input).map(input => safeCode(input.actionId)).filter(Boolean))],
                })),
                latestTurnStatus: safeCode(record(sent.data).latestTurnStatus),
            });
            return rows;
        };
        const resultFor = (rows: Row[], actionId: string, inputPredicate: (input: Row) => boolean) => {
            const matches = rows.filter(row => row.type === 'tool-call' && nestedRows(row.input).some(item =>
                item.actionId === actionId && inputPredicate(record(item.input))));
            if (!matches.length) return undefined;
            const selected = matches.at(-1);
            return rows.find(row => row.type === 'tool-result' && row.callId === selected?.callId);
        };

        phase = 'match the human query to the signed Get';
        const rows = await invoke(`Call ${call(get, scope)} once. Report the result.`);
        const result = resultFor(rows, get, input => input.accountId === visitor.accountId);
        const codes = (value: unknown) => nestedRows(value).flatMap(row => [safeCode(row.errorCode), safeCode(record(row.error).code), safeCode(row.error)]).filter(Boolean);
        const humanQuery = result?.isError !== true && nestedRows(result).some(row => row.searchQuery === 'uptime');
        note('agent-store-query-get', { sessionId, humanQuery, readCodes: codes(result) });
        assert(humanQuery);
        const kind = { include: ['app'], exclude: [] };
        const source = { include: ['builtin:compose-catalog'], exclude: [] };
        const routeFilters = (url: URL) => record(JSON.parse(url.searchParams.get('filters') ?? '{}'));
        const signedSet = async (filters: Row, searchQuery: string) => {
            const changed = await invoke(`Call ${call(set, { ...scope, filters, searchQuery })} once. Report the result.`);
            const result = resultFor(changed, set, input => input.accountId === visitor.accountId && input.searchQuery === searchQuery);
            const signedWrite = result?.isError !== true && nestedRows(result).some(row => row.ok === true);
            note('agent-store-query-set', { sessionId, signedWrite, writeCodes: codes(result) });
            assert(signedWrite);
            await page.waitForURL(url => url.searchParams.get('q') === searchQuery && ['kind', 'source'].every(key => {
                const actual = routeFilters(url)[key];
                return (actual === undefined) === (filters[key] === undefined);
            }));
            assert.deepEqual(routeFilters(new URL(page.url())), filters);
        };
        phase = 'narrow to Apps before the signed source condition';
        await signedSet({ kind }, 'uptime');
        assert.equal(await field.inputValue(), 'uptime');
        phase = 'submit the signed source condition and query for the other known App';
        await signedSet({ kind, source }, newQuery);
        phase = 'match the signed Set to the mounted field and route';
        await field.waitFor();
        assert.equal(await field.inputValue(), newQuery);
        await page.waitForURL(url => url.searchParams.get('q') === newQuery && !!routeFilters(url).source);
        const narrowed = routeFilters(new URL(page.url()));
        assert.deepEqual(narrowed.kind, kind);
        assert.deepEqual(narrowed.source, source);
        note('mounted-agent-query', { sessionId, matched: true, source: source.include[0] });
        phase = 'match the signed Set to the rendered exact row';
        const dozzle = builtIn('Dozzle');
        await dozzle.or(visible('store.kind.search.empty')).or(visible('store.kind.search.failure')).first().waitFor();
        note('agent-store-query-results', { sessionId, dozzle: await dozzle.isVisible(),
            empty: await visible('store.kind.search.empty').isVisible(), failure: await visible('store.kind.search.failure').isVisible() });
        assert(await dozzle.isVisible());
        assert.equal(await builtIn('Uptime Kuma').count(), 0);
        assert(await field.isEnabled(), 'The user must be able to revise the active query');
        phase = 'clear only the kind, then add it after the signed source restriction';
        await signedSet({ source }, newQuery);
        assert.equal(await field.inputValue(), newQuery);
        await dozzle.waitFor();
        await signedSet({ source, kind }, newQuery);
        assert.deepEqual(routeFilters(new URL(page.url())), narrowed);
        await dozzle.waitFor();
        await visible('store.filter-filter-token:source:remove').waitFor();
        note('agent-store-condition-order', { sessionId, dozzle: true, clearKindRetainedSource: true });

        phase = 'clear only the source and query while retaining the kind';
        await visible('store.filter-filter-token:source:remove').click();
        await page.waitForURL(url => !routeFilters(url).source);
        assert.deepEqual(routeFilters(new URL(page.url())).kind, kind);
        assert.equal(await field.inputValue(), newQuery);
        await dozzle.waitFor();
        await field.press('Escape');
        assert.equal(await field.inputValue(), '');
        assert.deepEqual(routeFilters(new URL(page.url())).kind, kind);
        note('agent-store-query-cleared', { sessionId, retainedKind: 'app' });

        phase = 'refuse an Agent change when the Store owner is no longer presented';
        await open('/settings/account');
        await visible('settings-account-id').getByText(visitor.accountId, { exact: true }).waitFor();
        const hiddenQuery = 'adminer';
        const hidden = await invoke(`Call ${call(set, { ...scope, filters: {}, searchQuery: hiddenQuery })} once. Report any refusal.`);
        const refusal = resultFor(hidden, set, input => input.accountId === visitor.accountId && input.searchQuery === hiddenQuery);
        assert(refusal?.isError === true && codes(refusal).includes('client_surface_unavailable'));
        await open('/plugins?view=search');
        await field.waitFor();
        assert.notEqual(await field.inputValue(), hiddenQuery);
        note('agent-store-scope-verified', { sessionId, hiddenRefusal: 'client_surface_unavailable' });
    } catch (error) {
        const authStatus = error instanceof Error ? /^(?:Account (?:challenge|login) failed \((\d{3})\)|Failed to create test auth token \(status=(\d{3})\))$/.exec(error.message) : null;
        note('stopped', { phase, errorType: error instanceof Error ? error.name : 'unknown',
            ...(authStatus && { authStatus: Number(authStatus[1] ?? authStatus[2]) }) });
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
