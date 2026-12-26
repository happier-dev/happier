/**
 * Replay R20 on an observed App bundle and Home with an origin-backed daemon.
 * Run from the repository root as one hstack-exec job on the approved QA host:
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/sessionFolders.browserCli.ts \
 *   --bed-url=APP --home-url=HOME --bundle-url=APP_BUNDLE --loaded-sha=APP_SHA \
 *   --daemon-entry=DAEMON_ENTRYPOINT --daemon-sha=DAEMON_SHA --opencode=OPENCODE_PATH \
 *   --deepseek-key-file=QA_KEY_PATH
 * Add --check-config to validate the input without contacting the bed.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import { z } from 'zod';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { isSessionStopConfirmed, SessionStopResultSchema } from '@happier-dev/protocol/sessions/control/contract';

import { applyCliRuntimeLaunchProvenanceEnv, resolveCliRuntimeLaunchSpec } from '../../../../../apps/stack/scripts/runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { sourceDaemonCommandEnv } from '../../../../../apps/stack/scripts/runtime/launch/sourceDaemonCommandEnv.mjs';
import { readSourceRuntimeBundleRecord } from '../../../../../apps/stack/scripts/runtime/shared/source_bundle_record.mjs';
import { createTestAccountRecoveryAuth, createTestAuth, type TestAuth } from '../auth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { fetchMachineIdentities } from '../machineIdentity.ts';
import { runCliJson, type JsonEnvelope } from '../uiE2e/cliJson.ts';
import { runSessionFoldersShipJourney, seedSessionFoldersShipJourney } from './sessionFoldersShipJourney.ts';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' },
        'bundle-url': { type: 'string' }, 'loaded-sha': { type: 'string' },
        'daemon-entry': { type: 'string' }, 'daemon-sha': { type: 'string' },
        opencode: { type: 'string' }, 'deepseek-key-file': { type: 'string' },
        'check-config': { type: 'boolean' },
    } });
    const origin = (key: 'bed-url' | 'home-url') => {
        const url = new URL(values[key] ?? '');
        const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
        assert.ok(url.protocol === 'https:' || (loopback && url.protocol === 'http:'));
        assert.equal(url.href, url.origin + '/');
        return url;
    };
    const path = (key: 'daemon-entry' | 'opencode' | 'deepseek-key-file') => {
        const value = values[key] ?? '';
        assert.ok(isAbsolute(value), `Expected an absolute path for --${key}`);
        return value;
    };
    const app = origin('bed-url');
    const home = origin('home-url').origin;
    const bundle = new URL(values['bundle-url'] ?? '');
    assert.equal(bundle.origin, app.origin);
    assert.ok(!bundle.username && !bundle.password && bundle.pathname !== '/');
    const appRevision = values['loaded-sha'] ?? '';
    const daemonRevision = values['daemon-sha'] ?? '';
    assert.match(appRevision, /^[a-f0-9]{40}$/u);
    assert.match(daemonRevision, /^[a-f0-9]{40}$/u);
    app.searchParams.set('server', home);
    return {
        app, home, bundle, appRevision, daemonRevision,
        daemonEntry: path('daemon-entry'), opencode: path('opencode'),
        keyPath: path('deepseek-key-file'), checkOnly: values['check-config'] === true,
    };
}

type Cli = (label: string, args: string[], stdin?: string) => Promise<JsonEnvelope>;

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : {};
}

function rows(value: unknown): Record<string, unknown>[] {
    assert.ok(Array.isArray(value), 'Expected a typed Action list result');
    return value.map(record);
}

function providerFixture(cli: Cli, machineId: string) {
    const connectionId = randomUUID();
    const name = `Folders R20 ${connectionId}`;
    const contributionKey = 'happier.provider.deepseek/deepseek';
    const target = { connectionId, machineId };
    async function action(
        id: string, input: Readonly<Record<string, unknown>>, stdin?: string, approve = true,
    ): Promise<Record<string, unknown>> {
        const reply = await cli(id, ['actions', 'invoke', id, '--machine-id', machineId,
            '--request-id', randomUUID(), '--yes', '--json', ...(stdin === undefined
                ? ['--input-json', JSON.stringify(input)]
                : ['--name', name, '--kind', 'apiKey'])], stdin);
        const wire = record(reply);
        const data = record(reply.data);
        const result = record(record(wire.execution).result ?? record(data.execution).result
            ?? data.result ?? wire.result ?? reply.data);
        assert.ok(reply.ok && result.ok !== false && result.status !== 'error', `${id} did not settle`);
        if (!approve || result.kind !== 'approval_request_created') return result;
        const { artifactId } = result;
        assert.equal(typeof artifactId, 'string');
        const request = await action('approval.request.get', { artifactId }, undefined, false);
        assert.equal(record(request.request).actionId, id);
        const decision = await action('approval.request.decide', { artifactId, decision: 'approve' }, undefined, false);
        const settled = await action('approval.request.get', { artifactId }, undefined, false);
        const execution = record(record(settled.request).execution ?? settled.execution
            ?? record(decision.liveExecution).execution);
        assert.equal(execution.ok, true);
        return record(execution.result);
    }
    return {
        connectionId,
        async open(keyPath: string) {
            const preview = record((await action('providers.connections.describe', { machineId,
                authoringPreview: { connectionId, contributionKey, displayName: name, selectedCandidateId: null },
            })).authoringPreview);
            assert.equal(preview.status, 'resolved');
            assert.equal(preview.contributionKey, contributionKey);
            const { secretId } = await action('secrets.create', {}, await readFile(keyPath, 'utf8'));
            assert.equal(typeof secretId, 'string');
            const created = await action('providers.connections.create_contribution', { ...target,
                action: 'createContribution', displayName: name, contributionKey, savedSecretId: secretId, enable: true,
                authoringReview: { candidateId: preview.candidateId, fingerprint: preview.fingerprint, revision: preview.revision },
            });
            assert.equal(created.status, 'success');
            const projection = await action('providers.models.projection', { machineId,
                agentTargetKey: 'agent:happier.agent.opencode/opencode', sourceConnectionId: connectionId, mode: 'picker',
            });
            if (!rows(projection.groups).some(group => group.connectionId === connectionId
                && rows(group.rows).some(row => record(row.ref).modelId === 'deepseek-flash'))) {
                await action('providers.models.refresh', { ...target, forceRefresh: true });
            }
        },
        async close() {
            const connected = async () => rows((await action('providers.connections.describe', { machineId })).connections)
                .some(row => row.connectionId === connectionId);
            if (await connected()) await action('providers.connections.delete', { ...target, action: 'delete' });
            assert.equal(await connected(), false);
            const namedSecrets = async () => rows((await action('secrets.list', {})).secrets).filter(row => row.name === name);
            for (const { secretId, updatedAt } of await namedSecrets()) {
                await action('secrets.delete', { secretId, expectedUpdatedAt: updatedAt });
            }
            assert.equal((await namedSecrets()).length, 0);
        },
    };
}

async function eraseAccount(home: string, auth: TestAuth) {
    const headers = { Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' };
    const response = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), {
        method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
    });
    const result = AccountErasureResponseV1Schema.safeParse(await response.json().catch(() => undefined));
    const profile = await fetch(new URL('/v1/account/profile', home), { headers });
    assert.ok(result.success && result.data.status === 'deleted' && profile.status === 401, 'Verify Account erasure and prior credential refusal');
}

async function replay(config: ReturnType<typeof configuration>) {
    const { app, home, bundle } = config;
    const capture = z.object({
        identity: z.string().min(1),
        entrypoint: z.string(),
        cliDir: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        sourceCapture: z.object({ revision: z.string(), overlayDigest: z.string().nullish() }),
    }).parse(await readSourceRuntimeBundleRecord(config.daemonEntry));
    assert.equal(capture.entrypoint, config.daemonEntry, 'Use the captured daemon entrypoint');
    assert.equal(capture.sourceCapture.revision, config.daemonRevision);
    assert.ok(!capture.sourceCapture.overlayDigest, 'Use an origin-backed daemon capture');
    const cliLaunchSpec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: {
        entrypoint: capture.entrypoint, cliDir: capture.cliDir, env: capture.env ?? {},
    } });
    const features = await fetch(new URL('/v1/features', home));
    assert.equal(features.status, 200);
    const parsedFeatures = FeaturesResponseSchema.parse(await features.json());
    const serverId = record(record(parsedFeatures.capabilities).serverIdentity).serverIdentityId;
    assert.ok(typeof serverId === 'string' && serverId);
    console.log(`R20 App ${config.appRevision}, Home ${serverId}, daemon ${config.daemonRevision}`);

    process.umask(0o077);
    const testDir = await mkdtemp(join(tmpdir(), 'session-folders-live-'));
    const evidence = await mkdtemp(join(tmpdir(), 'session-folders-evidence-'));
    const cliHomeDir = join(testDir, 'cli');
    const workspace = join(testDir, 'work');
    await Promise.all([mkdir(workspace), mkdir(cliHomeDir)]);
    const cleanup: { label: string; done: () => Promise<unknown> }[] = [];
    let replayFailed = false;
    let phase = 'Account';
    try {
        const account = await createTestAuth(home);
        let auth: TestAuth = account;
        cleanup.unshift({ label: 'Account erasure', done: () => eraseAccount(home, auth) });
        auth = await createTestAccountRecoveryAuth(home, account);

        phase = 'older Sessions and folders';
        const fixture = await seedSessionFoldersShipJourney({ homeUrl: home, serverId, recovery: auth });

        phase = 'signed CLI login';
        const agentEnv = { ...process.env };
        delete agentEnv.HAPPIER_OPENCODE_SERVER_URL;
        const env = await sourceDaemonCommandEnv({ cliHomeDir, cliLaunchSpec,
            env: applyCliRuntimeLaunchProvenanceEnv({ cliLaunchSpec, env: { ...agentEnv,
                HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home, HAPPIER_PUBLIC_SERVER_URL: home,
                HAPPIER_LOCAL_SERVER_URL: home, HAPPIER_WEBAPP_URL: app.origin, HAPPIER_NO_BROWSER_OPEN: '1',
                HAPPIER_OPENCODE_PATH: config.opencode, HAPPIER_MANAGED_TOOLS_ROOT: join(testDir, 'tools'),
                XDG_CONFIG_HOME: join(testDir, 'config'), XDG_DATA_HOME: join(testDir, 'data'),
                XDG_CACHE_HOME: join(testDir, 'cache'), XDG_STATE_HOME: join(testDir, 'state'),
            } }),
        });
        const cli: Cli = (label, args, stdin) => runCliJson({
            testDir, cliHomeDir, serverUrl: home, webappUrl: app.origin, label: label + '-' + randomUUID(),
            args, cliLaunchSpec, env, ...(stdin === undefined ? {} : { stdin }), acceptedExitCodes: [1],
        });
        const login = await cli('login', ['auth', 'login', '--json', '--secrets-json-stdin'],
            JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(account.accountSigningSeed) } }));
        assert.equal(login.ok, true);
        phase = 'owned daemon';
        const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env, cliLaunchSpec });
        cleanup.unshift({ label: 'daemon stop', done: () => daemon.stop() });
        const machines = await fetchMachineIdentities({ baseUrl: home, token: auth.token });
        assert.equal(machines.length, 1);
        assert.equal(machines[0].active, true);

        phase = 'provider setup';
        const machineId = machines[0].id;
        const provider = providerFixture(cli, machineId);
        cleanup.unshift({ label: 'Provider and Saved Secret cleanup', done: provider.close });
        await provider.open(config.keyPath);

        phase = 'browser and signed CLI checkpoints';
        const browser = await chromium.launch();
        cleanup.unshift({ label: 'browser close', done: () => browser.close() });
        const page = await browser.newPage({ locale: 'en-US' });
        await runSessionFoldersShipJourney({
            fixture, page, appUrl: app, homeUrl: home, bundleUrl: bundle, serverId, recovery: auth,
            machineLabel: hostname(), workspace, connectionId: provider.connectionId, screenshotDirectory: evidence,
            invokeCli: args => cli('session', args),
            registerStartedSession: sessionId => cleanup.unshift({
                label: 'authored Session stop',
                done: async () => {
                    const reply = await cli('stop-session', ['session', 'stop', sessionId, '--json']);
                    const result = SessionStopResultSchema.safeParse(reply.data);
                    assert.ok(reply.ok && result.success && result.data.sessionId === sessionId && isSessionStopConfirmed(result.data),
                        'Verify the authored Session stopped before removing its Provider');
                },
            }),
        });
    } catch (error) {
        replayFailed = true;
        const location = error instanceof Error ? /sessionFolders(?:ShipJourney|\.browserCli)\.ts:(\d+):\d+/u.exec(error.stack ?? '')?.[0] : undefined;
        console.error(`FAIL ${phase}${location ? ` (${location})` : ''}`);
    } finally {
        let cleanupFailed = false;
        for (const { label, done } of cleanup) {
            try {
                await done();
                console.log(`PASS ${label}`);
            } catch {
                cleanupFailed = true;
                console.error(`FAIL ${label}`);
            }
        }
        if (!cleanupFailed) {
            try {
                await rm(testDir, { recursive: true, force: true });
            } catch {
                cleanupFailed = true;
                console.error('FAIL local fixture removal');
            }
        }
        if (cleanupFailed) console.error(`Private fixture needs cleanup in ${testDir}`);
        console.log(`Private browser evidence ${evidence}`);
        console.log(`Replay exit ${Number(replayFailed)}. Cleanup exit ${Number(cleanupFailed)}.`);
        if (replayFailed || cleanupFailed) process.exitCode = 1;
    }
}

const config = configuration();
if (config.checkOnly) console.log('R20 configuration accepted');
else await replay(config);
