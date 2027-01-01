import { test, expect, type Page } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { ensureCliDistSnapshotEntrypoint } from '../../src/testkit/process/cliDist';
import { repoRootDir } from '../../src/testkit/paths';
import { acknowledgeTerminalConnectSuccessIfPresent } from '../../src/testkit/uiE2e/acknowledgeTerminalConnectSuccessIfPresent';
import {
    createSessionFromNewSessionComposer,
    reloadCreatedSessionFromNewSessionComposer,
} from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';

type TerminalAttachmentInfoV1 = {
    version: 1;
    sessionId: string;
    terminal: { mode: 'plain' | 'tmux'; tmux?: { target?: string; tmpDir?: string } };
    updatedAt: number;
};

const run = createRunDirs({ runLabel: 'ui-e2e' });

function tmuxAvailable(): boolean {
    if (process.platform === 'win32') return false;
    const res = spawnSync('tmux', ['-V'], { stdio: 'ignore' });
    return res.status === 0;
}

function commandAvailable(command: string): boolean {
    const result = spawnSync(command, ['--version'], { stdio: 'ignore' });
    return result.status === 0;
}

function canReadProcessUid(): boolean {
    return typeof process.getuid === 'function';
}

function attachmentInfoPath(happyHomeDir: string, sessionId: string): string {
    return join(happyHomeDir, 'terminal', 'sessions', `${encodeURIComponent(sessionId)}.json`);
}

async function sleep(ms: number): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
}

async function waitForAttachmentInfo(happyHomeDir: string, sessionId: string): Promise<TerminalAttachmentInfoV1> {
    const path = attachmentInfoPath(happyHomeDir, sessionId);
    const startedAt = Date.now();
    while (Date.now() - startedAt < 30_000) {
        if (!existsSync(path)) {
            await sleep(100);
            continue;
        }

        // Best-effort: avoid reading while another process is mid-write (can yield partial JSON).
        const s1 = await stat(path).catch(() => null);
        if (!s1) {
            await sleep(100);
            continue;
        }
        await sleep(25);
        const s2 = await stat(path).catch(() => null);
        if (!s2 || s2.size !== s1.size) {
            await sleep(100);
            continue;
        }

        const raw = await readFile(path, 'utf8').catch(() => '');
        try {
            const parsed = JSON.parse(raw) as Partial<TerminalAttachmentInfoV1>;
            if (parsed && parsed.version === 1 && parsed.sessionId === sessionId && parsed.terminal) {
                return parsed as TerminalAttachmentInfoV1;
            }
        } catch {
            // ignore
        }
        await sleep(100);
    }
    throw new Error(`Timed out waiting for terminal attachment info at ${path}`);
}

async function ensureTmuxSettingsInUi(params: {
    page: Page;
    uiBaseUrl: string;
    tmuxSessionName: string;
    tmuxTmpDir: string;
}): Promise<void> {
    const { page, uiBaseUrl, tmuxSessionName, tmuxTmpDir } = params;

    await page.goto(`${uiBaseUrl}/settings/session/runtime`, { waitUntil: 'domcontentloaded' });

    await page.getByTestId('settings-session-terminal-host:tmux').click({ timeout: 60_000 });

    const sessionNameInput = page.getByTestId('settings-session-tmux-name');
    await sessionNameInput.fill(tmuxSessionName, { timeout: 60_000 });
    await sessionNameInput.blur();

    const tmpDirInput = page.getByTestId('settings-session-tmux-tmpdir');
    if ((await tmpDirInput.count()) === 0) {
        await page.getByTestId('settings-session-tmux-isolated').click();
    }
    await tmpDirInput.fill(tmuxTmpDir, { timeout: 60_000 });
    await tmpDirInput.blur();
}

