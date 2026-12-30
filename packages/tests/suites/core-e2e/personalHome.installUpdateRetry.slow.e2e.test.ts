import { chmodSync, existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';

import { installVersionedPayload, writePersonalHomeServerArtifactCapability } from '@happier-dev/cli-common/firstPartyRuntime';
import { createPersonalHomeRuntimeSpec, renderPersonalHomeRuntimeEnv } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/runtimeSpec';
import { resolveInstalledLocalFirstPartyCommand } from '@happier-dev/cli-common/systemTasks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, fetchSessionV2 } from '../../src/testkit/sessions';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createDesktopSystemTaskHost, type DesktopSystemTaskHost, type SystemTaskResult } from '../../src/testkit/uiE2e/desktopSetup/desktopSystemTaskHost';
import { createHermeticDesktopComputer, type HermeticDesktopComputer } from '../../src/testkit/uiE2e/desktopSetup/hermeticDesktopComputer';

/**
 * A person's own Home from install to update, through the executor the desktop app starts (`hsetup`), the CLI
 * and the server of this checkout. The only double is the systemd user manager. The updater writes its own
 * recovery record and the Home writes its own startup receipt; the test only keeps the server
 * from starting, or kills the executor halfway.
 */
const run = createRunDirs({ runLabel: 'core' });

async function reservePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!address || typeof address === 'string') throw new Error('no free port');
    return address.port;
}

const HEALTH_WAIT_ENV = 'HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS';

