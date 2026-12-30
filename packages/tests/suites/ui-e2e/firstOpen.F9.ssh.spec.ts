// @happier-test-required-tools docker
import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSshHomeComputer } from '../../src/testkit/sshHomeComputer';
import { attachDesktopSystemTaskHost, createDesktopSystemTaskHost } from '../../src/testkit/uiE2e/desktopSetup/desktopSystemTaskHost';
import { installFakeTauriDesktopBridge } from '../../src/testkit/uiE2e/fakeTauriDesktop';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const testDir = run.testDir('first-open-f9-ssh');
const uiEnv = {
    ...process.env,
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-first-open-f9`,
    // The App talks to its own desktop bridge; the real hsetup answers it.
    EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE: '',
};

test.use({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
test.skip(process.platform !== 'linux', 'the other computer is a Linux container');

const cleanups: Array<() => Promise<unknown>> = [];
let computer: Awaited<ReturnType<typeof startSshHomeComputer>>;
let appUrl: string;

test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    await mkdir(testDir, { recursive: true });
    // The Home the App starts with; it also prepares the database schema the new Home begins from.
    const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(() => server.stop());
    const scratch = await createTempDirHandle({ prefix: 'first-open-ssh-' });
    cleanups.push(() => scratch.cleanup());
    computer = await startSshHomeComputer(scratch.path);
    cleanups.push(() => computer.dispose());
    const ui = await startUiWeb({ testDir, env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl } });
    cleanups.push(() => ui.stop());
    appUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
});

test.afterAll(async () => {
    test.setTimeout(120_000);
    const stopped = [];
    for (const cleanup of cleanups.reverse()) stopped.push(...await Promise.allSettled([cleanup()]));
    for (const result of stopped) if (result.status === 'rejected') throw result.reason;
});

test('F9 | sets up an own Home over SSH: the computer is off at first, Retry goes on, and the Home is kept', async ({ page }) => {
    test.setTimeout(1_500_000);
    await installFakeTauriDesktopBridge(page, { state: { platform: 'linux' } });
    const host = await attachDesktopSystemTaskHost(page, emit => createDesktopSystemTaskHost({
        launch: computer.hsetup, emit, logPath: join(testDir, 'system-tasks.log'),
    }));
    const setUps = () => host.tasks().filter(task => task.kind === 'remote.ssh.manageHost.v1');
    const primary = page.getByTestId('onboarding-wizard-primary');
    const pane = 'onboarding-wizard-server-home.ssh';
    const field = (name: string) => page.getByTestId(`${pane}-ssh-${name}`);

    try {
        await gotoDomContentLoadedWithRetries(page, `${appUrl}/?happier_hmr=0`, 180_000);
        await page.getByTestId('welcome-self-hosting').click({ timeout: 180_000 });
        await page.getByTestId('onboarding-wizard-relay:remoteComputer').click();
        await primary.click();

        // The page first reads the computers this one already knows.
        await expect(field('sshHostInput')).toBeVisible({ timeout: 120_000 });
        await field('sshHostInput').fill(computer.host);
        await field('sshUsernameInput').fill(computer.username);
        await page.getByTestId(`${pane}-ssh-sshAuthMethod.trigger`).click();
        await page.getByTestId(`${pane}-ssh-sshAuthMethod:keyfile`).click();
        await field('sshIdentityFile').fill(computer.identityFile);
        await primary.click();
        await expect(page.getByTestId(`${pane}-plan`)).toBeVisible({ timeout: 60_000 });
        await primary.click();

        await test.step('The computer does not answer: the page says so and offers another try', async () => {
            await expect(page.getByTestId(`${pane}-execution`)).toBeVisible({ timeout: 60_000 });
            // While it runs the button waits; it comes back with a failed run.
            await expect(primary).toBeEnabled({ timeout: 180_000 });
            expect(setUps().map(task => task.snapshot.result?.ok)).toEqual([false]);
            await expect(page.getByTestId('ssh-host-key')).toHaveCount(0);
        });

        await test.step('Retry goes on with what was typed, asks about the computer once and makes the Home', async () => {
            await computer.startSsh();
            await primary.click();
            await page.getByTestId('ssh-host-key.trust').click({ timeout: 180_000 });
            await expect.poll(() => setUps()[1]?.snapshot.result ?? null, { timeout: 1_200_000 }).toMatchObject({ ok: expect.any(Boolean) });
            expect(setUps()[1]?.snapshot.result).toMatchObject({ ok: true });
            await expect(page.getByTestId(`${pane}-complete-checklist`)).toBeVisible({ timeout: 60_000 });
            await expect(page.getByTestId('ssh-host-key')).toHaveCount(0);
        });

        await test.step('The App opens the Home it made, and keeps it after a reload', async () => {
            await primary.click();
            // The person trusted this computer a moment ago; their own known hosts don't have it.
            await page.getByTestId('settings.server.relayAccess.choice:localOnly').click({ timeout: 120_000 });
            await primary.click();
            const { personalHome } = (setUps()[1]?.snapshot.result as { data: { personalHome: { canonicalServerUrl: string } } }).data;
            await computer.inside(`curl -fsS ${personalHome.canonicalServerUrl}/health`);
            // Signing in to the made Home is the person's next step; the journey ends at its door. This page is a
            // browser and has no Iroh, so it can't reach the Home itself.
            const door = page.getByTestId('welcome-home-door');
            await expect(page.getByTestId('onboarding-wizard-lost-access')).toBeVisible({ timeout: 120_000 });
            await expect(door).toContainText(personalHome.canonicalServerUrl);
            await page.reload();
            await expect(door).toContainText(personalHome.canonicalServerUrl, { timeout: 120_000 });
        });
    } catch (error) {
        await page.screenshot({ path: join(testDir, 'failed.png') }).catch(() => {});
        const tasks = host.tasks().map(task => ({ kind: task.kind, result: task.snapshot.result, last: task.snapshot.events.slice(-4) }));
        if (error instanceof Error) error.message += `\n${JSON.stringify(tasks, null, 1)}\n${await computer.diagnose()}`;
        throw error;
    }
});
