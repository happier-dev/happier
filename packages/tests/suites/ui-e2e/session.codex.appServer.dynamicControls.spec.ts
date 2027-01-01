import { test, expect, type Page } from '@playwright/test';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { readSessionInputContextDisplayTextV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript, type FakeCodexAppServerRequest } from '../../src/testkit/codexAppServerRemoteHarness';
import { createRunDirs } from '../../src/testkit/runDir';
import { selectCodexAppServer } from '../../src/testkit/uiE2e/codexRoutingSettings';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import {
    selectCurrentPathCheckoutIfPresent,
    selectNewSessionMachine,
    sendFromNewSessionComposer,
} from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { setSessionReplayEnabled } from '../../src/testkit/uiE2e/ensureSessionReplayForkEnabled';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';
import { selectNewSessionAgent } from '../../src/testkit/uiE2e/selectNewSessionAgent';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function readDaemonMachineIdFromHappyHomeDir(params: Readonly<{ happyHomeDir: string }>): Promise<string> {
    const serversDir = resolve(join(params.happyHomeDir, 'servers'));
    const entries = await readdir(serversDir, { withFileTypes: true }).catch(() => []);
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const statePath = resolve(join(serversDir, entry.name, 'daemon.state.json'));
        const stateStat = await stat(statePath).catch(() => null);
        if (!stateStat) continue;
        candidates.push({ path: statePath, mtimeMs: stateStat.mtimeMs });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const newest = candidates[0]?.path;
    if (!newest) throw new Error(`Failed to locate daemon.state.json under ${serversDir}`);

    const raw = await readFile(newest, 'utf8');
    const parsed = JSON.parse(raw) as { machineId?: unknown } | null;
    const machineId = parsed?.machineId;
    if (typeof machineId !== 'string' || !machineId.trim()) {
        throw new Error(`Missing machineId in daemon state file: ${newest}`);
    }
    return machineId.trim();
}

function hasPrompt(request: FakeCodexAppServerRequest, prompt: string): boolean {
    const input = request.params?.input;
    return Array.isArray(input) && input.some(part => part?.type === 'text' && typeof part.text === 'string'
        && (readSessionInputContextDisplayTextV1(part.text) ?? part.text) === prompt);
}

async function expectCodexRequest(
    requestLogPath: string,
    method: string,
    controls: Record<string, unknown>,
    prompt?: string,
): Promise<void> {
    await expect.poll(async () => {
        const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
        return requests.filter(request => request.method === method && (prompt === undefined || hasPrompt(request, prompt)))
            .map(({ params }) => ({
                model: params?.model,
                effort: params?.effort,
                serviceTier: params?.serviceTier,
                collaborationMode: params?.collaborationMode,
            }));
    }, { timeout: 60_000, message: `Expected Codex ${method} for ${prompt ?? 'the session'}` })
        .toContainEqual(expect.objectContaining(controls));
}

async function expectCodexReply(page: Page, prompt: string): Promise<void> {
    const reply = page.getByTestId(/^transcript-message-[^:]+$/)
        .filter({ hasText: 'reply:' })
        .filter({ hasText: `${prompt}:done` });
    await expect(reply).toBeVisible({ timeout: 180_000 });
}

async function fillAndClickComposerSend(params: Readonly<{
    page: Page;
    inputTestId: string;
    sendTestId: string;
    prompt: string;
    timeoutMs?: number;
}>): Promise<void> {
    const timeoutMs = params.timeoutMs ?? 60_000;
    const input = params.page.getByTestId(params.inputTestId);
    await expect(input).toHaveCount(1, { timeout: timeoutMs });
    await input.click();
    await input.fill(params.prompt);

    const sendButton = params.page.getByTestId(params.sendTestId);
    await expect(sendButton).toHaveCount(1, { timeout: timeoutMs });
    await expect(sendButton).toBeEnabled({ timeout: timeoutMs });
    await sendButton.click();
}

