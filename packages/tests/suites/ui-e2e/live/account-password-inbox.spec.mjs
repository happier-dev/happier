import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { buildE2eeAccountPasswordEnrollRequestV1 } from '@happier-dev/protocol/auth/accountSecurityCrypto';
import {
    ACCOUNT_PASSWORD_CHANGE_PATH_V1,
    ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1,
    ACCOUNT_PASSWORD_ENROLL_PATH_V1,
    ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1,
    ACCOUNT_SECURITY_PATH_V1,
} from '@happier-dev/protocol/auth/accountSecurity';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { prepareNativeEmailPasswordCredential } from '../../../../../apps/cli/src/auth/nativeEmailPasswordCrypto.ts';
import { createPqEnrolledTestAccount } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { createTempDirHandle } from '../../../src/testkit/fs/tempDir.ts';
import { startLoopbackAuthEmailSmtp } from '../../../src/testkit/network/loopbackAuthEmailSmtp.ts';
import { reserveAvailablePort } from '../../../src/testkit/network/reserveAvailablePort.ts';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { startServerLight } from '../../../src/testkit/process/serverLight.ts';
import { withWorkspaceSourceRuntime } from '../../../src/testkit/process/tsxImportHook.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: { app: { type: 'string' } } });
const app = new URL(values.app);
const testDir = await createTempDirHandle({ prefix: 'account-password-inbox-' });
const repo = repoRootDir();
let stage = 'start disposable Home';
let mailbox;
let server;
let browser;
let context;
let auth;

function log(step, facts = {}) {
    console.log(JSON.stringify({ step, ...facts }));
}