describe.skipIf(process.platform !== 'linux')('own Home install, update and retry', () => {
    let computer: HermeticDesktopComputer;
    let tasks: DesktopSystemTaskHost;
    let baseUrl = '';
    let account: Readonly<{ token: string }>;
    let accountId = '';

    const runtimeTarget = { target: { kind: 'local' }, channel: 'dev', mode: 'user' } as const;
    const failStart = (versionId: string) => join(computer.homeDir, `fail-start-${versionId}`);
    /** While it exists, a started version waits before it opens the Home and says so in `${holdStart}.reached`. */
    const holdStart = () => join(computer.homeDir, 'hold-start');
    const failDatabaseUpgrade = (versionId: string) => join(computer.homeDir, `fail-upgrade-${versionId}`);

    const start = async (kind: string, params: Readonly<Record<string, unknown>> = {}): Promise<string> => {
        const started = await tasks.invoke('start_system_task', {
            specJson: JSON.stringify({ protocolVersion: 1, kind, params: { ...runtimeTarget, ...params } }),
        });
        return (started as { taskId: string }).taskId;
    };
    const runTask = async (kind: string, params?: Readonly<Record<string, unknown>>): Promise<SystemTaskResult> =>
        await tasks.waitForResult(await start(kind, params));
    const update = async () => await runTask('relay.runtime.installOrUpdate.v1');
    const updateSucceeds = async () => {
        const result = await update();
        if (!result.ok) throw new Error(`update failed: ${JSON.stringify(result)}`);
    };
    const status = async () => {
        const result = await runTask('relay.runtime.status.v1');
        if (!result.ok) throw new Error(`status failed: ${JSON.stringify(result)}`);
        return result.data as {
            installed: boolean; version: string | null; healthy: boolean;
            unfinishedUpdate?: { previous: { version: string; dataFrom: string } | null };
        };
    };
    const expectAccountKept = async () => {
        const profile = await fetchJson<{ id?: string }>(`${baseUrl}/v1/account/profile`, {
            headers: { Authorization: `Bearer ${account.token}` }, timeoutMs: 30_000,
        });
        expect({ status: profile.status, id: profile.data?.id }).toEqual({ status: 200, id: accountId });
    };

    /** Publishes a server version on this computer, as the app's download owner does after verifying it. */
    async function publishServerVersion(versionId: string): Promise<void> {
        const installed = resolveInstalledLocalFirstPartyCommand({
            componentId: 'happier-server', processEnv: computer.env, releaseRing: 'publicdev',
        });
        if (!installed) throw new Error('the computer has no server payload');
        const payloadRoot = join(computer.homeDir, 'tmp', `server-${versionId}`);
        await cp(dirname(installed.command), payloadRoot, { recursive: true, dereference: true });
        const server = join(payloadRoot, 'happier-server');
        // An install moves the payload and takes the server file alone, so the server itself stays outside both.
        const realServer = join(computer.homeDir, 'tmp', 'checkout-server');
        if (!existsSync(realServer)) await cp(server, realServer);
        writeFileSync(server, [
            '#!/bin/sh',
            'case " $* " in',
            `  *" --migrate-only "*) if [ -f '${failDatabaseUpgrade(versionId)}' ]; then echo 'no space left on device' >&2; exit 1; fi;;`,
            `  *) if [ -f '${failStart(versionId)}' ]; then echo 'cannot open the database' >&2; exit 1; fi`,
            `    while [ -f '${holdStart()}' ]; do touch '${holdStart()}.reached'; sleep 0.2; done;;`,
            'esac',
            `exec '${realServer}' "$@"`,
            '',
        ].join('\n'));
        chmodSync(server, 0o755);
        await writePersonalHomeServerArtifactCapability(payloadRoot);
        await installVersionedPayload({
            componentId: 'happier-server', releaseRing: 'publicdev', versionId, payloadRoot, processEnv: computer.env,
        });
    }

    beforeAll(async () => {
        process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT ??= '1';
        const testDir = run.testDir('personal-home-install-update-retry');
        await mkdir(testDir, { recursive: true });
        // Builds the migrated schema every hermetic Home starts from.
        const template = await startServerLight({ testDir, dbProvider: 'sqlite' });
        await template.stop();
        computer = await createHermeticDesktopComputer({ label: 'home-update', testDir });
        tasks = createDesktopSystemTaskHost({ launch: computer.hsetup, emit: async () => {}, logPath: join(computer.logDir, 'system-tasks.log') });

        await publishServerVersion('0.3.1');
        const port = await reservePort();
        baseUrl = `http://127.0.0.1:${port}`;
        // Setup opens the Home for its first Account, then closes it again.
        const install = async (anonymousSignupEnabled: boolean) => await runTask('relay.runtime.installOrUpdate.v1', {
            purpose: { kind: 'personal-home', canonicalServerUrl: baseUrl },
            ...(anonymousSignupEnabled ? {} : { expectedPersonalHomeState: { installed: true, canonicalServerUrl: baseUrl, dataPresent: true } }),
            env: renderPersonalHomeRuntimeEnv({
                spec: createPersonalHomeRuntimeSpec({ canonicalServerUrl: baseUrl }), port, anonymousSignupEnabled,
            }),
        });
        expect(await install(true)).toMatchObject({ ok: true, data: { relayUrl: baseUrl } });
        account = await createTestAuth(baseUrl, { allowPlain: true });
        accountId = (await fetchJson<{ id: string }>(`${baseUrl}/v1/account/profile`, {
            headers: { Authorization: `Bearer ${account.token}` }, timeoutMs: 30_000,
        })).data.id;
        expect(accountId).toBeTruthy();
        expect(await install(false)).toMatchObject({ ok: true });
    }, 1_200_000);

    afterAll(async () => {
        await tasks?.stop();
        await computer?.destroy();
    }, 180_000);

    it('updates the Home, keeps its Account and restarts it', async () => {
        await publishServerVersion('0.3.2');
        await updateSucceeds();
        expect(await status()).toMatchObject({ installed: true, healthy: true, version: '0.3.2' });
        await expectAccountKept();
        expect(await runTask('relay.runtime.restart.v1')).toMatchObject({ ok: true });
        expect(await status()).toMatchObject({ healthy: true });
        await expectAccountKept();
    });

    it('says why an update stopped, in the app and the CLI, and the next try ends on the newer version', async () => {
        await publishServerVersion('0.3.3');
        writeFileSync(failStart('0.3.3'), '');
        const { [HEALTH_WAIT_ENV]: sourceStartWait } = computer.env;
        // This version never answers, so waiting for a start from source would only cost time.
        computer.env[HEALTH_WAIT_ENV] = '5000';
        const failed = await update();
        expect(failed).toMatchObject({ ok: false, error: { code: 'personal_home_update_retry_required' } });
        expect(failed.ok ? '' : failed.error.message).toMatch(/The Home update did not finish: .+Your data was kept/su);
        expect(await status()).toMatchObject({ healthy: false });

        const updateFromCli = async (...args: string[]) => await computer.runCli(
            ['relay', 'host', 'install', '--channel', 'dev', '--json', ...args], { allowFailure: true, timeoutMs: 700_000 });
        // This computer is offline, so the CLI tries the version the update kept.
        const cli = await updateFromCli();
        expect(cli.status).not.toBe(0);
        const envelope = JSON.parse(cli.stdout.slice(cli.stdout.indexOf('{'))) as { error: { code: string; message: string } };
        expect(envelope.error.code).toBe('personal_home_update_retry_required');
        expect(envelope.error.message).toContain('The Home update did not finish: ');

        // 0.3.3 stays broken; its repair is a newer version.
        await publishServerVersion('0.3.4');
        computer.env[HEALTH_WAIT_ENV] = sourceStartWait;
        // The option takes the version from the package's folder, so not through the `current` link.
        const finished = await updateFromCli('--server-binary', realpathSync(resolveInstalledLocalFirstPartyCommand({
            componentId: 'happier-server', processEnv: computer.env, releaseRing: 'publicdev' })!.command));
        if (finished.status !== 0) throw new Error(`relay host install failed: ${finished.stdout}${finished.stderr}`);
        expect(await status()).toMatchObject({ healthy: true, version: '0.3.4' });
        await expectAccountKept();
    });

    it('goes back to the version from before the update, by itself when the new one never started', async () => {
        await publishServerVersion('0.3.5');
        writeFileSync(failDatabaseUpgrade('0.3.5'), '');
        const returned = await update();
        expect(returned).toMatchObject({ ok: false, error: { code: 'personal_home_update_returned' } });
        expect(returned.ok ? '' : returned.error.message).toMatch(/back on version 0\.3\.4; nothing was lost/u);
        expect(await status()).toMatchObject({ healthy: true, version: '0.3.4' });
        expect(await status()).not.toHaveProperty('unfinishedUpdate');
        await expectAccountKept();

        // Once started, the new version may have written data: the person decides.
        await publishServerVersion('0.3.6');
        writeFileSync(failStart('0.3.6'), '');
        const { [HEALTH_WAIT_ENV]: sourceStartWait } = computer.env;
        computer.env[HEALTH_WAIT_ENV] = '5000';
        expect(await update()).toMatchObject({ ok: false, error: { code: 'personal_home_update_retry_required' } });
        computer.env[HEALTH_WAIT_ENV] = sourceStartWait;
        const { unfinishedUpdate } = await status();
        expect(unfinishedUpdate?.previous).toMatchObject({ version: '0.3.4' });
        expect(Date.now() - Date.parse(unfinishedUpdate!.previous!.dataFrom)).toBeLessThan(600_000);

        // The first press is killed while the data is being put back; pressing again finishes it.
        const restoreRuns = () => readdirSync(computer.happierHomeDir, { recursive: true })
            .some((path) => String(path).endsWith('restore-journal.json'));
        const killed = await start('relay.runtime.installOrUpdate.v1', { goBackToPreviousVersion: true });
        await expect.poll(restoreRuns, { timeout: 120_000, interval: 5 }).toBe(true);
        tasks.kill(killed);
        expect(await tasks.waitForResult(killed)).toMatchObject({ ok: false });
        expect(restoreRuns()).toBe(true);
        expect((await status()).unfinishedUpdate).toEqual(unfinishedUpdate);

        expect(await runTask('relay.runtime.installOrUpdate.v1', { goBackToPreviousVersion: true })).toMatchObject({ ok: true });
        expect(restoreRuns()).toBe(false);
        expect(await status()).toMatchObject({ healthy: true, version: '0.3.4' });
        expect(await status()).not.toHaveProperty('unfinishedUpdate');
        await expectAccountKept();
        // The restored version keeps running as an ordinary service.
        expect(await runTask('relay.runtime.restart.v1')).toMatchObject({ ok: true });
        await expectAccountKept();
    });

    it('finishes an update whose executor was killed halfway', async () => {
        await publishServerVersion('0.3.7');
        const taskId = await start('relay.runtime.installOrUpdate.v1');
        const recordExists = () => readdirSync(computer.happierHomeDir, { recursive: true })
            .some((path) => String(path).endsWith('runtime-update-recovery.v1.json'));
        await expect.poll(recordExists, { timeout: 120_000, interval: 5 }).toBe(true);
        tasks.kill(taskId);
        expect(await tasks.waitForResult(taskId)).toMatchObject({ ok: false });
        expect(recordExists()).toBe(true);

        await updateSucceeds();
        expect(await status()).toMatchObject({ healthy: true, version: '0.3.7' });
        await expectAccountKept();
        expect(recordExists()).toBe(false);
    });

    it('keeps what was written since the Home went back, when that updater was killed before it finished', async () => {
        await publishServerVersion('0.3.8');
        writeFileSync(failStart('0.3.8'), '');
        const { [HEALTH_WAIT_ENV]: sourceStartWait } = computer.env;
        computer.env[HEALTH_WAIT_ENV] = '5000';
        expect(await update()).toMatchObject({ ok: false, error: { code: 'personal_home_update_retry_required' } });
        computer.env[HEALTH_WAIT_ENV] = sourceStartWait;

        writeFileSync(holdStart(), '');
        const taskId = await start('relay.runtime.installOrUpdate.v1', { goBackToPreviousVersion: true });
        await expect.poll(() => existsSync(`${holdStart()}.reached`), { timeout: 300_000, interval: 50 }).toBe(true);
        tasks.kill(taskId);
        expect(await tasks.waitForResult(taskId)).toMatchObject({ ok: false });
        rmSync(holdStart());
        await expect.poll(async () => await expectAccountKept().then(() => true, () => false), { timeout: 300_000, interval: 500 }).toBe(true);
        const sessionId = await createPlainSession({
            baseUrl, token: account.token, tag: 'after-going-back', metadata: { path: computer.homeDir, host: 'home-update' },
        });
        expect(await fetchSessionV2(baseUrl, account.token, sessionId)).toMatchObject({ id: sessionId });

        await publishServerVersion('0.3.9');
        await updateSucceeds();
        expect(await status()).toMatchObject({ healthy: true, version: '0.3.9' });
        await expectAccountKept();
        expect(await fetchSessionV2(baseUrl, account.token, sessionId)).toMatchObject({ id: sessionId });
    });
});
