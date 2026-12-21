import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatRecoveryKey } from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../auth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { repoRootDir } from '../paths.ts';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { removeRetiredReviewFixture } from '../uiE2e/retainedReviewBed.mjs';

/** Enroll a disposable Account and own its signed CLI, daemon and Sessions. */
export async function withLiveUsageAccount({ app, home, label, emit, prepareDaemon }, run) {
    const repo = repoRootDir();
    const scratch = await mkdtemp(join(tmpdir(), `${label}-`));
    const cliHomeDir = join(scratch, 'cli');
    const cliEntry = join(repo, 'apps/cli/src/index.ts');
    const sourceLoader = pathToFileURL(join(repo, 'packages/cli-common/registerSourceRuntime.mjs')).href;
    const ownedSessions = new Set();
    let auth;
    let accountId;
    let daemon;
    let invoke;
    let failure;
    const request = (path, method = 'GET', body) => fetch(new URL(path, home), { method, redirect: 'error', headers: {
        ...(auth ? { authorization: `Bearer ${auth.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
        const features = await request('/v1/features');
        assert.equal(features.status, 200);
        const serverId = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
        assert(serverId, 'A qualified QA Home must report an identity');
        auth = await createTestAuth(home.origin);
        const initial = await request('/v1/account/profile');
        assert.equal(initial.status, 200);
        accountId = (await initial.json()).id;
        assert(accountId, 'Disposable Account identity is required for erasure');
        const recoveryKey = formatRecoveryKey(auth.accountSigningSeed);
        auth = (await createPqEnrolledTestAccount(home.origin, serverId, auth)).auth;
        auth = await createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65');
        assert.equal((await (await request('/v1/account/encryption')).json()).mode, 'e2ee');
        const env = { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
            HOME: scratch, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_NO_BROWSER_OPEN: '1',
            CLAUDE_CONFIG_DIR: join(scratch, 'claude-home'), CODEX_HOME: join(scratch, 'codex-home'),
            HAPPIER_SERVER_URL: home.origin, HAPPIER_PUBLIC_SERVER_URL: home.origin, HAPPIER_ACTIVE_SERVER_ID: serverId,
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: label,
            HAPPIER_STACK_CLI_ROOT_DIR: join(repo, 'apps/cli'),
            HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: cliEntry, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
            HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '0', TSX_TSCONFIG_PATH: join(repo, 'apps/cli/tsconfig.runtime.json'),
            NODE_OPTIONS: `--conditions=happier-source --import=${sourceLoader}` };
        const prepared = await prepareDaemon({ scratch, env });
        const cliLaunchSpec = { command: process.execPath, cwd: scratch, args: ['--conditions=happier-source', cliEntry] };
        const launch = (args, stdin) => runCliJson({ testDir: scratch, cliHomeDir, serverUrl: home.origin,
            webappUrl: app.origin, env, cliLaunchSpec, label: randomUUID(), args: [...args, '--json'], stdin,
            timeoutMs: null, acceptedExitCodes: [1] });
        const cli = (...args) => launch(args);
        const login = await launch(['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
            JSON.stringify({ v: 1, secrets: { recoveryKey } }) + '\n');
        assert(login.ok && login.data?.accountId === accountId, 'Signed CLI must enroll the disposable Account');
        emit('disposable_account_enrolled');
        try {
            daemon = await startTestDaemon({ testDir: scratch, happyHomeDir: cliHomeDir, env, cliLaunchSpec, requireMachineControlReady: true });
        } catch (error) {
            const message = error instanceof Error ? error.message : '';
            const field = (name, pattern) => new RegExp(`(?:^| )${name}=(${pattern})(?: |$)`, 'u').exec(message)?.[1];
            emit('disposable_machine_start_failed', {
                phase: field('phase', '[a-zA-Z]+'),
                state: field('daemonStateExists', 'yes|no'),
                processStatus: field('processStatus', 'alive|not-alive|not-spawned'),
                failureCodes: [...new Set(message.match(/\b(?:ERR_[A-Z_]{3,}|MODULE_NOT_FOUND|EADDRINUSE|ECONNREFUSED|agent_isolation_unavailable|metadata_unavailable)\b/gu) ?? [])],
            });
            throw error;
        }
        const status = await cli('auth', 'status');
        const machineId = status.data?.machineId;
        assert(status.ok && status.data.accountId === accountId && machineId, 'Use the enrolled disposable Machine');
        emit('disposable_machine_ready');
        invoke = async (id, fields, approved = false) => {
            let result;
            try {
                result = await cli('actions', 'invoke', id, '--server-id', serverId, '--machine-id', machineId,
                    '--input-json', JSON.stringify(fields), ...(approved ? ['--yes'] : []));
            } catch (error) {
                const outcome = readLoggedCommandProcessOutcome(error);
                if (outcome) emit('signed_cli_process_failed', { id, ...outcome });
                throw error;
            }
            const payload = result.data?.result ?? result.data;
            if (!result.ok || payload?.ok === false) {
                const code = result.error?.code ?? payload?.errorCode;
                if (typeof code === 'string' && /^[a-zA-Z0-9_.-]{1,65}$/u.test(code)) emit('signed_action_refused', { id, code });
                throw new Error('signed_action_refused');
            }
            return payload?.data ?? payload;
        };
        await run({ auth, accountId, serverId, machineId, scratch, prepared, cli, act: invoke, ownedSessions, request });
    } catch (error) {
        failure = error;
    } finally {
        let retirementFailed = false;
        for (const [owner, retire] of [
            ['sessions', async () => {
                const outcomes = await Promise.allSettled([...ownedSessions].map(sessionId => invoke('session.stop', { sessionId }, true)));
                assert(outcomes.every(result => result.status === 'fulfilled'), 'Retire fixture Sessions before stopping the daemon');
            }], ['daemon', () => daemon?.stop()], ['account', async () => {
                if (!auth || !accountId) return;
                const profile = await request('/v1/account/profile');
                assert(profile.ok && (await profile.json()).id === accountId, 'Account erasure requires the disposable Account');
                const deletion = await request(ACCOUNT_ERASURE_HTTP_PATH_V1, 'POST', { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 });
                assert.equal(deletion.status, 200);
                assert.equal((await request('/v1/account/profile')).status, 401);
            }],
        ]) {
            try { await retire(); }
            catch { emit('fixture_retirement_failed', { owner }); retirementFailed = true; }
        }
        if (!retirementFailed) {
            try {
                await removeRetiredReviewFixture(scratch);
                emit('fixture_retired');
            }
            catch { emit('fixture_retirement_failed', { owner: 'scratch' }); retirementFailed = true; }
        }
        if (!failure && retirementFailed) failure = new Error('fixture_retirement_failed');
    }
    if (failure) throw failure;
}