async function setCodexBackendModeToAppServer(page: Page, uiBaseUrl: string): Promise<void> {
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/agents/codex`);
    await selectCodexAppServer(page);
}

async function connectDaemonWithFakeCodexAppServer(params: Readonly<{
    page: Page;
    testDir: string;
    server: StartedServer;
    uiBaseUrl: string;
}>): Promise<Readonly<{ daemon: StartedDaemon; requestLogPath: string; machineId: string }>> {
    await params.page.goto(params.uiBaseUrl, { waitUntil: 'domcontentloaded' });
    await ensureAccountReadyForConnect({ page: params.page });

    await mkdir(resolve(join(params.testDir, 'cli-home')), { recursive: true });
    await writeFile(resolve(join(params.testDir, 'cli-home', 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

    const requestLogPath = join(params.testDir, 'fake-codex-app-server.requests.jsonl');
    const modelListStatePath = join(params.testDir, 'provider.models.json');
    await writeFile(modelListStatePath, JSON.stringify({
        models: [
            {
                id: 'gpt-5.4', displayName: 'GPT-5.4', isDefault: true, additionalSpeedTiers: ['fast'],
                supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium',
            },
            {
                id: 'gpt-5.4-mini', displayName: 'Fixture GPT-5.4 mini',
                supportedReasoningEfforts: ['medium', 'high'], defaultReasoningEffort: 'medium',
            },
        ],
    }));
    const fakeCodexAppServerPath = await writeFakeCodexAppServerScript({
        dir: params.testDir,
        requestLogPath,
        modelListStatePath,
        collaborationModes: [
            { name: 'Default', mode: 'default', model: 'gpt-5.4', reasoning_effort: null },
            { name: 'Plan', mode: 'plan', model: 'gpt-5.4-mini', reasoning_effort: 'medium' },
        ],
    });

    const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
        testDir: params.testDir,
        cliHomeDir: resolve(join(params.testDir, 'cli-home')),
        serverUrl: params.server.baseUrl,
        webappUrl: params.uiBaseUrl,
        env: {
            ...process.env,
            HOME: resolve(join(params.testDir, 'cli-home')),
            CI: '1',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        },
    });

    await params.page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
    await expect(params.page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
    await params.page.getByTestId('terminal-connect-approve').click();
    await cliLogin.waitForSuccess();
    await cliLogin.stop().catch(() => {});

    const daemon = await startTestDaemon({
        testDir: params.testDir,
        happyHomeDir: resolve(join(params.testDir, 'cli-home')),
        env: {
            ...process.env,
            HOME: resolve(join(params.testDir, 'cli-home')),
            CI: '1',
            HAPPIER_HOME_DIR: resolve(join(params.testDir, 'cli-home')),
            HAPPIER_SERVER_URL: params.server.baseUrl,
            HAPPIER_WEBAPP_URL: params.uiBaseUrl,
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: params.testDir,
            CODEX_HOME: resolve(join(params.testDir, 'codex-home')),
            HAPPIER_CODEX_BACKEND_MODE: 'appServer',
            HAPPIER_CODEX_PATH: fakeCodexAppServerPath,
            HAPPIER_CODEX_APP_SERVER_BIN: fakeCodexAppServerPath,
            HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '10000',
        },
    });

    await setCodexBackendModeToAppServer(params.page, params.uiBaseUrl);
    await enableEnhancedSessionWizard({ page: params.page, baseUrl: params.uiBaseUrl });
    await setSessionReplayEnabled({ page: params.page, uiBaseUrl: params.uiBaseUrl, enabled: false });

    const machineId = await readDaemonMachineIdFromHappyHomeDir({ happyHomeDir: resolve(join(params.testDir, 'cli-home')) });
    return { daemon, requestLogPath, machineId };
}

async function maybeDismissDetectedClisModal(page: Page, opts?: Readonly<{ timeoutMs?: number }>): Promise<boolean> {
    const timeoutMs = opts?.timeoutMs ?? 5_000;
    const deadlineMs = Date.now() + timeoutMs;

    const modal = page.locator('[data-testid="detected-clis:modal"]:visible').first();
    while (Date.now() < deadlineMs) {
        if ((await modal.count()) > 0) break;
        await page.waitForTimeout(200);
    }

    if ((await modal.count()) === 0) return false;

    try {
        await page.getByTestId('detected-clis:ok').click({ timeout: 5_000 });
    } catch {
        try {
            await page.getByTestId('detected-clis:close').click({ timeout: 5_000 });
        } catch {
            await page.keyboard.press('Escape');
        }
    }

    await expect(modal).toHaveCount(0, { timeout: 60_000 });
    return true;
}

async function selectCodexAgentAndMachine(params: Readonly<{ page: Page; uiBaseUrl: string; machineId: string }>): Promise<void> {
    await gotoDomContentLoadedWithRetries(params.page, `${params.uiBaseUrl}/new`);

    await maybeDismissDetectedClisModal(params.page, { timeoutMs: 15_000 }).catch(() => false);

    await expect(params.page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 180_000 });
    await expect(params.page.getByTestId('new-session-composer-input')).toBeVisible({ timeout: 180_000 });

    await selectNewSessionMachine(params);

    await maybeDismissDetectedClisModal(params.page, { timeoutMs: 30_000 }).catch(() => false);

    await selectCurrentPathCheckoutIfPresent(params.page);
    await selectNewSessionAgent({ page: params.page, agentId: 'codex' });
}

async function clickModelSelectionOption(page: Page, surface: 'new' | 'live', modelName: string): Promise<void> {
    const picker = page.getByTestId('agent-input-chip-picker');
    const rowPrefix = 'model-picker-overlay-option:';
    const model = picker.locator(`[data-testid^="${rowPrefix}"]`).filter({
        has: page.getByText(modelName, { exact: true }),
        visible: true,
    });
    const rowId = await model.getAttribute('data-testid', { timeout: 120_000 });
    if (!rowId) throw new Error(`Missing model identity for ${modelName}`);
    await model.getByText(modelName, { exact: true }).click();
    const indicator = `model-picker-overlay-option-selected-indicator:${rowId.slice(rowPrefix.length)}`;
    if (surface === 'new') {
        // The wizard keeps the selection on the page and closes the composer popover.
        await expect(picker).toBeHidden();
        await expect(page.getByTestId(indicator)).toBeVisible();
        await page.getByTestId('agent-input-agent-chip').click();
    }
    await expect(picker.getByTestId(indicator)).toBeVisible();
}

async function clickSelectedModelControlOption(page: Page, controlId: string, valueId: string): Promise<void> {
    const picker = page.getByTestId('agent-input-chip-picker');
    const option = picker.getByTestId(`model-picker-overlay-selected-option-control-option:${controlId}:${valueId}`);
    await expect(option).toBeVisible({ timeout: 5_000 });
    await option.click();
}

async function selectSessionMode(page: Page, modeId: 'plan' | 'default'): Promise<void> {
    await page.getByTestId('agent-input-session-mode-chip').click({ timeout: 60_000 });
    await page.getByTestId(`selection-list:session-mode-root:option:${modeId}`).click({ timeout: 120_000 });
    await expect(page.getByTestId(`agent-input-session-mode-chip-label:${modeId}`)).toBeVisible({ timeout: 60_000 });
}

test.describe('ui e2e: Codex app-server dynamic controls', () => {
    test.describe.configure({ timeout: 540_000 });

    const suiteDir = run.testDir('session-codex-app-server-dynamic-controls-suite');

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;

    test.beforeAll(async () => {
        const uiWebEnv = process.env;
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
                HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
                // UI e2e runs after workspace typechecks/builds in the pipeline runner; avoid
                // expensive shared-deps/provider-generation work here to reduce beforeAll flake.
                HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
                HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...uiWebEnv,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPIER_MACHINE_ONLINE_GRACE_MS: uiWebEnv.EXPO_PUBLIC_HAPPIER_MACHINE_ONLINE_GRACE_MS ?? '300000',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-codex-app-server-dynamic-controls`,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterEach(async () => {
        await daemon?.stop().catch(() => {});
        daemon = null;
    });

    test.afterAll(async () => {
        test.setTimeout(120_000);
        await daemon?.stop().catch(() => {});
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    test('uses preflight Codex app-server controls on /new before the first prompt', async ({ page }) => {
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        const testDir = resolve(join(suiteDir, 't1-codex-app-server-preflight-controls'));
        await mkdir(testDir, { recursive: true });
        await page.setViewportSize({ width: 390, height: 844 });

        const prepared = await connectDaemonWithFakeCodexAppServer({ page, testDir, server, uiBaseUrl });
        daemon = prepared.daemon;

        await selectCodexAgentAndMachine({ page, uiBaseUrl, machineId: prepared.machineId });
        await selectSessionMode(page, 'plan');

        await page.getByTestId('agent-input-agent-chip').click();
        await clickModelSelectionOption(page, 'new', 'Fixture GPT-5.4 mini');
        await clickSelectedModelControlOption(page, 'reasoning_effort', 'high');

        await page.keyboard.press('Escape');
        const prompt = `codex app-server preflight controls ${run.runId}`;
        await sendFromNewSessionComposer({ page, prompt });
        await expectCodexRequest(prepared.requestLogPath, 'turn/start', {
            model: 'gpt-5.4-mini',
            serviceTier: undefined,
            collaborationMode: {
                mode: 'plan',
                settings: expect.objectContaining({ model: 'gpt-5.4-mini', reasoning_effort: 'high' }),
            },
            effort: 'high',
        }, prompt);
        await expectCodexReply(page, prompt);
    });

    test('applies live Codex app-server mode and model changes to the next session turn', async ({ page }) => {
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        const testDir = resolve(join(suiteDir, 't2-codex-app-server-live-controls'));
        await mkdir(testDir, { recursive: true });
        await page.setViewportSize({ width: 390, height: 844 });

        const prepared = await connectDaemonWithFakeCodexAppServer({ page, testDir, server, uiBaseUrl });
        daemon = prepared.daemon;

        await selectCodexAgentAndMachine({ page, uiBaseUrl, machineId: prepared.machineId });

        const firstPrompt = `codex app-server default controls ${run.runId}`;
        await sendFromNewSessionComposer({ page, prompt: firstPrompt });
        await expectCodexRequest(prepared.requestLogPath, 'turn/start', {
            model: 'gpt-5.4',
            collaborationMode: undefined,
            effort: undefined,
            serviceTier: undefined,
        }, firstPrompt);
        await expectCodexReply(page, firstPrompt);

        await selectSessionMode(page, 'plan');
        await expect(page.getByTestId('agent-input-agent-chip')).toHaveCount(1, { timeout: 60_000 });
        await page.getByTestId('agent-input-agent-chip').click();
        await clickModelSelectionOption(page, 'live', 'Fixture GPT-5.4 mini');
        await clickSelectedModelControlOption(page, 'reasoning_effort', 'high');

        await page.keyboard.press('Escape');
        const planPrompt = `codex app-server live controls ${run.runId}`;
        await fillAndClickComposerSend({
            page,
            inputTestId: 'session-composer-input',
            sendTestId: 'session-composer-send',
            prompt: planPrompt,
        });
        await expectCodexRequest(prepared.requestLogPath, 'thread/resume', { model: 'gpt-5.4-mini' });
        await expectCodexRequest(prepared.requestLogPath, 'turn/start', {
            model: 'gpt-5.4-mini',
            serviceTier: undefined,
            collaborationMode: {
                mode: 'plan',
                settings: expect.objectContaining({ model: 'gpt-5.4-mini', reasoning_effort: 'high' }),
            },
            effort: 'high',
        }, planPrompt);
        await expectCodexReply(page, planPrompt);

        await selectSessionMode(page, 'default');
        await expect(page.getByTestId('agent-input-agent-chip')).toHaveCount(1, { timeout: 60_000 });
        await page.getByTestId('agent-input-agent-chip').click();
        await clickModelSelectionOption(page, 'live', 'GPT-5.4');
        await clickSelectedModelControlOption(page, 'reasoning_effort', 'medium');

        await page.keyboard.press('Escape');
        const defaultPrompt = `codex app-server switched back to Default ${run.runId}`;
        await fillAndClickComposerSend({
            page,
            inputTestId: 'session-composer-input',
            sendTestId: 'session-composer-send',
            prompt: defaultPrompt,
        });
        await expectCodexRequest(prepared.requestLogPath, 'thread/resume', { model: 'gpt-5.4' });
        await expectCodexRequest(prepared.requestLogPath, 'turn/start', {
            model: 'gpt-5.4',
            effort: 'medium',
            serviceTier: undefined,
            collaborationMode: {
                mode: 'default',
                settings: expect.objectContaining({ model: 'gpt-5.4', reasoning_effort: 'medium' }),
            },
        }, defaultPrompt);
        await expectCodexReply(page, defaultPrompt);
    });

    test('shows Fast only for an eligible Codex app-server model and applies it on the first turn', async ({ page }) => {
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        const testDir = resolve(join(suiteDir, 't3-codex-app-server-speed-controls'));
        await mkdir(testDir, { recursive: true });
        await page.setViewportSize({ width: 390, height: 844 });

        const prepared = await connectDaemonWithFakeCodexAppServer({ page, testDir, server, uiBaseUrl });
        daemon = prepared.daemon;

        await selectCodexAgentAndMachine({ page, uiBaseUrl, machineId: prepared.machineId });
        await expect(page.getByTestId('agent-input-agent-chip')).toHaveCount(1, { timeout: 60_000 });
        await page.getByTestId('agent-input-agent-chip').click();
        await clickModelSelectionOption(page, 'new', 'Fixture GPT-5.4 mini');
        await expect(page.getByTestId('agent-input-chip-picker')
            .getByTestId('model-picker-overlay-selected-option-control:service_tier')).toHaveCount(0);
        await clickModelSelectionOption(page, 'new', 'GPT-5.4');
        await clickSelectedModelControlOption(page, 'service_tier', 'fast');
        await page.keyboard.press('Escape');

        const prompt = `codex app-server fast controls ${run.runId}`;
        await sendFromNewSessionComposer({ page, prompt });
        const fast = { model: 'gpt-5.4', serviceTier: 'fast' };
        await expectCodexRequest(prepared.requestLogPath, 'thread/start', fast);
        await expectCodexRequest(prepared.requestLogPath, 'turn/start', { ...fast, collaborationMode: undefined, effort: undefined }, prompt);
        await expectCodexReply(page, prompt);
    });
});
