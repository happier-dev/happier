import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestDecideInputSchema } from '@happier-dev/protocol/actions/specs/approvals';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';

import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import {
  countFakeClaudeEventsAfterCurrentRunSentinel,
  fakeClaudeEchoResponseText,
  fakeClaudeFixturePath,
  waitForFakeClaudeInvocation,
  waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import {
  PROVIDER_UI_E2E_MODEL_ID,
} from '../../src/testkit/providers/uiE2eProviderSettings';
import {
  startProviderUiE2eEndpoint,
  type StartedProviderUiE2eEndpoint,
} from '../../src/testkit/providers/uiE2eProviderEndpoint';
import { createRunDirs } from '../../src/testkit/runDir';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { waitForTerminalConnectReadySurface } from '../../src/testkit/uiE2e/terminalConnectApprovalFlow';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const CONNECTION_ID = 'pc_e2e_lmstudio_1';
const SECOND_CONNECTION_ID = 'pc_e2e_lmstudio_2';
const CLAUDE_AGENT_TARGET_KEY = 'agent:happier.agent.claude/claude';
const MODEL_TITLE = 'Provider E2E Model';

function providerModelSelectionKey(connectionId: string): string {
  return JSON.stringify([CLAUDE_AGENT_TARGET_KEY, connectionId, PROVIDER_UI_E2E_MODEL_ID]);
}

async function selectProviderModel(page: Page, connectionId = CONNECTION_ID): Promise<void> {
  const agentChip = page.getByTestId('agent-input-agent-chip')
    .or(page.getByTestId('session.providerBinding.badge')).filter({ visible: true }).first();
  await expect(agentChip).toBeVisible({ timeout: 120_000 });
  await agentChip.click();
  await page.getByTestId('model-picker-overlay-search').fill(MODEL_TITLE);
  const selectionKey = providerModelSelectionKey(connectionId);
  const providerModel = page.getByTestId(`model-picker-overlay-option:${selectionKey}`);
  const hiddenSource = page.getByTestId(`model-picker-hidden-source:${connectionId}`);
  if (!await providerModel.isVisible() && await hiddenSource.isVisible()) await hiddenSource.click();
  await expect(providerModel).toBeVisible({ timeout: 120_000 });
  await providerModel.click();
}

async function submitNewSession(page: Page, prompt: string): Promise<void> {
  await page.getByTestId('new-session-composer-input').fill(prompt);
  await page.getByTestId('new-session-composer-send').click();
}

function sessionIdFromUrl(url: string): string | null {
  const match = new URL(url).pathname.match(/\/session\/([^/]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

test.describe('ui e2e: Provider model selection', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-provider-model-selection-suite');
  const fakeClaudeLogPath = resolve(join(suiteDir, 'fake-claude.jsonl'));
  const storageScope = `e2e-provider-model-selection-${run.runId}`;
  let fixture: ProjectDaemonFixture | null = null;
  let ui: StartedUiWeb | null = null;
  let providerEndpoint: StartedProviderUiE2eEndpoint | null = null;
  let secondProviderEndpoint: StartedProviderUiE2eEndpoint | null = null;
  let uiBaseUrl: string | null = null;
  let approverPage: Page | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    providerEndpoint = await startProviderUiE2eEndpoint();
    secondProviderEndpoint = await startProviderUiE2eEndpoint();
    fixture = await startProjectDaemonFixture({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      // The person approves this computer in the App they are signed in to.
      completeTerminalConnect: async ({ connectUrl, waitForSuccess }) => {
        if (!approverPage || !uiBaseUrl) throw new Error('missing signed-in App for the pairing');
        const link = new URL(connectUrl);
        await gotoDomContentLoadedWithRetries(approverPage, `${uiBaseUrl}${link.pathname}${link.search}${link.hash}`);
        expect(await waitForTerminalConnectReadySurface(approverPage)).toBe('approve');
        await approverPage.getByTestId('terminal-connect-approve').click();
        await waitForSuccess();
      },
      serverEnv: {
        ...process.env,
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      },
    });
    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: fixture.server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
      },
    });
    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await fixture?.stop();
    await providerEndpoint?.stop().catch(() => {});
    await secondProviderEndpoint?.stop().catch(() => {});
  });

  test('launches, switches on Send with a durable divider, and refuses a revoked binding', async ({ page }) => {
    test.setTimeout(720_000);
    if (!fixture || !uiBaseUrl || !providerEndpoint || !secondProviderEndpoint) throw new Error('missing server/ui/provider fixtures');
    await page.setViewportSize({ width: 1440, height: 900 });
    const account = await fixture.createAccount('provider-model-selection');
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
      auth: account.auth, serverUrl: fixture.server.baseUrl, serverIdentityId: fixture.serverId, mode: 'dataKey', storageScope,
    }));
    approverPage = page;
    const machine = await fixture.enrollDaemon(account, {
      env: {
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `provider-session-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `provider-invocation-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'echo-user-text',
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_FAKE_CLAUDE_CAPTURE_ENV_KEYS: 'ANTHROPIC_BASE_URL,ANTHROPIC_API_KEY,ANTHROPIC_AUTH_TOKEN',
        // Deliberately make native Claude credentials available to the daemon. A revoked
        // Provider-bound launch must still refuse instead of borrowing either credential.
        ANTHROPIC_API_KEY: `native-api-key-must-not-fallback-${run.runId}`,
        ANTHROPIC_AUTH_TOKEN: `native-auth-token-must-not-fallback-${run.runId}`,
      },
    });
    const { machineId } = machine.target;
    const providerKey = `synthetic-model-selection-${run.runId}`;
    const setup = async (actionId: ActionId, input: unknown): Promise<unknown> => {
      // The App's test client doesn't load in Playwright, so the person approves in a second tab of their own App.
      const result = await account.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } }, async (_decide, request) => {
        const { artifactId } = ApprovalRequestDecideInputSchema.parse(request);
        const approvals = await page.context().newPage();
        try {
          await gotoDomContentLoadedWithRetries(approvals, `${uiBaseUrl}/inbox/approvals/${encodeURIComponent(artifactId)}`);
          await approvals.getByTestId('approvals.approve').click({ timeout: 120_000 });
          await expect(approvals.getByTestId('approvals.approve')).toHaveCount(0, { timeout: 120_000 });
        } finally { await approvals.close(); }
        return { ok: true, result: null };
      });
      if (!result.ok) throw new Error(`Fixture ${actionId} refused: ${result.errorCode}`);
      return result.result;
    };
    const { secretId: savedSecretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
      await setup('secrets.create', { name: 'Synthetic Provider key', kind: 'apiKey', value: providerKey }),
    );
    for (const [connectionId, endpoint, displayName] of [
      [CONNECTION_ID, providerEndpoint, 'Fixture Personal'],
      [SECOND_CONNECTION_ID, secondProviderEndpoint, 'Fixture Work'],
    ] as const) {
      expect(await setup('providers.connections.create_custom', {
        action: 'createCustom', connectionId, savedSecretId, enable: true, machineId,
        template: normalizeCustomProviderTemplateV1({ name: displayName, protocol: 'anthropic',
          baseUrl: endpoint.baseUrl, credentialStyle: 'x-api-key', catalog: 'manual' }),
        manualModels: [{ id: PROVIDER_UI_E2E_MODEL_ID, name: MODEL_TITLE }],
      })).toMatchObject({ status: 'success', created: true });
      expect(await setup('providers.connections.enabled.set', {
        action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId,
      })).toMatchObject({ status: 'success' });
      const projected = await account.execute('providers.models.projection', { agentTargetKey: CLAUDE_AGENT_TARGET_KEY, machineId });
      if (!projected.ok) throw new Error(`Fixture model catalog refused: ${projected.errorCode}`);
      const projection = DaemonProviderModelProjectionResponseV1Schema.parse(projected.result);
      if (projection.status !== 'success') throw new Error(`Fixture model catalog failed: ${projection.error.code}`);
      const model = projection.groups.flatMap(group => group.rows).find(row =>
        'providerConnectionId' in row.ref && row.ref.providerConnectionId === connectionId && row.ref.modelId === PROVIDER_UI_E2E_MODEL_ID);
      if (!model) throw new Error(`Fixture model was missing for ${connectionId}`);
    }

    await enableEnhancedSessionWizard({ page, baseUrl: uiBaseUrl });
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new?happier_hmr=0`, 180_000);
    await expect(page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 120_000 });
    await selectProviderModel(page);
    await submitNewSession(page, `provider launch ${run.runId}`);
    // The composer stays open after Send and offers the started Session behind Open.
    await page.getByTestId('new-session-docked-open').filter({ visible: true }).first().click({ timeout: 180_000 });
    await page.waitForURL((url) => sessionIdFromUrl(url.toString()) !== null, { timeout: 180_000 });
    const sessionId = sessionIdFromUrl(page.url());
    if (!sessionId) throw new Error(`expected session id in URL: ${page.url()}`);
    const invocation = await waitForFakeClaudeInvocation(
      fakeClaudeLogPath,
      (candidate) => candidate.invocationId === `provider-invocation-${run.runId}`
        && candidate.mode === 'sdk',
      { timeoutMs: 120_000 },
    );
    const expectedEnvironment = (normalizedProviderBaseUrl: string) => ({
      ANTHROPIC_BASE_URL: {
        present: true,
        sha256: sha256(normalizedProviderBaseUrl),
        byteLength: Buffer.byteLength(normalizedProviderBaseUrl, 'utf8'),
      },
      ANTHROPIC_API_KEY: { present: true, sha256: sha256(providerKey), byteLength: Buffer.byteLength(providerKey, 'utf8') },
      ANTHROPIC_AUTH_TOKEN: { present: false },
    });
    expect(invocation.environmentAttestation).toEqual(expectedEnvironment(new URL(providerEndpoint.baseUrl).toString()));

    await expect.poll(async () => {
      const metadata = await account.readSessionMetadata(sessionId);
      const intent = SessionModelSelectionIntentV1Schema.safeParse(metadata.modelSelectionIntentV1);
      return intent.success ? intent.data.selection : null;
    }, { timeout: 120_000 }).toEqual({
      agentTargetKey: CLAUDE_AGENT_TARGET_KEY,
      providerConnectionId: CONNECTION_ID,
      modelId: PROVIDER_UI_E2E_MODEL_ID,
    });

    const sessionUrl = new URL(page.url());
    sessionUrl.searchParams.set('happier_hmr', '0');
    const divider = page.getByTestId('transcript-agent-transition-divider');
    const unarm = page.getByTestId('agent-input-route-unarm');
    const composer = page.getByTestId('session-composer-input');
    const send = page.getByTestId('session-composer-send');
    // The composer of the new Session leaves the screen first; its model button looks the same.
    await expect(composer).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('new-session-composer-input').filter({ visible: true })).toHaveCount(0);
    await selectProviderModel(page, SECOND_CONNECTION_ID);
    await expect(unarm).toBeVisible();
    await expect(divider).toHaveCount(0);
    await unarm.click();
    await expect(unarm).toHaveCount(0);
    await expect(divider).toHaveCount(0);

    // The Agent gets the message with its input context, and its echo is made from all it received.
    const replyTo = async (prompt: string) => page.getByText(fakeClaudeEchoResponseText(
      await waitForFakeClaudeUserText(fakeClaudeLogPath, received => received.endsWith(prompt), { timeoutMs: 120_000 })), { exact: true });
    const firstPrompt = 'Reply on the original route';
    await composer.fill(firstPrompt);
    await send.click();
    const firstReply = await replyTo(firstPrompt);
    await expect(firstReply).toBeVisible({ timeout: 120_000 });
    await expect(divider).toHaveCount(0);

    await selectProviderModel(page, SECOND_CONNECTION_ID);
    await expect(unarm).toBeVisible();
    await expect(divider).toHaveCount(0);
    const secondPrompt = 'Reply on the newly selected route';
    await composer.fill(secondPrompt);
    await send.click();
    const secondReply = await replyTo(secondPrompt);
    await expect(secondReply).toBeVisible({ timeout: 120_000 });
    await expect(divider).toHaveCount(1);
    const nextEnvironment = expectedEnvironment(new URL(secondProviderEndpoint.baseUrl).toString());
    await waitForFakeClaudeInvocation(fakeClaudeLogPath,
      candidate => candidate.mode === 'sdk' && isDeepStrictEqual(candidate.environmentAttestation, nextEnvironment),
      { timeoutMs: 120_000 });

    await gotoDomContentLoadedWithRetries(page, sessionUrl.toString(), 180_000);
    await expect(firstReply).toBeVisible({ timeout: 120_000 });
    await expect(secondReply).toBeVisible();
    await expect(divider).toHaveCount(1);
    const firstReplyElement = await firstReply.elementHandle();
    const secondReplyElement = await secondReply.elementHandle();
    expect(await divider.evaluate((boundary, [first, second]) =>
      Boolean(first.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING)
      && Boolean(boundary.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING),
    [firstReplyElement, secondReplyElement] as const)).toBe(true);

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new?happier_hmr=0`, 180_000);
    await selectProviderModel(page);
    expect(await setup('providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: false, connectionId: CONNECTION_ID, machineId,
    })).toMatchObject({ status: 'success' });
    const revokedAttemptStartedAt = Date.now();
    await submitNewSession(page, `revoked provider launch ${run.runId}`);
    await expect(page.getByTestId('provider-error:provider_not_enabled_on_machine')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('provider-error-action:provider_not_enabled_on_machine')).toBeVisible();
    expect(await countFakeClaudeEventsAfterCurrentRunSentinel({
      logPath: fakeClaudeLogPath,
      sinceMs: revokedAttemptStartedAt,
      predicate: (event) => event.type === 'invocation'
        && event.mode === 'sdk',
    })).toBe(0);
  });
});
