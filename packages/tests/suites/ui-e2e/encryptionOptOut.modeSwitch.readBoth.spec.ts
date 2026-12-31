import { test, expect, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import tweetnacl from 'tweetnacl';
import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import { SESSION_DRAFT_V2_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
  readResourceBirthRecipientStateV1,
  resolveResourceBirthEnvelopeV1,
} from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainSession, createSessionWithMetadata, currentSessionContentHeaders, fetchSessionV2 } from '../../src/testkit/sessions';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createAccountAndReachConnectMachineState, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { readBrowserBearerToken } from '../../src/testkit/uiE2e/assertBrowserCanAccessSession';
import { readLegacyAuthSecretFromLocalStorage } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';

const DRAFT_MUTATE_PATHS = new Set<string>([SESSION_DRAFT_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_MUTATE]);

const run = createRunDirs({ runLabel: 'ui-e2e' });

type DraftMigrationItem = Readonly<{
  address?: Readonly<{ kind?: unknown; draftId?: unknown }>;
  expectedRevision?: unknown;
  content?: Readonly<{ t?: unknown }>;
}>;

type AccountMigrationRequest = Readonly<{
  toMode?: unknown;
  sessionDrafts?: Readonly<{ items?: readonly DraftMigrationItem[] }>;
}>;

async function toggleAccountEncryptionMode(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  expectedMode: 'plain' | 'e2ee';
}>): Promise<AccountMigrationRequest> {
  await params.page.goto(`${params.uiBaseUrl}/settings/account/security`, { waitUntil: 'domcontentloaded' });
  await expect(params.page.getByTestId('settings-account-encryption-mode-switch')).toHaveCount(1, { timeout: 120_000 });
  const migrateOk = params.page.waitForResponse(
    (resp) =>
      new URL(resp.url()).pathname === '/v1/account/encryption/migrate' && resp.request().method() === 'POST' && resp.status() === 200,
    { timeout: 60_000 },
  );
  await params.page.getByTestId('settings-account-encryption-mode').click();
  await params.page.getByTestId('actions.confirmation-review.decision-approve').click();
  const migrateResp = await migrateOk;
  const migrationRequest = migrateResp.request().postDataJSON() as AccountMigrationRequest;
  const migrateJson = (await migrateResp.json()) as { success?: unknown; mode?: unknown };
  expect(migrateJson?.success).toBe(true);
  expect(migrateJson?.mode).toBe(params.expectedMode);
  expect(migrationRequest.toMode).toBe(params.expectedMode);
  return migrationRequest;
}

async function createNewSessionDraft(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  text: string;
}>): Promise<string> {
  // Without an id, New Session reopens the remembered draft and, on a phone, opens inside Home.
  const draftId = randomUUID();
  await gotoDomContentLoadedWithRetries(params.page, `${params.uiBaseUrl}/new?draftId=${draftId}&happier_hmr=0`, 120_000);
  const composer = params.page.getByTestId('new-session-composer-input');
  await expect(composer).toBeVisible({ timeout: 120_000 });
  const mutation = params.page.waitForResponse(
    (response) => DRAFT_MUTATE_PATHS.has(new URL(response.url()).pathname)
      && response.request().method() === 'POST'
      && response.status() === 200,
    { timeout: 60_000 },
  );
  await composer.fill(params.text);
  await composer.blur();
  await mutation;
  return draftId;
}

async function expectNewSessionDraftReadable(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  draftId: string;
  text: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithRetries(
    params.page,
    `${params.uiBaseUrl}/new?draftId=${encodeURIComponent(params.draftId)}&happier_hmr=0`,
    120_000,
  );
  await expect(params.page.getByTestId('new-session-composer-input')).toHaveText(params.text, { timeout: 60_000 });
}

async function createExistingSessionDraft(params: Readonly<{
  page: Page;
  text: string;
}>): Promise<Readonly<{ envelope: unknown }>> {
  const composer = params.page.getByTestId('session-composer-input');
  await expect(composer).toBeVisible({ timeout: 60_000 });
  const mutation = params.page.waitForResponse(
    (response) => DRAFT_MUTATE_PATHS.has(new URL(response.url()).pathname)
      && response.request().method() === 'POST'
      && response.status() === 200,
    { timeout: 60_000 },
  );
  await composer.fill(params.text);
  await composer.blur();
  const response = await mutation;
  const body = response.request().postDataJSON() as { content?: Readonly<{ t?: unknown }> };
  return { envelope: body.content?.t };
}

