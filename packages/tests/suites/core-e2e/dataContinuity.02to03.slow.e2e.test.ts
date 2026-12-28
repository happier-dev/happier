import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual, promisify } from 'node:util';

import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import * as tar from 'tar';
import { chromium, devices, expect as browserExpect, type BrowserContext, type Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { continuityReleases, prepareReleasedContinuityJourney } from '../../fixtures/continuity-0.2/releasedJourney';
import { createBrowserRecord } from '../../fixtures/continuity-0.2/recordBrowser';
import { startContinuityHome } from '../../fixtures/continuity-0.2/startHome';
import { prepareDisposableTestDatabase } from '../../scripts/disposableTestDatabase.mjs';
import { readDaemonState, startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeEchoResponseText, fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { fetchJson, waitForOkHealth } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveTestDbProvider } from '../../src/testkit/process/serverLight';
import type { SpawnedProcess } from '../../src/testkit/process/spawnProcess';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { startExistingUiWebExport, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { ensureUiWebExportBuilt } from '../../src/testkit/process/uiWebExport';
import { createRunDirs } from '../../src/testkit/runDir';
import { authenticateAndStartDaemon, authenticateTerminal } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { createAccountAndReachConnectMachineState } from '../../src/testkit/uiE2e/createAccountAndReachConnectMachineState';
import { readBrowserBearerToken } from '../../src/testkit/uiE2e/assertBrowserCanAccessSession';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';

const root = repoRootDir();
const run = createRunDirs({ runLabel: 'released-continuity-02-to-03' });
const execFileAsync = promisify(execFile);
const releasedArchiveDir = process.env.HAPPIER_E2E_CONTINUITY_RELEASES_DIR;

const provider = resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' });
// Standard 0.2 installations configure no address and serve the App themselves, so every case but one does the same.
const releasedCases = [
  ...continuityReleases.flatMap((version) => (['e2ee', 'plain'] as const).map((mode) => ({ version, mode, detail: '' }))),
  ...(provider === 'sqlite' ? [{ version: '0.2.29', mode: 'e2ee', detail: ' with an address' } as const] : []),
].map((entry) => ({ ...entry, title: `${entry.version} ${entry.mode}${entry.detail}` }));

it.skipIf(releasedArchiveDir === undefined).for(releasedCases)(
  `$title clients upgrade on ${provider}, reopen their Session, and run its waiting schedule once`,
  async ({ version, mode, detail }, { onTestFinished }) => {
    if (!releasedArchiveDir) throw new Error('Set HAPPIER_E2E_CONTINUITY_RELEASES_DIR to enable the pinned release journey');
    const testDir = run.testDir(`released-${version}-${mode}${detail.replaceAll(' ', '-')}`);
    // Keep credentials, profiles, and SQLite outside the runner's evidence directory.
    const stateDir = await mkdtemp(join(tmpdir(), 'happier-released-continuity-'));
    let home: SpawnedProcess | undefined;
    let app: StartedUiWeb | undefined;
    let daemon: StartedDaemon | undefined;
    let clients: BrowserContext[] = [];
    const providerLog = join(stateDir, 'provider.jsonl');
    const agentTurns = async () => (await readFakeClaudeLogEvents(providerLog))
      .flatMap((event) => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText ? [event.userText] : []);
    // The upgraded App turns each released Session into its 0.3 form; it retries a refusal silently.
    const refusedSessionWrites: string[] = [];
    let upgraded = false;
    const coversDirect = version === '0.2.29' && mode === 'plain';
    const withAddress = detail === ' with an address';
    const coversSharing = mode === 'e2ee' && provider === 'sqlite' && (version === '0.2.28' || withAddress);
    const coversLaterMessages = version === '0.2.29' && mode === 'e2ee' && !detail;
    const coversRenewal = coversLaterMessages && provider === 'sqlite';
    // One of these failing must not hide the checks after it.
    const independentFailures: unknown[] = [];
    const sentMessages: unknown[] = [];
    const browserRecord = createBrowserRecord();
    const accountKeys: string[] = [];
    const independently = async (check: () => Promise<void>) => {
      await check().catch(async (error: unknown) => {
        independentFailures.push(error);
        try {
          const waiting = provider === 'sqlite' ? waitingMessageStates(join(dataDir, 'happier-server-light.sqlite')) : undefined;
          await writeFile(join(testDir, `independent-failure-${independentFailures.length}.json`),
            JSON.stringify({ at: new Date(), sent: sentMessages, waiting }, null, 2));
        } catch {
          // Diagnostics must not replace the failure.
        }
        await Promise.allSettled(clients.flatMap((client) => client.pages()).map((page, index) =>
          page.screenshot({ path: join(testDir, `independent-failure-${independentFailures.length}-${index}.png`) })));
      });
    };

    async function closeRuntime({ keepDaemon = false } = {}) {
      const failures = await Promise.allSettled([
        ...clients.map((client) => client.close()),
        ...(keepDaemon ? [] : [daemon?.stop()]),
      ]);
      failures.push(...await Promise.allSettled([home?.stop(), app?.stop()]));
      clients = [];
      if (!keepDaemon) daemon = undefined;
      home = undefined;
      app = undefined;
      const rejected = failures.filter((result) => result.status === 'rejected');
      if (rejected.length) throw new AggregateError(rejected.map((result) => result.reason), 'Continuity runtime cleanup failed');
    }

    onTestFinished(async ({ task }) => {
      if (task.result?.state === 'fail') {
        await cp(join(stateDir, 'cli-home/logs'), join(testDir, 'cli-logs'), { recursive: true }).catch(() => {});
        await writeFile(join(testDir, 'failure.txt'), String(task.result.errors?.[0]?.message).split('\n')[0]);
        await Promise.allSettled(clients.flatMap((client) => client.pages()).map((page, index) =>
          page.screenshot({ path: join(testDir, `failure-${index}.png`) })));
        await agentTurns().then((turns) => writeFile(join(testDir, 'failure-agent-turns.json'), JSON.stringify(turns, null, 2))).catch(() => {});
      }
      try {
        const computer = join(stateDir, 'cli-home');
        const signIns = (await readdir(computer, { recursive: true }).catch(() => [])).filter((name) => basename(name) === 'access.key');
        const computerSignIns = await Promise.all(signIns.map(async (name) => JSON.parse(await readFile(join(computer, name), 'utf8')) as unknown));
        // Read in every case, so a green one proves too that no sign-in or key gets into it.
        const record = browserRecord.read(computerSignIns, accountKeys);
        if (task.result?.state === 'fail') await writeFile(join(testDir, 'browser-record.txt'), record);
      } finally {
        try {
          await closeRuntime();
        } finally {
          // The Skills cache is read-only.
          await execFileAsync('chmod', ['-R', 'u+w', stateDir]);
          await rm(stateDir, { recursive: true, force: true });
        }
      }
    });

    const released = await prepareReleasedContinuityJourney(version, resolve(root, releasedArchiveDir), stateDir);
    const homePort = await reserveAvailablePort();
    const baseUrl = `http://127.0.0.1:${homePort}`;
    const appPort = withAddress ? await reserveAvailablePort() : homePort;
    const appUrl = `http://127.0.0.1:${appPort}`;
    const dataDir = join(stateDir, 'server-light-data');
    const databaseUrl = provider === 'sqlite' ? '' :
      (provider === 'postgres' || provider === 'mysql') && process.env.DATABASE_URL
        ? prepareDisposableTestDatabase({
          databaseName: basename(stateDir).replaceAll('-', '_'),
          dbProvider: provider,
          sourceDatabaseUrl: process.env.DATABASE_URL,
        })
        : undefined;
    if (databaseUrl === undefined) {
      throw new Error('Run the PostgreSQL or MySQL journey through the disposable extended DB runner');
    }
    const cliHomeDir = join(stateDir, 'cli-home');
    const claudeDir = join(stateDir, 'claude');
    const signedOutCliHomeDir = join(stateDir, 'signed-out-cli-home');
    const workspacePath = join(stateDir, 'workspace');
    await mkdir(workspacePath);
    const daemonEnv = {
      HAPPIER_HOME_DIR: cliHomeDir,
      HAPPIER_SERVER_URL: baseUrl,
      HAPPIER_LOCAL_SERVER_URL: baseUrl,
      HAPPIER_WEBAPP_URL: appUrl,
      HAPPIER_VARIANT: 'stable',
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_DISABLE_AUTO_UPDATE: '1',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_JS_RUNTIME_PATH: process.execPath,
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      CLAUDE_CONFIG_DIR: claudeDir,
      HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'echo-user-text',
      HAPPIER_E2E_FAKE_CLAUDE_LOG: providerLog,
      HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
    };

    const appEnv = { ...process.env, EXPO_PUBLIC_HAPPIER_SERVER_URL: baseUrl };
    const appDir = async (predecessor: boolean) => {
      if (predecessor) return released.app;
      const prepared = process.env.HAPPIER_E2E_CONTINUITY_CURRENT_WEB_DIR;
      return prepared ? resolve(prepared) : await ensureUiWebExportBuilt({ testDir, env: appEnv });
    };

    const startHome = async (phase: 'released' | 'upgrade' | 'restart') => {
      home = await startContinuityHome({
        root, testDir, phase, provider, mode, databaseUrl, dataDir, port: homePort,
        ...(withAddress ? { address: { home: baseUrl, app: appUrl } } : { appDir: await appDir(phase === 'released') }),
        homeDir: phase === 'released' ? released.home : undefined,
      });
      await waitForOkHealth(baseUrl, { timeoutMs: 90_000 });
      const features = await fetchJson<{ capabilities: { server?: { canonicalServerUrl?: string } } }>(`${baseUrl}/v1/features`);
      expect(features.data.capabilities.server?.canonicalServerUrl, `${phase} Home ${withAddress ? 'has' : 'knows no'} address`)
        .toBe(withAddress ? baseUrl : undefined);
    };

    async function startApp(predecessor: boolean) {
      if (!withAddress) return;
      app = await startExistingUiWebExport({ testDir, port: appPort, env: appEnv, distDir: await appDir(predecessor) });
      expect(app.baseUrl).toBe(appUrl);
    }

    async function openClient(label: 'a' | 'b' | 'revoked' | 'friend' | 'public' | 'recovered') {
      const phone = label === 'b' || label === 'revoked';
      // The transcript renders only what fits, so every turn must fit.
      const client = await chromium.launchPersistentContext(join(stateDir, label), {
        ...(phone ? devices['iPhone 13'] : {}), viewport: { width: phone ? 390 : 1440, height: 2_400 }, timezoneId: 'UTC',
      });
      clients.push(client);
      if (label === 'recovered') {
        // A released App takes the Home that serves it as its own on a new device. A development export has to be told.
        await client.addInitScript((serverUrl) => {
          (window as unknown as { __HAPPIER_WEB_RUNTIME_CONFIG__?: unknown }).__HAPPIER_WEB_RUNTIME_CONFIG__ = { serverUrl };
        }, baseUrl);
      }
      const page = client.pages()[0] ?? await client.newPage();
      if (upgraded) {
        browserRecord.watch(client, page, label);
        client.on('response', (response) => {
          const { pathname } = new URL(response.url());
          if (response.request().method() === 'POST' && /^\/v2\/sessions\/[^/]+\/pending$/u.test(pathname)) {
            const { requestedAction } = response.request().postDataJSON() as { requestedAction?: unknown };
            sentMessages.push({ label, answeredAt: new Date(), status: response.status(), requestedAction });
          }
          if (response.status() === 400 && response.request().method() === 'PATCH' && /^\/v2\/sessions\/[^/]+$/u.test(pathname)) refusedSessionWrites.push(`${label} ${pathname}`);
        });
      }
      return page;
    }

    async function closeClient(page: Page) {
      const client = page.context();
      await client.close();
      clients = clients.filter((active) => active !== client);
    }

    async function profileStatus(token: string) {
      const response = await fetch(`${baseUrl}/v1/account/profile`, { headers: { Authorization: `Bearer ${token}` } });
      await response.body?.cancel();
      return response.status;
    }

    async function waitForSignedAccount(page: Page, description: string) {
      await browserExpect.poll(async () => {
        const token = await readBrowserBearerToken(page).catch(() => undefined);
        return token === undefined ? undefined : await profileStatus(token);
      }, { timeout: 60_000, message: description }).toBe(200);
    }

    const transcript = (page: Page) => page.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])');
    const originalPrompt = 'Released continuity original turn';
    // Its own Session: a due schedule starts its Session and would take a waiting message along.
    const scheduleSessionPrompt = 'Released continuity schedule Session';
    // After the first open a computer receives its key and restarts its daemon before it answers. The schedule is due within three minutes.
    async function seeTurn(page: Page, prompt: string, phase: string) {
      const shownPrompt = transcript(page).getByText(prompt, { exact: true });
      // The released App opens on its newest 12 rows and offers the older ones.
      const earlier = page.getByText('Earlier messages', { exact: true });
      if (!upgraded) {
        await browserExpect(shownPrompt.or(earlier).first()).toBeVisible({ timeout: 180_000 });
        await browserExpect(async () => {
          if (!await shownPrompt.isVisible() && await earlier.isVisible()) await earlier.click({ timeout: 2_000 });
          await browserExpect(shownPrompt).toBeVisible({ timeout: 5_000 });
        }, `${phase} reads the prompt`).toPass({ timeout: 60_000 });
      }
      await browserExpect(shownPrompt, `${phase} reads the prompt`).toBeVisible({ timeout: 180_000 });
      await browserExpect(async () => {
        // 0.3 puts its own context before the person's text.
        const turn = (await agentTurns()).find((text) => text.endsWith(prompt));
        if (turn === undefined) throw new Error('The Agent has not received the message');
        const reply = coversSharing && [originalPrompt, scheduleSessionPrompt].includes(prompt) ? /FAKE_TRANSCRIPT_ACTIVITY_FEED_DONE_1/ : fakeClaudeEchoResponseText(turn);
        await browserExpect(transcript(page).getByText(reply, { exact: true })).toBeVisible({ timeout: 2_000 });
      }, `${phase} reads the agent reply`).toPass({ timeout: 180_000 });
    }

    const composer = (page: Page) => page.getByTestId('session-composer-input');

    async function sendUpgraded(page: Page) {
      // Right after the first open a press can come too early. The text then stays and the person presses again.
      await browserExpect(async () => {
        if ((await composer(page).innerText()).trim()) await page.getByTestId('session-composer-send').click({ timeout: 2_000 });
        await browserExpect(composer(page)).toHaveText('', { timeout: 2_000 });
      }, 'upgraded App accepts the message').toPass({ timeout: 60_000 });
    }

    // By default, in 0.2 too, a message that waited while its computer was away goes out by itself or once the person presses Resume.
    async function seeWaitingTurn(page: Page, prompt: string, phase: string) {
      const delivered = transcript(page).getByText(prompt, { exact: true });
      const byItself = await browserExpect(delivered).toBeVisible({ timeout: 60_000 }).then(() => true, () => false);
      await appendFile(join(testDir, 'waiting-messages.txt'), `${phase}: ${byItself ? 'by itself' : 'after Resume'}\n`);
      if (!byItself) {
        const resume = page.getByRole('button', { name: 'Resume', exact: true }).last();
        await browserExpect(resume.or(delivered).first(), `${phase} offers Resume for its waiting message`).toBeVisible();
        await browserExpect(async () => {
          if (await resume.isVisible()) await resume.click({ timeout: 2_000 });
          await browserExpect(delivered).toBeVisible({ timeout: 20_000 });
        }, `${phase} delivers its waiting message after Resume`).toPass({ timeout: 120_000 });
      }
      await seeTurn(page, prompt, phase);
    }

    const unencryptedQuestion = (page: Page) => page.getByTestId('home-admission-keep-keys');

    async function openUpgradedClient(page: Page, label: string) {
      await page.goto(sessionUrl);
      if (mode === 'plain' && page === primary) {
        await unencryptedQuestion(page).click({ timeout: 60_000 });
      }
      await seeTurn(page, originalPrompt, label);
    }

    async function joinSecondClient(primary: Page, peer: Page) {
      await primary.goto(`${appUrl}/settings/add-phone`);
      const pairing = primary.getByTestId('add-phone-pairing-link');
      await pairing.waitFor({ timeout: 60_000 });
      const link = await pairing.evaluate((element) => element.textContent?.match(/happier:\/\/[^\s]+/u)?.[0]);
      if (!link) throw new Error('The released App did not produce a pairing link');
      await peer.goto(`${appUrl}/restore`);
      await peer.getByTestId('restore-enter-pairing-link').click({ timeout: 60_000 });
      await peer.getByTestId('web-prompt-input').fill(link);
      await peer.getByTestId('web-prompt-confirm').click();
      await primary.getByTestId('add-phone-approve').click({ timeout: 60_000 });
      await waitForSignedAccount(peer, 'paired App signs in to the local Home');
    }

    await startHome('released');
    await startApp(true);
    let primary = await openClient('a');
    let peer = await openClient('b');
    await primary.goto(appUrl, { waitUntil: 'domcontentloaded' });
    await createAccountAndReachConnectMachineState({
      page: primary,
      waitForSignedAccount: () => waitForSignedAccount(primary, 'released App signs in to the local Home'),
    });
    const accountMode = await fetch(`${baseUrl}/v1/account/encryption`, {
      headers: { Authorization: `Bearer ${await readBrowserBearerToken(primary)}` },
    });
    expect(accountMode.status).toBe(200);
    expect((await accountMode.json()).mode, 'released Home creates an Account in the selected mode').toBe(mode);

    let previousSignIn: string | undefined;
    let retainedSignIn: string | undefined;
    const cli = join(released.cli, 'happier');
    const computer = (homeDir: string, env = daemonEnv) => ({
      page: primary,
      testDir,
      cliHomeDir: homeDir,
      serverUrl: baseUrl,
      uiBaseUrl: appUrl,
      cliLaunchSpec: { command: cli, args: [], cwd: workspacePath },
      createAccount: false,
      requireMachineControlReady: false,
      variant: 'stable' as const,
      extraEnv: { ...env, HAPPIER_HOME_DIR: homeDir },
    });
    if (version === '0.2.29') {
      // Its own log folder: the next sign-in would otherwise find this one's link in the log.
      await authenticateTerminal({ ...computer(signedOutCliHomeDir), testDir: join(testDir, 'signed-out-computer') });
      const revoked = await openClient('revoked');
      await joinSecondClient(primary, revoked);
      previousSignIn = await readBrowserBearerToken(revoked);
      expect(await profileStatus(previousSignIn), 'paired device is signed in before the account action').toBe(200);
      await closeClient(revoked);
      await primary.goto(`${appUrl}/settings/account`);
      await primary.getByTestId('settings-account-sign-out-everywhere').click();
      const confirmation = primary.waitForResponse((response) =>
        new URL(response.url()).pathname === '/v1/auth/sign-out-everywhere' && response.request().method() === 'POST'
      );
      await primary.getByTestId('web-modal-confirm').click();
      expect((await confirmation).status()).toBe(200);
      await primary.getByTestId('web-modal-button-0').click();
      retainedSignIn = await readBrowserBearerToken(primary);
      expect(await profileStatus(previousSignIn), 'released Home refuses the previous sign-in').toBe(401);
      expect(await profileStatus(retainedSignIn), 'released Home accepts the retained sign-in').toBe(200);
    }

    const computerSignInFile = async () => {
      const names = (await readdir(cliHomeDir, { recursive: true })).filter((name) => basename(name) === 'access.key');
      if (names.length !== 1) throw new Error(`The computer has ${names.length} sign-in files instead of one`);
      return join(cliHomeDir, names[0]);
    };
    daemon = await authenticateAndStartDaemon(computer(cliHomeDir,
      coversSharing ? { ...daemonEnv, HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'transcript-activity-feed' } : daemonEnv));
    const runReleasedCli = async (args: string[]) => {
      try {
        const result = await execFileAsync(cli, args, {
          cwd: workspacePath,
          env: { ...process.env, ...daemonEnv, CI: '1' },
        });
        return JSON.parse(result.stdout);
      } catch {
        throw new Error(`The released CLI did not return JSON for ${args.slice(0, 2).join(' ')}`);
      }
    };
    const inventory = await runReleasedCli(['machine', 'list', '--json']);
    expect(inventory).toMatchObject({
      ok: true, kind: 'machine_list', data: { machines: [{ id: expect.any(String) }] },
    });
    const originalMachineId: string = inventory.data.machines[0].id;
    const directPrompt = 'Released continuity direct turn';
    const releasedPrompts = [originalPrompt, ...(coversDirect ? [directPrompt] : []), scheduleSessionPrompt];
    const waitingPrompt = 'Released continuity waiting turn';
    const draft = 'Released continuity unsent draft';
    const nextPrompt = 'Released continuity upgraded turn';
    const scheduledPrompt = 'Released continuity scheduled turn';
    const creation = await runReleasedCli(
      ['session', 'create', '--machine-id', originalMachineId, '--path', workspacePath, '--agent', 'claude', '--prompt', originalPrompt, '--json'],
    );
    expect(creation).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: expect.any(String) } } });
    const sessionId: string = creation.data.session.id;
    const sessionUrl = `${appUrl}/session/${sessionId}`;
    await primary.goto(sessionUrl);
    await seeTurn(primary, originalPrompt, 'released A');
    await joinSecondClient(primary, peer);
    await peer.goto(sessionUrl);
    await seeTurn(peer, originalPrompt, 'released B');
    let publicLink: string | undefined;
    if (coversSharing) {
      const friend = await openClient('friend');
      publicLink = await shareReleasedSession(primary, friend, {
        appUrl, baseUrl, sessionUrl, waitForSignedAccount, seeOriginalTurn: (page) => seeTurn(page, originalPrompt, 'released friend'),
      });
      await closeClient(friend);
    }
    let direct: { linkedId: string; ownId: string } | undefined;
    if (coversDirect) {
      const own = await runReleasedCli(['session', 'create', '--machine-id', originalMachineId, '--path', workspacePath, '--agent', 'claude',
        '--transcript-storage', 'direct', '--prompt', directPrompt, '--json']);
      expect(own).toMatchObject({ ok: true, data: { session: { id: expect.any(String) } } });
      direct = { linkedId: await openOutsideConversation(primary, { appUrl, claudeDir, workspacePath }), ownId: own.data.session.id };
      await primary.goto(`${appUrl}/session/${direct.ownId}`);
      await seeTurn(primary, directPrompt, 'released A');
    }
    const scheduleCreation = await runReleasedCli(
      ['session', 'create', '--machine-id', originalMachineId, '--path', workspacePath, '--agent', 'claude', '--prompt', scheduleSessionPrompt, '--json'],
    );
    expect(scheduleCreation).toMatchObject({ ok: true, data: { session: { id: expect.any(String) } } });
    const scheduleUrl = `${appUrl}/session/${scheduleCreation.data.session.id}`;
    await primary.goto(scheduleUrl);
    await seeTurn(primary, scheduleSessionPrompt, 'released A');
    await primary.goto(`${scheduleUrl}/automations/new`);
    await primary.getByTestId('session-composer-input').fill(scheduledPrompt);
    await primary.getByTestId('new-session-automation-chip').click();
    await primary.getByTestId('automation-sentence-schedule-trigger').click();
    await primary.getByTestId('automation-schedule-use-cron').click();
    // Schedule one imminent UTC occurrence so a legitimate recurrence cannot obscure the replay.
    const due = new Date(Date.now() + 3 * 60_000);
    due.setUTCSeconds(0, 0);
    const cron = `${due.getUTCMinutes()} ${due.getUTCHours()} ${due.getUTCDate()} ${due.getUTCMonth() + 1} *`;
    await primary.getByTestId('automation-cron-expression-input').fill(cron);
    await primary.getByTestId('automation-sentence-schedule-trigger').click();
    await primary.getByTestId('new-session-automation-chip').click();
    await primary.getByRole('button', { name: 'Create automation', exact: true }).click();
    await primary.waitForURL(`${scheduleUrl}/automations`);
    await closeClient(peer);
    await primary.goto(sessionUrl);
    await daemon.stop();
    await composer(primary).fill(waitingPrompt);
    await primary.getByTestId('session-composer-send').click();
    await browserExpect(primary.getByTestId(/^pendingMessages\.message:/).filter({ hasText: waitingPrompt }), 'released A shows its waiting message').toBeVisible({ timeout: 60_000 });
    await browserExpect(composer(primary)).toHaveValue('');
    await browserExpect(async () => {
      // The same text again would be no change, and the released App would never save it.
      await composer(primary).fill('');
      // The first answer can belong to the emptied composer.
      const savedDraft = primary.waitForResponse((response) =>
        new URL(response.url()).pathname === '/v1/account/session-drafts/mutate' && response.request().method() === 'POST', { timeout: 10_000 });
      await composer(primary).fill(draft);
      expect((await (await savedDraft).json()).status, 'released Home stores the draft').toBe('updated');
      await primary.reload();
      await browserExpect(composer(primary)).toHaveValue(draft, { timeout: 10_000 });
    }, 'released A reopens its saved draft').toPass({ timeout: 120_000 });

    const ownerSignIn = await readBrowserBearerToken(primary);
    const accountKey = await readBrowserAccountKey(primary);
    const recoveryKey = accountKey && formatRecoveryKey(decodeBase64(accountKey, 'base64url'));
    if (accountKey && recoveryKey) accountKeys.push(accountKey, recoveryKey);
    const storedMessages = async (id = sessionId) => {
      const page = await fetchJson<{ messages: { id: string; seq: number; content: unknown }[] }>(`${baseUrl}/v1/sessions/${id}/messages?limit=100`, {
        headers: { Authorization: `Bearer ${ownerSignIn}` },
      });
      expect(page.status).toBe(200);
      return page.data.messages.map(({ id, seq, content }) => ({ id, seq, content })).sort((a, b) => a.seq - b.seq);
    };
    const releasedMessages = await storedMessages();
    expect(releasedMessages.length, 'released Home stores the first turn').toBeGreaterThan(1);
    const releasedDirectMessages = direct ? await storedMessages(direct.ownId) : [];
    if (direct) {
      expect(releasedDirectMessages.length, 'released Home stores its own Direct Session').toBeGreaterThan(1);
      expect(await storedMessages(direct.linkedId), 'released Home never received the outside conversation').toEqual([]);
    }

    await closeRuntime();
    expect(await agentTurns(), 'the released Agent answered only the first turns').toEqual(releasedPrompts);

    await startHome('upgrade');
    if (previousSignIn && retainedSignIn) {
      expect({
        previous: await profileStatus(previousSignIn),
        retained: await profileStatus(retainedSignIn),
      }, 'upgraded Home preserves both sign-in outcomes').toEqual({ previous: 401, retained: 200 });
    }
    // Before any computer runs: a resumed Agent copies its own history back and would hide a loss.
    const upgradedMessages = await storedMessages();
    expect(releasedMessages.filter((old) => upgradedMessages.some((message) => isDeepStrictEqual(old, message))).map(({ seq }) => seq),
      'upgraded Home keeps every old message unchanged').toEqual(releasedMessages.map(({ seq }) => seq));
    if (direct) expect(await storedMessages(direct.ownId), 'upgraded Home keeps the Direct Session unchanged').toEqual(releasedDirectMessages);
    expect(await runCurrentCli(['auth', 'status', '--json'], daemonEnv), 'upgraded computer is signed in before starting its daemon')
      .toMatchObject({ exitCode: 0, ok: true, data: { authenticated: true, daemonRunning: false } });
    if (previousSignIn) {
      expect(await runCurrentCli(['auth', 'status', '--json'], { ...daemonEnv, HAPPIER_HOME_DIR: signedOutCliHomeDir }),
        'upgraded Home preserves the sign-in state of the other computer').toMatchObject({ exitCode: 1, ok: false, error: { code: 'not_authenticated' } });
    }
    const startUpgradedDaemon = async ({ requireMachineControlReady = false } = {}) => await startTestDaemon({
      testDir,
      happyHomeDir: cliHomeDir,
      // On a person's computer an Agent that ended is started again; the test setup switches that off by default.
      env: { ...process.env, ...daemonEnv, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '1' },
      // The first App open delivers the Account key. Keep the daemon's own successor alive.
      requireMachineControlReady,
      cleanupDescendantsOnExit: false,
    });
    daemon = await startUpgradedDaemon();
    upgraded = true;
    await startApp(false);
    if (previousSignIn) {
      const signedOut = await openClient('revoked');
      await signedOut.goto(appUrl);
      await browserExpect(signedOut.getByTestId('home-admission-restore'), 'upgraded App asks the signed-out device to sign in').toBeVisible({ timeout: 60_000 });
      await closeClient(signedOut);
    }
    primary = await openClient('a');
    peer = await openClient('b');
    // The first device's answer is kept with the Account, so the second one isn't asked.
    await openUpgradedClient(primary, 'upgraded A');
    await openUpgradedClient(peer, 'upgraded B');
    await browserExpect(unencryptedQuestion(peer), "upgraded B isn't asked again").toHaveCount(0);
    for (const [page, label] of [[primary, 'A'], [peer, 'B']] as const) {
      await browserExpect(composer(page), `upgraded ${label} reopens the saved draft`).toHaveText(draft, { timeout: 60_000 });
    }
    if (mode === 'e2ee') {
      for (const [page, label] of [[primary, 'A'], [peer, 'B']] as const) {
        await browserExpect.poll(async () => isCurrentSignIn(await readBrowserBearerToken(page)),
          { timeout: 60_000, message: `upgraded ${label} replaces its released sign-in` }).toBe(true);
      }
      await browserExpect.poll(async () => {
        const saved = JSON.parse(await readFile(await computerSignInFile(), 'utf8')) as {
          token: string; secret?: string; rotatedContent?: unknown; encryption?: { contentRoot?: string };
        };
        return { currentSignIn: isCurrentSignIn(saved.token), hasAccountKey: Boolean(saved.secret ?? saved.rotatedContent ?? saved.encryption?.contentRoot) };
      }, { timeout: 180_000, message: 'upgraded computer receives a current sign-in and the Account key' }).toEqual({ currentSignIn: true, hasAccountKey: true });
    }
    // Before anything else is sent to this Session, because that would start it.
    await seeWaitingTurn(primary, waitingPrompt, 'upgraded A');
    await sendUpgraded(primary);
    await seeTurn(primary, draft, 'upgraded A');
    for (const [page, label] of [[primary, 'A'], [peer, 'B']] as const) {
      await page.goto(scheduleUrl);
      await seeTurn(page, scheduledPrompt, `scheduled ${label}`);
      await page.goto(sessionUrl);
      await seeTurn(page, draft, `upgraded ${label}`);
    }
    let peerNavigations = 0;
    peer.on('framenavigated', (frame) => {
      if (frame === peer.mainFrame()) peerNavigations++;
    });
    await composer(primary).fill(nextPrompt);
    await sendUpgraded(primary);
    // Keep B on this navigation so an explicit reload cannot hide a delivery failure.
    await seeTurn(peer, nextPrompt, 'upgraded B without reload');
    expect(peerNavigations).toBe(0);
    expect(await waitForDaemonMachineId({ cliHomeDir }), 'upgraded daemon retains the Machine').toBe(originalMachineId);
    await closeRuntime({ keepDaemon: true });

    await startHome('restart');
    await startApp(false);
    primary = await openClient('a');
    peer = await openClient('b');
    await Promise.all([primary.goto(sessionUrl), peer.goto(sessionUrl)]);
    const prompts = [originalPrompt, waitingPrompt, draft, nextPrompt];
    for (const [page, label] of [[primary, 'restarted A'], [peer, 'restarted B']] as const) {
      for (const prompt of prompts) {
        await seeTurn(page, prompt, label);
        await browserExpect(transcript(page).getByText(prompt, { exact: true }), `${label} reads each prompt once`).toHaveCount(1);
      }
      await browserExpect(unencryptedQuestion(page), `${label} isn't asked again`).toHaveCount(0);
    }
    await primary.goto(scheduleUrl);
    for (const prompt of [scheduleSessionPrompt, scheduledPrompt]) {
      await seeTurn(primary, prompt, 'restarted A');
      await browserExpect(transcript(primary).getByText(prompt, { exact: true }), 'restarted A reads each scheduled prompt once').toHaveCount(1);
    }
    await primary.goto(sessionUrl);
    const turns = (await agentTurns()).filter((text) => text !== directPrompt);
    const agentPrompts = [...prompts, scheduleSessionPrompt, scheduledPrompt];
    expect(agentPrompts.map((prompt) => turns.filter((text) => text.endsWith(prompt)).length), 'the Agent received each message once')
      .toEqual(agentPrompts.map(() => 1));
    expect(turns).toHaveLength(agentPrompts.length);
    const schedules = await fetchJson<{ automations: { enabled: boolean; triggers: { enabled: boolean; nextRunAt: number | null }[] }[] }>(`${baseUrl}/v3/automations`, {
      headers: { Authorization: `Bearer ${await readBrowserBearerToken(primary)}` },
    });
    expect(schedules.data.automations, 'the schedule goes on after its first run').toMatchObject([{ enabled: true, triggers: [{ enabled: true }] }]);
    expect(schedules.data.automations[0].triggers[0].nextRunAt).toBeGreaterThan(due.getTime());
    if (direct) {
      await primary.goto(`${appUrl}/session/${direct.ownId}`);
      await seeTurn(primary, directPrompt, 'upgraded A');
      await independently(async () => {
        const nextDirectPrompt = 'Released continuity upgraded direct turn';
        await composer(primary).fill(nextDirectPrompt);
        await sendUpgraded(primary);
        await seeTurn(primary, nextDirectPrompt, 'upgraded A in its own Direct Session');
      });
      await primary.goto(`${appUrl}/session/${direct.linkedId}`);
      await browserExpect(primary.getByText(outsideReply, { exact: true }).first(), 'upgraded A opens the outside conversation from its computer').toBeVisible({ timeout: 60_000 });
      expect(await storedMessages(direct.linkedId), 'opening the outside conversation uploads none of it').toEqual([]);
    }
    if (publicLink) {
      const friend = await openClient('friend');
      await friend.goto(appUrl);
      await friend.getByTestId('navigation-sidebar').locator(`button[data-testid^="session-list-item-"][data-testid*="${sessionId}"]`).click({ timeout: 60_000 });
      await seeTurn(friend, originalPrompt, 'upgraded friend');
    }
    expect(refusedSessionWrites, 'upgraded Home accepts every Session write of its App').toEqual([]);
    if (coversLaterMessages) {
      const laterPrompts: string[] = [];
      const queueMessage = async (text: string) => {
        laterPrompts.push(text);
        await composer(primary).fill(text);
        await sendUpgraded(primary);
      };
      const sendAndSee = async (text: string, phase: string) => {
        await queueMessage(text);
        await seeTurn(primary, text, phase);
      };
      await independently(async () => {
        if (!recoveryKey) throw new Error('The released App kept no recovery key');
        const recovered = await openClient('recovered');
        await recovered.goto(`${appUrl}/restore/manual`);
        await recovered.getByTestId('restore-manual-secret-input').fill(recoveryKey, { timeout: 60_000 });
        await recovered.getByTestId('restore-manual-submit').click();
        await waitForSignedAccount(recovered, 'a new device signs in with the released recovery key');
        await recovered.goto(sessionUrl);
        await seeTurn(recovered, originalPrompt, 'new device with the recovery key');
        await closeClient(recovered);
      });
      // A person's restart leaves the Agent processes running; switching the computer off ends them too.
      const restartComputer = async (agents: 'keep running' | 'end', whileAway: (start: () => Promise<void>) => Promise<void>) => {
        const before = (await readDaemonState(cliHomeDir))?.pid;
        const agentsBefore = await runningAgentPids(cliHomeDir);
        if (!before || !isRunning(before)) throw new Error('No computer runs that could be restarted');
        if (agents === 'end') await daemon?.stop();
        else {
          expect(agentsBefore, 'an Agent runs before the computer restarts').not.toEqual([]);
          expect(await runCurrentCli(['daemon', 'stop', '--json'], daemonEnv), 'the person stops the computer').toMatchObject({ exitCode: 0, ok: true, status: 'stopped' });
        }
        const agentsExpected = agents === 'end' ? [] : agentsBefore;
        await browserExpect.poll(() => ({ computer: isRunning(before), agents: agentsBefore.filter(isRunning) }),
          { timeout: 15_000, message: 'the stopped computer is gone' }).toEqual({ computer: false, agents: agentsExpected });
        await whileAway(async () => {
          daemon = await startUpgradedDaemon({ requireMachineControlReady: true });
        });
        const after = (await readDaemonState(cliHomeDir))?.pid;
        expect(after, 'another process runs the computer').not.toBe(before);
        expect({ computer: after !== undefined && isRunning(after), agents: agentsExpected.filter(isRunning) }, 'the restarted computer kept its Agents')
          .toEqual({ computer: true, agents: agentsExpected });
      };
      await independently(async () => {
        await restartComputer('keep running', async (start) => await start());
        await sendAndSee('Released continuity turn after a computer restart', 'sent from the App once the restarted computer is online');
      });
      await independently(async () => {
        const early = 'Released continuity turn while the computer starts';
        await restartComputer('keep running', async (start) => {
          const starting = start();
          try {
            await queueMessage(early);
          } finally {
            await starting;
          }
        });
        await seeTurn(primary, early, 'sent from the App just before the restarted computer is online');
      });
      // 0.2 and 0.3 let a message for a computer that was off wait for Resume by default.
      const sendWhileSwitchedOff = async (text: string) => await restartComputer('end', async (start) => {
        await queueMessage(text);
        await start();
      });
      await independently(async () => {
        const waiting = 'Released continuity turn while the computer is off';
        await sendWhileSwitchedOff(waiting);
        await seeWaitingTurn(primary, waiting, 'after the computer was off');
      });
      await independently(async () => {
        const [first, second] = ['Released continuity first of two turns', 'Released continuity second of two turns'];
        await sendWhileSwitchedOff(first);
        await queueMessage(second);
        for (const text of [first, second]) await seeTurn(primary, text, 'after the computer was off');
        expect((await agentTurns()).flatMap((text) => [first, second].filter((prompt) => text.endsWith(prompt))),
          'the Agent receives a waiting message before a later one').toEqual([first, second]);
      });
      // Last: a message that stays blocked holds back every later one of its Session.
      await independently(async () => {
        await sendAndSee('Released continuity turn before Stop', 'before Stop');
        expect(await runCurrentCli(['session', 'stop', sessionId, '--json'], daemonEnv), 'the person stops the old Session').toMatchObject({ exitCode: 0, ok: true });
        const afterStop = 'Released continuity turn after Stop';
        laterPrompts.push(afterStop);
        expect(await runCurrentCli(['session', 'send', sessionId, afterStop, '--json'], daemonEnv), 'a terminal on the paired computer sends a message').toMatchObject({ ok: true });
        await seeTurn(primary, afterStop, 'sent from a terminal after Stop');
      });
      await independently(async () => {
        const all = [...agentPrompts, ...laterPrompts];
        const received = await agentTurns();
        expect(all.map((prompt) => [prompt, received.filter((text) => text.endsWith(prompt)).length]), 'no restart gives the Agent a message twice')
          .toEqual(all.map((prompt) => [prompt, 1]));
      });
    }
    if (coversRenewal) {
      await independently(async () => {
        const before = await readBrowserBearerToken(primary);
        const { exp } = signInClaims(before);
        if (typeof exp !== 'number') throw new Error('The upgraded App holds a sign-in without an end');
        // The end is part of the signed token, so only this browser's clock moves: four minutes before it.
        await primary.clock.install({ time: new Date(exp * 1000 - 4 * 60_000) });
        await primary.goto(sessionUrl);
        await primary.clock.resume();
        await browserExpect.poll(async () => {
          const after = await readBrowserBearerToken(primary);
          return { renewed: after !== before, status: await profileStatus(after) };
        }, { timeout: 60_000, message: 'upgraded App renews a sign-in close to its end' }).toEqual({ renewed: true, status: 200 });
      });
    }
    // Last, because nothing else depends on it: a viewer without an Account.
    if (publicLink) {
      const viewer = await openClient('public');
      await viewer.goto(publicLink);
      const notice = viewer.getByText('Public link (read-only)', { exact: true });
      const consent = viewer.getByText('Accept and view', { exact: true });
      await browserExpect(notice.or(consent), 'old public link answers a viewer without an Account').toBeVisible({ timeout: 60_000 });
      if (await consent.isVisible()) await consent.click();
      await browserExpect(notice).toBeVisible();
      for (const text of [originalPrompt, /FAKE_TRANSCRIPT_ACTIVITY_FEED_DONE_1/, /^(?:src\/)?demo\.ts$/]) {
        await browserExpect(viewer.getByText(text, { exact: true }).first(), `old public link shows ${text}`).toBeVisible({ timeout: 60_000 });
      }
    }
    if (independentFailures.length === 1) throw independentFailures[0];
    if (independentFailures.length) {
      throw new AggregateError(independentFailures, independentFailures.map((error) => String((error as Error).message).split('\n')[0]).join('; '));
    }
  },
);

