import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { readActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureErrorV1Schema, AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload.ts';
import { getHappyStacksHomeDir } from '../../../../../apps/stack/scripts/utils/paths/paths.mjs';
import * as testAuth from '../auth.ts';
import { seedCliAuthForTestAccount } from '../cliAuth.ts';
import { startTestDaemon } from '../daemon/daemon.ts';
import { waitForOkHealth } from '../http.ts';
import { repoRootDir } from '../paths.ts';
import { readLoggedCommandProcessOutcome } from '../process/spawnProcess.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import { removeRetiredReviewFixture } from '../uiE2e/retainedReviewBed.mjs';

class AccountRetirementError extends Error {
    constructor(details) {
        super('fixture_account_retirement_failed');
        this.details = details;
    }
}

async function checkAccountRetirement(stage, request, isComplete, erasureStatus) {
    let response;
    try { response = await request(); }
    catch (error) {
        const { errorCode } = readUnexpectedActionErrorDiagnosticV1(error?.cause ?? error);
        throw new AccountRetirementError({ stage, status: erasureStatus, ...(errorCode ? { code: errorCode } : {}) });
    }
    const body = await response.json().catch(() => undefined);
    const outcome = stage === 'erasure' ? AccountErasureResponseV1Schema.safeParse(body) : undefined;
    const status = outcome?.success ? outcome.data.status : erasureStatus;
    if (isComplete(response, body, status)) return { status, httpStatus: response.status };

    const refusal = AccountErasureErrorV1Schema.safeParse(body);
    const code = refusal.success ? refusal.data.error
        : readUnexpectedActionErrorDiagnosticV1({ response: { status: response.status, data: body } }).errorCode;
    throw new AccountRetirementError({ stage, httpStatus: response.status,
        ...(status ? { status } : {}), ...(code ? { code } : {}) });
}

function verifyRetirementAccount(accountId, request) {
    return checkAccountRetirement('profile', () => request('/v1/account/profile'),
        (response, body) => response.ok && body?.id === accountId);
}

async function eraseVerifiedAccount(request) {
    const erasure = await checkAccountRetirement('erasure',
        () => request(ACCOUNT_ERASURE_HTTP_PATH_V1, 'POST', { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
        (response, _body, status) => response.status === 200 && Boolean(status));
    if (erasure.status === 'deleted') {
        await checkAccountRetirement('verification', () => request('/v1/account/profile'),
            response => response.status === 401, erasure.status);
    }
    return erasure;
}

export function requestToFixtureHome(home, token, path, method = 'GET', body) {
    return fetch(new URL(path, home), { method, redirect: 'error', headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

/** Hold the recovery proof before provisioning, then bind it to the returned Account. */
export async function writeLiveAccountRecoveryCustody({ home, serverId, directory, seed }) {
    const locator = join(directory, 'recovery.json');
    const recoveryKey = formatRecoveryKey(seed);
    await writeFile(locator, JSON.stringify({ home: home.origin, serverId, recoveryKey }), { flag: 'wx', mode: 0o600 });
    return {
        locator,
        async bindAccount(accountId) {
            assert(accountId, 'Disposable Account identity is required for erasure');
            const created = join(directory, 'created.json');
            await writeFile(created, JSON.stringify({ home: home.origin, serverId, accountId, recoveryKey }), { flag: 'wx', mode: 0o600 });
            await rename(created, locator);
        },
    };
}

async function openRetirementProof(home, accountId, locator, enter) {
    enter('record');
    const file = await open(locator, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let record;
    try {
        const info = await file.stat();
        assert(info.isFile() && (!process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0)));
        record = JSON.parse(await file.readFile('utf8'));
    } finally { await file.close(); }
    assert(record.home === home.origin && record.accountId === accountId);
    const recovery = parseRecoveryKey(record.recoveryKey);
    assert(recovery.ok);
    try {
        const signing = tweetnacl.sign.keyPair.fromSeed(recovery.bytes);
        signing.secretKey.fill(0);
        enter('sign_in');
        const auth = await testAuth.createTestAccountRecoveryAuth(home.origin, {
            token: '', publicKeyBase64: Buffer.from(signing.publicKey).toString('base64'), accountSigningSeed: recovery.bytes,
        }, 'ml-dsa-65', undefined, { requireExistingAccount: true, expectedServerId: record.serverId });
        const request = (...args) => requestToFixtureHome(home, auth.token, ...args);
        enter('profile');
        await verifyRetirementAccount(accountId, request);
        return request;
    } finally { recovery.bytes.fill(0); }
}

function isPresentUserRefusal(error) {
    return error instanceof AccountRetirementError && error.details.stage === 'erasure'
        && error.details.httpStatus === 403 && error.details.code === 'present_user_required';
}

/** Retire a disposable Account. With only a locator, reopen the same retained Account. */
export async function retireLiveUsageAccount({ home, accountId, locator, request }) {
    assert(accountId, 'Account erasure requires the disposable Account identity');
    const pending = { status: 'pending', code: 'present_user_required', locator };
    if (request) {
        await verifyRetirementAccount(accountId, request);
        try { return await eraseVerifiedAccount(request); }
        catch (error) {
            if (!isPresentUserRefusal(error)) throw error;
            pending.httpStatus = 403;
        }
    }
    if (!home || !locator) return pending;
    let presentUser;
    let failedStep;
    try { presentUser = await openRetirementProof(home, accountId, locator, step => { failedStep = step; }); }
    // Name the step only: an error's text may quote the record, which holds the key.
    catch { return { ...pending, failedStep }; }
    try { return await eraseVerifiedAccount(presentUser); }
    catch (error) {
        if (!isPresentUserRefusal(error)) throw error;
        return { ...pending, httpStatus: 403 };
    }
}

/** Own a disposable signed Account from recovery custody through verified retirement. */
export async function withLiveUsageAccountLifetime({ home, label, emit }, run) {
    // Older workers silently ignore an extra provisioning option. Require the entry point
    // whose contract is to await recovery custody before sending Account creation.
    const provision = testAuth.createTestAuthWithRecoveryCustody;
    if (typeof provision !== 'function') {
        throw Object.assign(new Error('The worker testkit does not support fixture recovery custody'), {
            code: 'fixture_provisioning_unsupported',
        });
    }
    const scratch = await mkdtemp(join(tmpdir(), `${label}-`));
    let auth;
    let accountId;
    let recoveryDirectory;
    let recovery;
    let retirementFailed = false;
    let accountErased = false;
    const retire = async (owner, effect) => {
        try { await effect(); }
        catch (error) {
            const accountFailure = error instanceof AccountRetirementError ? error : undefined;
            emit('fixture_retirement_failed', { owner, ...accountFailure?.details,
                ...(owner === 'account' ? { locator: recovery?.locator } : {}) });
            // Named here as well, because a caller may print an event without its details. No Account ID, no key.
            if (owner === 'account' && recovery) {
                console.error(`Leftover test Account: usage-qa-recovery/${basename(recoveryDirectory)} on ${hostname()}`);
            }
            retirementFailed = true;
        }
    };
    const request = (...args) => requestToFixtureHome(home, auth?.token, ...args);
    try {
        const features = await request('/v1/features');
        assert.equal(features.status, 200);
        const { capabilities } = FeaturesResponseSchema.parse(await features.json());
        const serverId = capabilities.serverIdentity.serverIdentityId;
        assert(serverId, 'A qualified QA Home must report an identity');
        // A plaintext-only Home creates its Accounts Plain and admits no key enrollment.
        const bornPlain = capabilities.encryption.storagePolicy === 'plaintext_only';
        const recoveryRoot = join(getHappyStacksHomeDir(), 'usage-qa-recovery');
        const keepRecovery = async seed => {
            // Keep the key outside the worker's reclaimed scratch and source replica,
            // as well as outside the logs collected for QA.
            await mkdir(recoveryRoot, { recursive: true, mode: 0o700 });
            recoveryDirectory = await mkdtemp(join(recoveryRoot, 'account-'));
            recovery = await writeLiveAccountRecoveryCustody({ home, serverId, directory: recoveryDirectory, seed });
            emit('fixture_recovery_locator', { path: recovery.locator });
        };
        auth = bornPlain ? await testAuth.createTestAuth(home.origin, { allowPlain: true, beforeProvision: keepRecovery })
            : await provision(home.origin, keepRecovery);
        accountId = readAccountIdFromToken(auth.token);
        await recovery.bindAccount(accountId);
        let terminal;
        if (bornPlain) {
            auth = await testAuth.createTestAccountRecoveryAuth(home.origin, auth);
            terminal = await testAuth.createTestTerminalAuth(home.origin, auth);
        } else {
            ({ auth, terminal } = await testAuth.createPqEnrolledTestAccount(home.origin, serverId, auth));
            auth = await testAuth.createTestAccountRecoveryAuth(home.origin, auth, 'ml-dsa-65');
        }
        assert.equal((await (await request('/v1/account/encryption')).json()).mode, bornPlain ? 'plain' : 'e2ee');
        return await run({ auth, terminal, accountId, serverId, scratch, request }, retire);
    } finally {
        // A dropped provisioning reply may still have created the Account.
        if (recovery && !accountId) retirementFailed = true;
        await retire('account', async () => {
            if (!auth || !accountId) return;
            // A shared Home restarts whenever its source changes. If it stays away, the erasure reports why.
            await waitForOkHealth(home.origin, { timeoutMs: 120_000 }).catch(() => {});
            const erasure = await retireLiveUsageAccount({ home, accountId, locator: recovery?.locator, request });
            if (erasure.status !== 'deleted') throw new AccountRetirementError({ stage: 'erasure', ...erasure });
            accountErased = true;
            emit('fixture_account_erasure_result', erasure);
        });
        await retire('recovery', async () => {
            if (accountErased || (!recovery && recoveryDirectory)) {
                await rm(recoveryDirectory, { recursive: true, force: true });
            }
        });
        if (!retirementFailed) {
            await retire('scratch', async () => {
                await removeRetiredReviewFixture(scratch);
                emit('fixture_retired');
            });
        }
    }
}

export function assertLiveUsageCliSignIn(login, accountId, emit) {
    const accountMatched = login.data?.accountId === accountId;
    if (login.ok && login.data?.ok !== false && accountMatched) return;

    // Recovery login can refuse either in the CLI error envelope or in its
    // typed validation result. Only the diagnostic code crosses this boundary.
    const reportedCode = login.error?.code ?? (login.data?.ok === false ? login.data.reason : undefined);
    const code = typeof reportedCode === 'string' && /^[a-z][a-z0-9_]*(?:-[a-z][a-z_]*)*$/iu.test(reportedCode)
        ? reportedCode : 'fixture_cli_sign_in_failed';
    emit('fixture_cli_sign_in_failed', { code, accountMatched });
    throw Object.assign(new Error('Signed CLI must enroll the disposable Account'), { code, accountMatched });
}

export function unwrapLiveUsageSignedAction(result, id, emit) {
    const payload = result.data?.result ?? result.data;
    if (!result.ok || payload?.ok === false) {
        const code = result.error?.code ?? payload?.errorCode;
        const rawCause = result.error?.failureCause ?? payload?.failureCause;
        const failureCause = rawCause === undefined ? undefined : readActionFailureCauseV1(rawCause);
        if (typeof code === 'string' && /^[a-zA-Z0-9_.-]{1,65}$/u.test(code)) {
            const reason = (result.error?.details ?? payload?.details)?.reason;
            emit('signed_action_refused', { id, code, ...(typeof reason === 'string' && /^[a-z][a-z0-9_-]{1,64}$/u.test(reason) && { reason }),
                ...(failureCause && {
                phase: failureCause.phase, causeCode: failureCause.errorCode, httpStatus: failureCause.httpStatus,
            }) });
        }
        throw new Error('signed_action_refused');
    }
    return payload?.data ?? payload;
}

/**
 * Enroll a disposable Account and own its signed CLI, daemon and Sessions.
 * `prepareAccount` runs on the provisioned Account before its Machine enrolls, e.g. to
 * switch it to Plain through the App so the CLI and daemon start in the final mode.
 */
export async function withLiveUsageAccount({ app, home, label, emit, prepareDaemon, prepareAccount }, run) {
    return withLiveUsageAccountLifetime({ home, label, emit }, async (account, retire) => {
        const { auth, accountId, serverId, scratch, request } = account;
        const repo = repoRootDir();
        const cliHomeDir = join(scratch, 'cli');
        const cliEntry = join(repo, 'apps/cli/src/index.ts');
        const sourceLoader = pathToFileURL(join(repo, 'packages/cli-common/registerSourceRuntime.mjs')).href;
        const ownedSessions = new Set();
        let daemon;
        let invoke;
        // Inside a limited job slice a daemon starts Sessions only through the user's service manager, found by this folder.
        const env = { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
            HOME: scratch, HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_NO_BROWSER_OPEN: '1',
            CLAUDE_CONFIG_DIR: join(scratch, 'claude-home'), CODEX_HOME: join(scratch, 'codex-home'),
            HAPPIER_SERVER_URL: home.origin, HAPPIER_PUBLIC_SERVER_URL: home.origin, HAPPIER_ACTIVE_SERVER_ID: serverId,
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: label,
            HAPPIER_STACK_CLI_ROOT_DIR: join(repo, 'apps/cli'),
            HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: cliEntry, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
            HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '0', TSX_TSCONFIG_PATH: join(repo, 'apps/cli/tsconfig.runtime.json'),
            NODE_OPTIONS: `--conditions=happier-source --import=${sourceLoader}` };
        try {
            if (prepareAccount) await prepareAccount(account);
            const prepared = await prepareDaemon({ scratch, env });
            const cliLaunchSpec = { command: process.execPath, cwd: scratch, args: ['--conditions=happier-source', cliEntry] };
            const launch = (args, stdin) => runCliJson({ testDir: scratch, cliHomeDir, serverUrl: home.origin,
                webappUrl: app.origin, env, cliLaunchSpec, label: randomUUID(), args: [...args, '--json'], stdin,
                timeoutMs: null, acceptedExitCodes: [1] });
            const cli = (...args) => launch(args);
            if (!auth.accountMachineKey) {
                // Born Plain: a person signs in through the browser there, since a recovery key asks what to do with its keys.
                await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: home.origin,
                    expectedHomeServerIdentityId: serverId, mode: 'tokenOnly', auth: account.terminal });
            } else {
                const login = await launch(['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
                    JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(auth.accountSigningSeed) } }) + '\n');
                assertLiveUsageCliSignIn(login, accountId, emit);
            }
            emit('disposable_account_enrolled');
            const startDaemon = () => startTestDaemon({ testDir: scratch, happyHomeDir: cliHomeDir, env, cliLaunchSpec, requireMachineControlReady: true });
            /** Restart the same Machine. `change` may edit the retained daemon environment or its vendor input. */
            const restartDaemon = async change => {
                await daemon.stop();
                await change?.({ scratch, env });
                daemon = await startDaemon();
                assert.equal((await cli('auth', 'status')).data?.machineId, machineId, 'Restart must keep the enrolled Machine');
                emit('disposable_machine_restarted');
            };
            try {
                daemon = await startDaemon();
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
                return unwrapLiveUsageSignedAction(result, id, emit);
            };
            return await run({ auth, accountId, serverId, machineId, scratch, prepared, cli, act: invoke, ownedSessions, request, restartDaemon });
        } finally {
            await retire('sessions', async () => {
                const outcomes = await Promise.allSettled([...ownedSessions].map(sessionId => invoke('session.stop', { sessionId }, true)));
                assert(outcomes.every(result => result.status === 'fulfilled'), 'Retire fixture Sessions before stopping the daemon');
            });
            await retire('daemon', () => daemon?.stop());
        }
    });
}