function expectCompleteDraftMigration(params: Readonly<{
  request: AccountMigrationRequest;
  draftIds: readonly string[];
  envelope: 'plain' | 'encrypted';
}>): void {
  const items = params.request.sessionDrafts?.items;
  expect(items).toHaveLength(params.draftIds.length);
  expect(new Set(items?.map((item) => item.address?.draftId))).toEqual(new Set(params.draftIds));
  for (const item of items ?? []) {
    expect(item.address?.kind).toBe('newSession');
    expect(item.expectedRevision).toEqual(expect.any(Number));
    expect(item.content?.t).toBe(params.envelope);
  }
}

async function seedSessionWithMessage(params: Readonly<{
  page: Page;
  baseUrl: string;
  path: string;
  mode: 'plain' | 'e2ee';
  tag: string;
  text: string;
}>): Promise<string> {
  const { page, baseUrl, path, mode, tag, text } = params;
  const token = await readBrowserBearerToken(page);

  const metadata = { path, homeDir: path, flavor: 'claude' };
  const message = { role: 'user', content: { type: 'text', text } };
  let sessionId: string;
  let content: { t: 'plain'; v: typeof message } | { t: 'encrypted'; c: string };
  if (mode === 'e2ee') {
    const secret = Buffer.from(await readLegacyAuthSecretFromLocalStorage(page), 'base64url');
    const response = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status, 'read Account encryption currentness').toBe(200);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(response.data);
    expect(currentness.mode).toBe('e2ee');
    const format = resolveResourceBirthEnvelopeV1({
      mode: currentness.mode, accountRecipient: readResourceBirthRecipientStateV1(currentness), custody: 'local-root',
    });
    const dataKey = randomBytes(32);
    const contentRoot = deriveAccountContentRootV2(secret);
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
    let recipient;
    if (format.kind === 'self') {
      recipient = { contentRoot };
    } else if (format.kind === 'legacy') {
      recipient = {
        predecessorPublicKey: tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey,
      };
    } else {
      throw new Error(`Cannot seal Session fixture key: ${format.kind}`);
    }
    const envelope = sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', dataKey, randomBytes, ...recipient });
    sessionId = await createSessionWithMetadata({ baseUrl, token, tag, metadata }, {
      dataKey,
      dataEncryptionKeyBase64: Buffer.from(envelope).toString('base64'),
      material: { type: 'legacy', secret, contentRoot },
      writePolicy,
    });
    content = { t: 'encrypted', c: encryptDataKeyBase64(message, dataKey) };
  } else {
    sessionId = await createPlainSession({ baseUrl, token, tag, metadata });
    content = { t: 'plain', v: message };
  }
  expect((await fetchSessionV2(baseUrl, token, sessionId)).encryptionMode).toBe(mode);

  const localId = `${tag}-message`;
  const written = await fetchJson<{ didWrite?: boolean }>(`${baseUrl}/v2/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...currentSessionContentHeaders,
      'Idempotency-Key': localId,
    },
    body: JSON.stringify({ localId, messageRole: 'user', content }),
  });
  expect(written.status, `seed ${mode} Session message`).toBe(200);
  expect(written.data?.didWrite).toBe(true);
  return sessionId;
}

test.describe('ui e2e: encryption opt-out mode switching', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('encryption-optout-mode-switch-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    const port = await reserveAvailablePort();
    const homeUrl = `http://localhost:${port}`;

    server = await startServerLight({
      testDir: suiteDir,
      port,
      dbProvider: 'sqlite',
      extraEnv: {
        // Keep web create-account stable (binding signature is not reliably available on web).
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_CANONICAL_SERVER_URL: homeUrl,
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_SESSIONS_DRAFTS__ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: homeUrl,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('switches modes and keeps old sessions readable (e2ee → plain → e2ee)', async ({ page }, testInfo) => {
    // This scenario performs two real account migrations and three Session transcript reads.
    test.setTimeout(600_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    const testDir = resolve(join(suiteDir, 't1-mode-switch'));
    await mkdir(testDir, { recursive: true });

    const diagnostics = collectBrowserDiagnostics({ page });

    let thrown: unknown = null;
    try {
      await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
      await waitForInitialAppUi({ page, timeoutMs: 120_000 });
      await createAccountAndReachConnectMachineState({ page });

      const draftAText = `account-mode draft A ${run.runId}`;
      const draftBText = `account-mode draft B ${run.runId}`;
      const draftAId = await createNewSessionDraft({ page, uiBaseUrl, text: draftAText });
      const draftBId = await createNewSessionDraft({ page, uiBaseUrl, text: draftBText });
      expect(draftBId).not.toBe(draftAId);

      const tagA = `ui-e2e-e2ee-a-${run.runId}`;
      const msgA = `hello e2ee A ${run.runId}`;

      const sessionAId = await seedSessionWithMessage({
        page, baseUrl: server.baseUrl, path: testDir, mode: 'e2ee', tag: tagA, text: msgA,
      });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionAId}`, 120_000);
      const transcript = page.getByTestId('transcript-chat-list');
      await expect(transcript).toHaveCount(1, { timeout: 120_000 });
      await expect(transcript.getByText(msgA, { exact: true }).first()).toBeVisible({ timeout: 120_000 });
      const sessionADraftText = `session-encrypted draft ${run.runId}`;
      const sessionADraft = await createExistingSessionDraft({ page, text: sessionADraftText });
      expect(sessionADraft.envelope).toBe('encrypted');

      const migrateDraftsToPlain = await toggleAccountEncryptionMode({ page, uiBaseUrl, expectedMode: 'plain' });
      expectCompleteDraftMigration({
        request: migrateDraftsToPlain,
        draftIds: [draftAId, draftBId],
        envelope: 'plain',
      });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftAId, text: draftAText });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftBId, text: draftBText });
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionAId}`, 120_000);
      await expect(page.getByTestId('session-recovered-history')).toBeVisible({ timeout: 60_000 });
      await expect(transcript.getByText(msgA, { exact: true }).first()).toBeVisible({ timeout: 120_000 });

      // The older encrypted Session has no composer in Plain mode. My Work still shows its draft.
      await gotoDomContentLoadedWithRetries(page, uiBaseUrl, 120_000);
      const sessionADraftPreview = page.getByTestId(/^session-list-draft-preview:/).filter({ hasText: sessionADraftText });
      await expect(sessionADraftPreview).toBeVisible({ timeout: 60_000 });

      const tagB = `ui-e2e-plain-b-${run.runId}`;
      const msgB = `hello plain B ${run.runId}`;

      const sessionBId = await seedSessionWithMessage({
        page, baseUrl: server.baseUrl, path: testDir, mode: 'plain', tag: tagB, text: msgB,
      });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionBId}`, 120_000);
      await expect(page.getByText(msgB, { exact: true }).first()).toBeVisible({ timeout: 120_000 });

      const migrateDraftsToE2ee = await toggleAccountEncryptionMode({ page, uiBaseUrl, expectedMode: 'e2ee' });
      expectCompleteDraftMigration({
        request: migrateDraftsToE2ee,
        draftIds: [draftAId, draftBId],
        envelope: 'encrypted',
      });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftAId, text: draftAText });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftBId, text: draftBText });
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionAId}`, 120_000);
      await expect(page.getByTestId('session-composer-input')).toHaveText(sessionADraftText, { timeout: 60_000 });

      const tagC = `ui-e2e-e2ee-c-${run.runId}`;
      const msgC = `hello e2ee C ${run.runId}`;

      const sessionCId = await seedSessionWithMessage({
        page, baseUrl: server.baseUrl, path: testDir, mode: 'e2ee', tag: tagC, text: msgC,
      });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionCId}`, 120_000);
      await expect(page.getByText(msgC, { exact: true }).first()).toBeVisible({ timeout: 120_000 });

      // Ensure older sessions remain readable after toggling account mode.
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionAId}`, 120_000);
      await expect(page.getByText(msgA, { exact: true }).first()).toBeVisible({ timeout: 120_000 });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionBId}`, 120_000);
      await expect(page.getByText(msgB, { exact: true }).first()).toBeVisible({ timeout: 120_000 });
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      if (thrown) {
        await testInfo.attach('browser-diagnostics.md', { body: diagnostics(), contentType: 'text/markdown' });
      }
    }
  });
});