function signInClaims(token: string) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp?: number; provenance?: unknown };
}

/** 0.3 states where a sign-in comes from; a released one doesn't. */
const isCurrentSignIn = (token: string) => signInClaims(token).provenance !== undefined;

/** The Account's key as the released App keeps it; a person of 0.2 wrote it down as the recovery key. */
async function readBrowserAccountKey(page: Page) {
  const secret = await page.evaluate(() => Object.entries({ ...localStorage })
    .filter(([key]) => key === 'auth_credentials' || key.startsWith('auth_credentials__srv_'))
    .map(([, raw]) => (JSON.parse(raw as string) as { secret?: unknown }).secret)
    .find((value) => typeof value === 'string' && value !== ''));
  return typeof secret === 'string' ? secret : undefined;
}

const outsideReply = 'Outside conversation answer';

/** A conversation the person had with Claude itself and only opened in 0.2: its text stays on the computer. */
async function openOutsideConversation(page: Page, { appUrl, claudeDir, workspacePath }: { appUrl: string; claudeDir: string; workspacePath: string }) {
  const id = 'outside-conversation';
  const projectDir = join(claudeDir, 'projects', 'outside');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, `${id}.jsonl`), [
    { type: 'user', uuid: 'outside-u1', cwd: workspacePath, message: { content: 'Outside conversation question' } },
    { type: 'assistant', uuid: 'outside-a1', cwd: workspacePath, message: { model: 'claude-test', content: [{ type: 'text', text: outsideReply }] } },
  ].map((line) => `${JSON.stringify(line)}\n`).join(''));
  await page.goto(`${appUrl}/direct/browse`);
  await page.getByTestId('direct-session-provider-picker-trigger').click({ timeout: 60_000 });
  await page.getByTestId('dropdown-option-claude').click();
  await page.getByTestId(`direct-session-candidate:${id}`).click({ timeout: 60_000 });
  await page.waitForURL(/\/session\/[^/]+$/u, { timeout: 60_000 });
  await browserExpect(page.getByText(outsideReply, { exact: true }).first(), 'released A opens the outside conversation').toBeVisible({ timeout: 60_000 });
  return decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)!);
}

