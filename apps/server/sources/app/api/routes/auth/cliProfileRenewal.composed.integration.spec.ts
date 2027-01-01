import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { seedCliTokenOnlyAuthForServer } from '../../../../../../../packages/tests/src/testkit/cliAuth';
import { createTempDirHandle } from '../../../../../../../packages/tests/src/testkit/fs/tempDir';
import { resolveCliTestLaunchSpec } from '../../../../../../../packages/tests/src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../../../../../../packages/tests/src/testkit/process/cliTestEnv';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { registerRefreshCredentialRoute } from './registerRefreshCredentialRoute';

const runFile = promisify(execFile);

it.each([
    { name: 'profile reads', command: ['account', 'profile', 'get'] },
    { name: 'Action profile reads', command: ['actions', 'invoke', 'account.profile.get', '--input-json', '{}'] },
    { name: 'concurrent auth preflights', command: ['auth', 'status'] },
])('renews through the real Home route for $name', async ({ command }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-cli-profile-home-', initAuth: true, initEncrypt: true,
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        expect(await initializeServerIdentityCache()).toEqual(expect.any(String));
        let refreshes = 0;
        let earlyRefusal: string | undefined;
        let concurrentRefreshes = 0;
        let admitConcurrentRefreshes: () => void = () => {};
        const bothRefreshesArrived = new Promise<void>(resolve => { admitConcurrentRefreshes = resolve; });
        app.addHook('onRequest', async (request, reply) => {
            if (!earlyRefusal) return;
            if (request.routeOptions.url === '/v1/account/profile'
                && request.headers.authorization === `Bearer ${earlyRefusal}`) {
                return reply.code(401).send({ error: 'invalid_token' });
            }
            if (request.routeOptions.url === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 && ++concurrentRefreshes <= 2) {
                if (concurrentRefreshes === 2) admitConcurrentRefreshes();
                await bothRefreshesArrived;
            }
        });
        app.addHook('onResponse', async (request, reply) => {
            if (request.routeOptions.url === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 && reply.statusCode === 200) refreshes += 1;
        });
        featuresRoutes(app);
        registerRefreshCredentialRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const preflight = command[0] === 'auth';
        const name = 'Renewal fixture';
        const account = await db.account.create({ data: { encryptionMode: 'plain', name } });
        // Backdate only issuance on this disposable Home's clock. The real issuer creates and
        // stores the refresh pair, and both the listener and separate CLI process use current time.
        const now = Date.now();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(preflight ? now : now - 25 * 60 * 60_000);
        let issued: Awaited<ReturnType<typeof auth.createRefreshableTokenInTx>>;
        try {
            issued = await inTx(tx => auth.createRefreshableTokenInTx(tx, account.id, undefined,
                { signIn: 'new', kind: 'terminal', authority: 'account_automation', signInMethod: 'terminal_pairing' }));
        } finally {
            vi.useRealTimers();
        }
        const original = await auth.verifyToken(issued.token);
        if (preflight) {
            expect(original?.signIn?.id).toEqual(expect.any(String));
            earlyRefusal = issued.token;
        } else {
            expect(original).toBeNull();
        }

        const cliHome = await createTempDirHandle({ prefix: 'happier-cli-profile-renewal-' });
        try {
            const settingsPath = join(cliHome.path, 'settings.json');
            const sibling = await seedCliTokenOnlyAuthForServer({
                cliHome: cliHome.path, serverUrl: 'https://other-profile.example.test', token: 'fixture-sibling-profile',
            });
            const siblingPath = join(cliHome.path, 'servers', sibling.serverId, 'access.key');
            const siblingBefore = await readFile(siblingPath, 'utf8');
            const siblingSettings = readRecord(JSON.parse(await readFile(settingsPath, 'utf8')));
            const selected = await seedCliTokenOnlyAuthForServer({ cliHome: cliHome.path, serverUrl, token: issued.token });
            const settings = readRecord(JSON.parse(await readFile(settingsPath, 'utf8')));
            await writeFile(settingsPath, JSON.stringify({ ...settings,
                servers: { ...readRecord(siblingSettings.servers), ...readRecord(settings.servers) },
            }));
            const credentialPath = join(cliHome.path, 'servers', selected.serverId, 'access.key');
            await writeFile(credentialPath, JSON.stringify(issued), { mode: 0o600 });
            const env = sanitizeCliTestEnv({ ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHome.path,
                HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl, HAPPIER_TOKEN: undefined,
                HAPPIER_ACCOUNT_SETTINGS_MODE: 'blocking', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
            });
            const launch = await resolveCliTestLaunchSpec({ testDir: harness.baseDir, env }, { preferSourceEntrypoint: true });
            const runCommand = async () => {
                const result = await runFile(launch.command, [
                    ...launch.args, ...command, '--server-id', selected.serverId, '--json',
                ], { cwd: launch.cwd, env: { ...env, ...launch.env } }).catch((error: unknown) => {
                    if (!(error instanceof Error) || !('stdout' in error) || typeof error.stdout !== 'string') throw error;
                    return { stdout: error.stdout };
                });
                let output: Record<string, unknown>;
                try {
                    output = readRecord(JSON.parse(result.stdout.trim()));
                } catch {
                    throw new Error('CLI did not emit a JSON result');
                }
                const refusal = readRecord(output.error).code;
                const data = readRecord(output.data);
                if (preflight) {
                    expect({ ok: output.ok, refusal, authenticated: data.authenticated }).toEqual({
                        ok: true, refusal: undefined, authenticated: true,
                    });
                } else {
                    expect({ ok: output.ok, refusal, id: data.id }).toMatchObject({ ok: true, id: account.id });
                }
            };
            const before = refreshes;
            if (preflight) {
                const outcomes = await Promise.allSettled([runCommand(), runCommand()]);
                for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
                expect(concurrentRefreshes).toBe(2);
            } else {
                await runCommand();
            }
            const expectedRefreshes = preflight ? 2 : 1;
            expect(refreshes - before).toBe(expectedRefreshes);
            const persisted = readRecord(JSON.parse(await readFile(credentialPath, 'utf8')));
            expect(typeof persisted.token === 'string' && persisted.token !== issued.token).toBe(true);
            if (typeof persisted.token !== 'string') throw new Error('CLI did not retain the renewed sign-in');
            const renewed = await auth.verifyToken(persisted.token);
            expect(renewed?.userId).toBe(account.id);
            if (preflight) expect(renewed?.signIn?.id).toBe(original?.signIn?.id);
            const writtenAt = (await stat(credentialPath)).mtimeMs;
            await runCommand();
            expect(refreshes - before).toBe(expectedRefreshes);
            expect((await stat(credentialPath)).mtimeMs).toBe(writtenAt);
            expect((await readFile(siblingPath, 'utf8')) === siblingBefore).toBe(true);
        } finally {
            admitConcurrentRefreshes();
            await cliHome.cleanup();
        }
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