function signed(path, body) {
    return fetch(new URL(path, server.baseUrl), {
        redirect: 'error',
        headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
}

async function homeJson(path, body) {
    const response = await signed(path, body);
    assert.equal(response.status, 200, path);
    return await response.json();
}

try {
    mailbox = await startLoopbackAuthEmailSmtp();
    const port = await reserveAvailablePort();
    const origin = `http://127.0.0.1:${port}`;
    server = await startServerLight({ testDir: testDir.path, port, dbProvider: 'sqlite', extraEnv: {
        NODE_OPTIONS: withWorkspaceSourceRuntime(process.env, repo).NODE_OPTIONS,
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_CANONICAL_SERVER_URL: origin,
        HAPPIER_PUBLIC_SERVER_URL: origin,
        HAPPIER_WEBAPP_URL: app.origin,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
        HAPPIER_AUTH_EMAIL_SMTP_PORT: String(mailbox.port),
        HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'account-qa@example.test',
    } });
    const features = await fetch(new URL('/v1/features', origin));
    assert.equal(features.status, 200);
    const homeId = (await features.json()).capabilities?.serverIdentity?.serverIdentityId;
    assert.ok(homeId);
    log(stage, { home: origin, homeId, app: app.origin });

    stage = 'enroll the disposable password Account';
    const enrolled = await createPqEnrolledTestAccount(origin, homeId);
    auth = enrolled.auth;
    const { id: accountId } = await homeJson('/v1/account/profile');
    const email = `account-inbox-${randomUUID()}@example.test`;
    const password = `Original Account ${randomUUID()}`;
    const newPassword = `Replacement Account ${randomUUID()}`;
    await homeJson(ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1, { v: 1, email });
    await expect.poll(() => Boolean(mailbox.findVerificationToken(email))).toBe(true);
    const verificationToken = mailbox.findVerificationToken(email);
    const prepared = await prepareNativeEmailPasswordCredential({ password, secret: auth.accountSigningSeed });
    const preparation = await homeJson(ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1, {
        v: 1, action: 'connect', expectedCredentialRevision: null, normalizedNativeEmail: email,
        newE2eePassword: { envelope: prepared.envelope, authKey: prepared.authKey },
    });
    await homeJson(ACCOUNT_PASSWORD_ENROLL_PATH_V1, await buildE2eeAccountPasswordEnrollRequestV1({
        randomBytes, email, verificationToken, accountId, normalizedNativeEmail: email, recoverySecret: auth.accountSigningSeed,
        expectedAudience: { origin, serverIdentityId: homeId }, expectedEnvelope: prepared.envelope, preparation,
    }));
    const before = await homeJson(ACCOUNT_SECURITY_PATH_V1);
    assert.equal(before.password.status, 'enrolled');

    const cliHome = join(testDir.path, 'requester');
    const { serverId } = await seedCliAuthForTestAccount({ cliHome, serverUrl: origin, auth: enrolled.terminal, mode: 'dataKey' });
    const stored = JSON.parse(await readFile(join(cliHome, 'servers', serverId, 'access.key'), 'utf8'));
    assert.ok(stored.encryption.contentRoot);
    assert.equal(Boolean(stored.secret || stored.encryption.secret || stored.encryption.recoveryLocator), false);

    function cli(label, args, cliHomeDir, secret) {
        return runCliJson({
            label, testDir: testDir.path, cliHomeDir, serverUrl: origin, webappUrl: app.origin, env: process.env,
            cliLaunchSpec: { command: process.execPath, cwd: repo,
                args: ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', './apps/cli/src/index.ts'],
                env: { TSX_TSCONFIG_PATH: join(repo, 'apps/cli/tsconfig.runtime.json') } },
            args: [...args, '--json'], acceptedExitCodes: [1],
            ...(secret ? { stdin: JSON.stringify({ v: 1, secrets: { password: secret } }) } : {}),
        });
    }
    const signIn = (label, secret) => cli(label, ['auth', 'email', 'login', '--email', email, '--secrets-json-stdin'],
        join(testDir.path, label), secret);
    stage = 'original password signs in';
    assert.equal((await signIn('original-before', password)).ok, true);
    stage = 'content-only CLI requests password change';
    const request = await cli('change-request', ['auth', 'password', 'change'], cliHome);
    assert.equal(request.ok, true);
    assert.equal(request.data?.kind, 'approval_request_created');
    assert.ok(request.data.artifactId);
    assert.equal((await homeJson(ACCOUNT_SECURITY_PATH_V1)).password.revision, before.password.revision);
    log(stage, { artifactId: request.data.artifactId, revision: before.password.revision });

    stage = 'signed App approves the existing Inbox request';
    const cdp = process.env.HAPPIER_QA_BROWSER_CDP;
    browser = cdp ? await chromium.connectOverCDP(cdp) : await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
        auth, mode: 'legacy', storageScope: 'default', serverIdentityId: homeId, serverUrl: origin,
    }));
    const address = new URL(`/inbox/approvals/${encodeURIComponent(request.data.artifactId)}`, app);
    address.searchParams.set('server', origin);
    address.searchParams.set('serverId', homeId);
    address.searchParams.set('happier_hmr', '0');
    const budget = { timeout: 180_000 };
    assert.equal((await page.goto(address.href, { waitUntil: 'domcontentloaded', ...budget }))?.status(), 200);
    const approve = page.getByTestId('approval-prompt-approve').or(page.getByTestId('approvals.approve')).filter({ visible: true }).first();
    await approve.click(budget);
    stage = 'existing Account Security password form completes the mutation';
    await page.getByTestId('settings-account-new-password').fill(newPassword, budget);
    await page.getByTestId('settings-account-confirm-password').fill(newPassword, budget);
    const mutation = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === origin && url.pathname === ACCOUNT_PASSWORD_CHANGE_PATH_V1 && response.request().method() === 'POST';
    }, budget);
    void mutation.catch(() => undefined);
    await page.getByTestId('settings-account-change-password-submit').click(budget);
    const recovery = page.getByTestId('account-recovery-key-entry-modal');
    await Promise.race([mutation, recovery.waitFor({ state: 'visible', ...budget })]);
    if (await recovery.isVisible()) {
        await recovery.locator('input').fill(formatRecoveryKey(auth.accountSigningSeed), budget);
        await page.getByTestId('restore-manual-submit').click(budget);
    }
    assert.equal((await mutation).status(), 200);
    const after = await homeJson(ACCOUNT_SECURITY_PATH_V1);
    assert.equal(after.password.revision, before.password.revision + 1);
    await expect(page.getByTestId('account-password-approval-dialog')).toBeHidden(budget);
    await expect.poll(async () => {
        const receipt = await cli('change-receipt', [
            'actions', 'invoke', 'approval.request.get', '--input-json',
            JSON.stringify({ artifactId: request.data.artifactId }),
        ], cliHome);
        return receipt.ok ? receipt.data?.request?.status : receipt.error?.code;
    }, budget).toBe('executed');
    log(stage, { status: 200, revision: after.password.revision, approval: 'executed' });

    stage = 'replacement password signs in and former password fails';
    assert.equal((await signIn('replacement', newPassword)).ok, true);
    const formerPassword = await signIn('original-after', password);
    assert.equal(formerPassword.ok, false);
    assert.equal(formerPassword.error?.code, 'authentication_failed');
    log(stage, { newSignIn: true, oldSignIn: formerPassword.error.code });
} catch (error) {
    // Error text from browser input can include fixture credentials.
    log('replay failed', { stage, error: error.name, code: error.code });
    process.exitCode = 1;
} finally {
    const cleanups = [async () => {
        if (!auth) return;
        const before = await signed('/v1/account/profile');
        const erased = await signed(ACCOUNT_ERASURE_HTTP_PATH_V1, { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 });
        const former = await signed('/v1/account/profile');
        log('disposable Account cleanup', { before: before.status, erased: erased.status, former: former.status });
        assert.deepEqual([before.status, erased.status, former.status], [200, 200, 401]);
    }, () => context?.close(), () => browser?.close(), () => server?.stop(), () => mailbox?.stop(), testDir.cleanup];
    for (const cleanup of cleanups) {
        try { await cleanup(); }
        catch (error) {
            log('cleanup failed', { error: error.name, code: error.code });
            process.exitCode = 1;
        }
    }
}