async function shareReleasedSession(owner: Page, friend: Page, params: {
  appUrl: string;
  baseUrl: string;
  sessionUrl: string;
  waitForSignedAccount: (page: Page, description: string) => Promise<void>;
  seeOriginalTurn: (page: Page) => Promise<void>;
}) {
  const { appUrl, baseUrl, sessionUrl, waitForSignedAccount, seeOriginalTurn } = params;
  await friend.goto(appUrl);
  await createAccountAndReachConnectMachineState({
    page: friend,
    waitForSignedAccount: () => waitForSignedAccount(friend, 'released friend creates a separate Account'),
  });
  const friendName = 'continuityfriend';
  async function nameAccount(page: Page, username: string) {
    const headers = { Authorization: `Bearer ${await readBrowserBearerToken(page)}`, 'Content-Type': 'application/json' };
    const named = await fetchJson<unknown>(`${baseUrl}/v1/account/username`, { method: 'POST', headers, body: JSON.stringify({ username }) });
    expect(named.status, 'released Home sets the Account username').toBe(200);
    const profile = await fetchJson<{ id: string }>(`${baseUrl}/v1/account/profile`, { headers });
    expect(profile.status).toBe(200);
    return { headers, id: profile.data.id };
  }
  const sender = await nameAccount(owner, 'continuityowner');
  const recipient = await nameAccount(friend, friendName);
  expect(recipient.id).not.toBe(sender.id);
  for (const [account, peer] of [[sender, recipient], [recipient, sender]]) {
    const relationship = await fetchJson<unknown>(`${baseUrl}/v1/friends/add`, {
      method: 'POST', headers: account.headers, body: JSON.stringify({ uid: peer.id }),
    });
    expect(relationship.status, 'released Home accepts the friend action').toBe(200);
  }

  await owner.goto(`${sessionUrl}/sharing`);
  await owner.getByText('Share with a friend', { exact: true }).click();
  const friends = owner.getByTestId('friend-selector-modal');
  await friends.getByText(`@${friendName}`, { exact: true }).click();
  await friends.getByRole('button', { name: 'Share with a friend', exact: true }).click();
  await browserExpect(owner.getByText(friendName, { exact: true })).toBeVisible();
  await friend.goto(sessionUrl);
  await seeOriginalTurn(friend);
  await owner.getByText('Create public link', { exact: true }).click();
  const publicDialog = owner.getByRole('dialog');
  await publicDialog.getByRole('button', { name: 'Create public link', exact: true }).click();
  const link = publicDialog.getByText(/https?:\/\/[^\s]+\/share\/[0-9a-f]+/iu).first();
  const url = (await link.innerText()).match(/https?:\/\/[^\s]+\/share\/[0-9a-f]+/iu)?.[0];
  if (!url || new URL(url).origin !== appUrl) throw new Error('The released App did not produce a public link on the local Home');
  return url;
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The Session processes the computer noted down and that still run. */
async function runningAgentPids(cliHomeDir: string) {
  const folder = join(cliHomeDir, 'tmp/daemon-sessions');
  const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith('.json'));
  // A note can disappear between the two reads.
  const notes = await Promise.all(names.map(async (name) => JSON.parse(await readFile(join(folder, name), 'utf8').catch(() => '{}')) as { pid?: number }));
  return [...new Set(notes.flatMap(({ pid }) => pid ?? []))].filter(isRunning).sort((a, b) => a - b);
}