test.describe('ui e2e: tmux spawn → attach', () => {
    test.describe.configure({ mode: 'serial' });
    test.skip(!tmuxAvailable(), 'tmux is not available on this machine');
    test.skip(!canReadProcessUid(), 'process.getuid is not available');

    const suiteDir = run.testDir('session-tmux-spawn-attach-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;

    let tmuxTmpDir: string | null = null;
    let tmuxSessionName: string | null = null;

    test.beforeAll(async () => {
        // Expo web cold starts can take several minutes on developer machines (initial Metro + bundling).
        // Keep this generous so we fail on real errors, not just slow bundle readiness.
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        await mkdir(cliHomeDir, { recursive: true });
        await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...process.env,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
        test.setTimeout(120_000);
        await daemon?.stop().catch(() => {});
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});

        if (tmuxTmpDir && tmuxSessionName && tmuxAvailable()) {
            spawnSync('tmux', ['kill-session', '-t', tmuxSessionName], { env: { ...process.env, TMUX_TMPDIR: tmuxTmpDir } });
        }
        if (tmuxTmpDir) {
            await rm(tmuxTmpDir, { recursive: true, force: true }).catch(() => {});
        }
    });

    test('starts a UI-created session in tmux and can attach via CLI', async ({ page }) => {
        test.setTimeout(900_000);
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDomContentLoadedWithRetries(page, uiBaseUrl);

        await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

        const testDir = resolve(join(suiteDir, 't1-tmux-spawn-attach'));
        await mkdir(testDir, { recursive: true });

        tmuxSessionName = `happy-ui-e2e-${run.runId.slice(0, 8)}`;
        const shortTmpBase = process.platform === 'win32' ? tmpdir() : '/tmp';
        tmuxTmpDir = await mkdtemp(join(shortTmpBase, 'happy-ui-e2e-tmux-'));

        await ensureTmuxSettingsInUi({ page, uiBaseUrl, tmuxSessionName, tmuxTmpDir });

        const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
            testDir,
            cliHomeDir,
            serverUrl: server.baseUrl,
            webappUrl: uiBaseUrl,
            env: {
                ...process.env,
                HOME: cliHomeDir,
                CI: '1',
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
            },
        });

        await page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
        await page.getByTestId('terminal-connect-approve').click();
        await cliLogin.waitForSuccess();
        await cliLogin.stop().catch(() => {});

        await acknowledgeTerminalConnectSuccessIfPresent(page);

        const fakeClaudePath = fakeClaudeFixturePath();
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: cliHomeDir,
            requireMachineControlReady: true,
            env: {
                ...process.env,
                HOME: cliHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: cliHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: uiBaseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_CLAUDE_PATH: fakeClaudePath,
                HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}`,
                HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}`,
            },
        });

        const machineId = await waitForDaemonMachineId({ cliHomeDir });

        const session = await createSessionFromNewSessionComposer({
            page,
            uiBaseUrl,
            newSessionUrl: `${uiBaseUrl}/new`,
            machineId,
            prompt: `hello ${run.runId}`,
            readiness: 'first-turn-reload-safe',
        });
        const { sessionId } = session;
        await reloadCreatedSessionFromNewSessionComposer({ page, session });
        await expect.poll(async () => page.locator('[data-testid^="transcript-message-"]').count(), { timeout: 180_000 }).toBeGreaterThan(1);

        const info = await waitForAttachmentInfo(cliHomeDir, sessionId);
        expect(info.terminal.mode).toBe('tmux');
        const target = info.terminal.tmux?.target;
        expect(typeof target).toBe('string');
        if (typeof target !== 'string' || target.length === 0) throw new Error('Missing terminal.tmux.target in attachment info');
        expect(target.startsWith(`${tmuxSessionName}:`)).toBe(true);

        // Verify isolated tmux server socket exists.
        const uid = process.getuid?.();
        if (typeof uid !== 'number') throw new Error('process.getuid is not available');
        const socketPath = `${tmuxTmpDir}/tmux-${uid}/default`;
        expect(existsSync(socketPath)).toBe(true);

        const cliDistEntrypoint = await ensureCliDistSnapshotEntrypoint(
            { testDir, env: { ...process.env, HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '0' } },
            { snapshotDir: resolve(testDir, 'cli-dist') },
        );

        await test.step('switch an attached tmux client to the Session window', async () => {
            const tmux = (...args: string[]) => spawnSync('tmux', ['-S', socketPath, ...args], { encoding: 'utf8' });
            const fixture = tmux('new-window', '-t', `=${tmuxSessionName}:`, '-n', 'attach-fixture', '-P', '-F', '#{pane_id}');
            expect(fixture.status, fixture.stderr).toBe(0);
            const fixturePane = fixture.stdout.trim();
            expect(fixturePane).toMatch(/^%\d+$/);

            // Control mode attaches a real client without requiring an interactive terminal.
            const client = spawn('tmux', ['-S', socketPath, '-C', 'attach-session', '-t', `=${tmuxSessionName}`], {
                stdio: ['pipe', 'pipe', 'ignore'],
            });
            const clientClosed = once(client, 'close');
            try {
                const lines = createInterface({ input: client.stdout });
                for await (const line of lines) {
                    if (line.startsWith('%session-changed ')) break;
                }
                const clientWindow = () => {
                    const result = tmux('list-clients', '-F', '#{window_name}');
                    expect(result.status, result.stderr).toBe(0);
                    return result.stdout.trim();
                };
                expect(clientWindow()).toBe('attach-fixture');

                const attach = spawnSync(process.execPath, [cliDistEntrypoint, 'attach', sessionId], {
                    cwd: repoRootDir(),
                    env: {
                        ...process.env,
                        CI: '1',
                        HAPPIER_VARIANT: 'dev',
                        HAPPIER_HOME_DIR: cliHomeDir,
                        TMUX: `${socketPath},0,0`,
                        TMUX_PANE: fixturePane,
                    },
                    encoding: 'utf8',
                });
                expect(attach.status, `happier attach: ${JSON.stringify({
                    stdout: attach.stdout,
                    stderr: attach.stderr,
                    signal: attach.signal,
                    error: attach.error?.message,
                })}`).toBe(0);
                expect(clientWindow()).toBe(target.split(':')[1]);
            } finally {
                client.stdin.end();
                await clientClosed;
            }
        });
    });
});