function databaseCounts(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
    return {
      accounts: count('Account'),
      machines: count('Machine'),
      sessions: count('Session'),
      messages: count('SessionMessage'),
      migrations: count('_prisma_migrations'),
    };
  } finally {
    db.close();
  }
}

/** What the Home knows about messages that still wait, without their content. */
function waitingMessageStates(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(`SELECT "status", "deliveryState", "deliveryBlockedReason", "deliveryFailure", "providerAction", "requestedAction", "position", "createdAt", "updatedAt"
      FROM "SessionPendingMessage" ORDER BY "position"`).all();
  } finally {
    db.close();
  }
}

async function runCurrentCli(args: string[], env: Record<string, string>) {
  const { code, stdout } = await execFileAsync(process.execPath, [join(root, 'apps/cli/src/index.ts'), ...args], {
    cwd: root, env: withWorkspaceSourceRuntime({ ...process.env, ...env }, root), timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  }).then(({ stdout }) => ({ code: 0, stdout }), (error: { code?: string | number; stdout?: string }) => ({ code: error.code, stdout: error.stdout ?? '' }));
  try {
    return { exitCode: code, ...JSON.parse(stdout) as Record<string, unknown> };
  } catch {
    // Do not include process output in failure diagnostics.
    throw new Error(`The upgraded CLI did not return JSON for ${args.slice(0, 2).join(' ')}`);
  }
}

async function refusedCli(cliHome: string, baseUrl: string, args: string[]) {
  const file = join(cliHome, 'servers/cloud/access.key');
  const before = await readFile(file);
  const result = await runCurrentCli(args, {
    HAPPIER_HOME_DIR: cliHome,
    HAPPIER_ACTIVE_SERVER_ID: 'cloud',
    HAPPIER_SERVER_URL: baseUrl,
    HAPPIER_LOCAL_SERVER_URL: baseUrl,
    HAPPIER_WEBAPP_URL: baseUrl,
    HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
    HAPPIER_DISABLE_AUTO_UPDATE: '1',
  });
  expect((await readFile(file)).equals(before), 'a refused CLI leaves its sign-in file alone').toBe(true);
  return result;
}

// Account-only credentials exercise the explicit recovery and refusal path.
it.skipIf(provider !== 'sqlite')('recovers an Account-only credential without accepting it as a paired terminal', async ({ onTestFinished }) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'happier-account-only-continuity-'));
  const testDir = run.testDir('account-only-continuity');
  let home: SpawnedProcess | undefined;
  onTestFinished(async () => {
    try {
      await home?.stop();
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  const archivePath = join(root, 'packages/tests/fixtures/continuity-0.2/home-and-client.tar.gz');
  const archiveSha256 = '287001864115c82c8dd3ba6caaf3ba722d23390db31ceaa666b7f9b8403a1d4c';
  const legacySession = ['cmulcrx760002f8hdx67wcq6r', 'historical legacy-secret message'] as const;
  expect(createHash('sha256').update(await readFile(archivePath)).digest('hex')).toBe(archiveSha256);
  await tar.x({ file: archivePath, cwd: stateDir, strict: true });

  const dataDir = join(stateDir, 'server-02');
  const dbPath = join(dataDir, 'happier-server-light.sqlite');
  const { migrations, ...expectedCounts } = databaseCounts(dbPath);
  const port = await reserveAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  home = await startContinuityHome({
    root, testDir, phase: 'upgrade', provider: 'sqlite', databaseUrl: '', dataDir, port,
  });
  await waitForOkHealth(baseUrl, { timeoutMs: 90_000 });
  const { migrations: migrated, ...actualCounts } = databaseCounts(dbPath);
  expect(actualCounts).toEqual(expectedCounts);
  expect(migrated).toBeGreaterThan(migrations);

  const legacyHome = join(stateDir, 'client-02-legacy');
  const legacyFile = join(legacyHome, 'servers/cloud/access.key');
  const legacy = JSON.parse(await readFile(legacyFile, 'utf8')) as { token: string; secret: string };
  const currentness = await fetch(`${baseUrl}/v1/account/encryption/currentness`, {
    headers: { Authorization: `Bearer ${legacy.token}` },
  });
  expect(await currentness.json()).toMatchObject({
    error: 'migration-required',
    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
  });

  // This archive has an Account-only sign-in and no paired installation.
  // Use its own profile, never a different Account's saved Machine mapping.
  const status = await refusedCli(legacyHome, baseUrl, ['auth', 'status', '--json']);
  expect(status).toMatchObject({
    exitCode: 1, ok: false, kind: 'auth_status',
    error: { code: 'not_authenticated', reason: 'cli_relogin_required' },
  });

  const { recoverHistoricalAccountAndOpenSession } = await import('@happier-tests/ui-historical-account-recovery');
  const recoverySecret = decodeBase64(legacy.secret, 'base64url');
  try {
    const recovered = await recoverHistoricalAccountAndOpenSession({
      endpointUrl: baseUrl, previousToken: legacy.token, recoverySecret, sessionId: legacySession[0],
    });
    expect(recovered).toMatchObject({
      mode: 'e2ee', enrolledBefore: false, enrolledAfter: true,
      messages: [{ content: { content: { type: 'text', text: legacySession[1] } } }],
    });
    expect(databaseCounts(dbPath)).toMatchObject({ accounts: 3, sessions: 7, messages: 7 });
  } finally {
    recoverySecret.fill(0);
  }

  const cliHome = join(stateDir, 'client-home');
  await mkdir(join(cliHome, 'servers/cloud'), { recursive: true });
  await cp(join(stateDir, 'client-02-data/servers/cloud/access.key'), join(cliHome, 'servers/cloud/access.key'));
  const savedState = JSON.parse(await readFile(join(stateDir, 'client-02-data/settings.json'), 'utf8')) as {
    activeServerId: string;
    servers: { cloud: { id: string; name: string; serverUrl: string; webappUrl: string } };
  };
  expect(savedState.activeServerId).toBe('cloud');
  expect(savedState.servers.cloud).toMatchObject({ id: 'cloud', name: 'Happier Cloud', serverUrl: 'http://127.0.0.1:39357' });
  // Retarget only the copied test profile to the ephemeral loopback port.
  await writeFile(join(cliHome, 'settings.json'), JSON.stringify({
    ...savedState,
    servers: { ...savedState.servers, cloud: { ...savedState.servers.cloud, serverUrl: baseUrl, webappUrl: baseUrl } },
  }));

  const list = await refusedCli(cliHome, baseUrl, ['session', 'list', '--json', '--limit', '10']);
  expect(list).toMatchObject({ exitCode: 1, ok: false, error: { code: 'cli_relogin_required' } });
});
