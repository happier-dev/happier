import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { AccountSettingsSchema, API_TOKEN_FULL_GRANT_V1, computeAccountEncryptionMigrateKeyFingerprintV1, deriveAccountMachineKeyFromRecoverySecret, formatAccountApiTokenCredentialV1, openApiTokenEncryptionAccessV1, parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed/buildEmbedParentGrantV1';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { reloadConfiguration } from '@/configuration';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readAccountSettingsReadCustodyIdentity } from '@/settings/secrets/settingsSecretsKey';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { writeCredentialsTokenOnly, writeCredentialsDataKey, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { handleAuthCommand } from './auth';
// The public auth dispatcher loads this leaf dynamically. Preload it here so
// the first command test exercises behavior rather than compiler startup.
import './auth/apiTokens';
import { addServerProfile } from '@/server/serverProfiles';
import { resolveServerSelectionFromArgs } from '@/server/serverSelection';
import * as persistence from '@/persistence';

function storedPlainLabel(value: string) {
  return { content: { t: 'plain' as const, v: value }, recipients: [] };
}

function readPlainLabel(value: string) {
  return { content: { t: 'plain' as const, v: value }, recipientEnvelope: null };
}

const TOKEN_SCOPE_FIELDS = {
  grant: API_TOKEN_FULL_GRANT_V1,
  parentTokenId: null,
  activeChildCount: 0,
  embedConfig: null,
};

async function saveCliApprovalWaiver(actionId: string): Promise<void> {
  const credentials = await persistence.readStoredCredentials();
  if (!credentials) throw new Error('Expected the stored sign-in for the approval settings fixture');
  setActiveAccountSettingsSnapshot({
    source: 'network',
    scopeKey: resolveAccountSettingsScopeKey(credentials),
    loadedAtMs: Date.now(),
    settingsVersion: 1,
    // Bootstrap reuses this saved preference only under the same Settings custody.
    ...readAccountSettingsReadCustodyIdentity(credentials),
    settings: AccountSettingsSchema.parse({ actionsSettingsV1: {
      v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['cli'] },
    } }),
  });
}

function offerFeatureDescriptor(homeId: string): void {
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof nativeFetch>) => {
    const [input] = args;
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/v1/features') || url.endsWith('/v1/features/authenticated')) {
      return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } });
    }
    return await nativeFetch(...args);
  });
}

describe('trusted auth api-tokens commands', () => {
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_TOKEN',
    'HAPPIER_ACCOUNT_SETTINGS_MODE',
  ]);
  let home = '';
  beforeEach(async () => {
    home = await createTempDir('happier-api-tokens-');
    env.patch({
      HAPPIER_HOME_DIR: home,
      HAPPIER_SERVER_URL: 'http://account.test',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: 'http://account.test',
      HAPPIER_WEBAPP_URL: 'http://account.test',
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_TOKEN: undefined,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'never',
    });
    reloadConfiguration();
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('unexpected process exit'); });
  });
  afterEach(async () => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    env.restore();
    reloadConfiguration();
    process.exitCode = 0;
    await removeTempDir(home);
  });

  it('reports the stored sign-in recovery before listing API tokens', async () => {
    const app = fastify();
    const obsoleteSignIn = `fixture.${Buffer.from(JSON.stringify({
      sub: 'account-one', tokenEpoch: 0,
    })).toString('base64url')}.signature`;
    let requests = 0;
    app.addHook('onRequest', async () => { requests += 1; });
    const fetch = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    const prompt = vi.spyOn(await import('@/terminal/prompts/promptConfirmYesNo'), 'promptConfirmYesNo').mockResolvedValue(false);
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: obsoleteSignIn });
      await handleAuthCommand(['api-tokens', 'list', '--json']);
      expect(requests).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        kind: 'auth_api_tokens_list',
        error: { code: 'cli_relogin_required', message: expect.stringContaining('happier auth login') },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { authorizeUnattendedTeamAccess: false, json: false },
    { authorizeUnattendedTeamAccess: false, json: true },
    { authorizeUnattendedTeamAccess: true, json: true },
  ])('creates through the shared Action and shows the new token once; unattended=$authorizeUnattendedTeamAccess json=$json', async ({ authorizeUnattendedTeamAccess, json }) => {
    const release = publishServerHttpRuntimeOrigin('http://runtime.account.test', 'iroh');
    const app = fastify();
    let capturedRequest: Readonly<{ authorization: string | undefined; body: unknown }> | null = null;
    app.post('/v1/auth/api-tokens/create', async (request) => {
      capturedRequest = { authorization: request.headers.authorization, body: request.body };
      const tokenId = (request.body as { tokenId: string }).tokenId;
      const token = `hap_v1_${tokenId}_${'A'.repeat(43)}`;
      const apiToken = {
        ...TOKEN_SCOPE_FIELDS,
        tokenId,
        label: readPlainLabel('build'),
        displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`,
        createdAt: '2026-09-05T00:00:00Z',
        expiresAt: null,
        lastUsedAt: null,
        hasEncryptionAccess: false,
        hasUnattendedTeamAccess: authorizeUnattendedTeamAccess,
      };
      return { token, apiToken };
    });
    app.get('/v1/account/profile', async () => ({ id: 'account-one' }));
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain',
      version: 1,
      updatedAt: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    }));
    app.post('/v1/account/private-labels/recipient-census', async () => ({ contentEncryptionMode: 'plain', recipients: [] }));
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      const href = url instanceof Request ? url.url : String(url);
      if (href.endsWith('/v1/features')) {
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_cli_token_home' } } });
      }
      throw new Error(`Unexpected fetch ${href}`);
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://runtime.account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await saveCliApprovalWaiver(ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1);
      await handleAuthCommand([
        'api-tokens', 'create', '--label', 'build',
        ...(authorizeUnattendedTeamAccess ? ['--authorize-unattended-team-access'] : []),
        ...(json ? ['--json'] : []),
      ]);
      expect(capturedRequest).not.toBeNull();
      const result = JSON.parse(output.text());
      if (json) expect(result).toMatchObject({ ok: true });
      const data = json ? result.data : result;
      expect(data).toMatchObject({ apiToken: { hasUnattendedTeamAccess: authorizeUnattendedTeamAccess } });
      expect(data.token).toEqual(expect.stringMatching(/^hap_v1_[0-9a-f-]{36}_/));
      expect(output.text()).not.toContain('interactive');
      expect(capturedRequest).toEqual({
        authorization: 'Bearer interactive',
        body: {
          tokenId: expect.stringMatching(/^[0-9a-f-]{36}$/),
          label: storedPlainLabel('build'),
          ...(authorizeUnattendedTeamAccess ? { authorizeUnattendedTeamAccess: true } : {}),
        },
      });
    } finally {
      output.restore();
      restore();
      release();
      await app.close();
    }
  });

  it('preserves the typed E2EE label recipient refusal before requesting a PAT', async () => {
    const app = fastify();
    const key = tweetnacl.box.keyPair();
    const requests: string[] = [];
    app.addHook('onRequest', async (request) => { requests.push(request.url); });
    app.get('/v1/account/profile', async () => ({ id: 'account-one' }));
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'e2ee',
      version: 1,
      updatedAt: 1,
      signingKeyFingerprint: 'signing',
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(key.publicKey),
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    }));
    app.post('/v1/account/private-labels/recipient-census', async () => ({
      contentEncryptionMode: 'e2ee',
      recipients: [{
        account: { kind: 'account', accountId: 'account-one', firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        envelopeStatus: 'missing',
      }],
    }));
    app.post('/v1/auth/api-tokens/create', async () => ({}));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof nativeFetch>) => {
      const [input] = args;
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v1/features') || url.endsWith('/v1/features/authenticated')) {
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_cli_token_home' } } });
      }
      return await nativeFetch(...args);
    });
    const output = captureConsoleText();
    try {
      await writeCredentialsDataKey({ token: 'interactive', machineKey: key.secretKey, publicKey: key.publicKey });
      await handleAuthCommand(['api-tokens', 'create', '--label', 'private-build', '--yes', '--json']);

      expect(requests).toContain(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH);
      expect(requests).not.toContain('/v1/auth/api-tokens/create');
      const result = JSON.parse(output.text());
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'recipient_key_unavailable',
          reason: 'encryption_setup_required',
          message: expect.stringContaining('happier auth recovery-key login'),
        },
      });
      expect(result.error).not.toHaveProperty('tokenId');
      expect(output.text()).not.toContain('private-build');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('does not invent token recovery when settings admission fails before the create request', async () => {
    env.patch({ HAPPIER_ACCOUNT_SETTINGS_MODE: 'blocking' });
    const app = fastify();
    const homeId = 'srv_cli_token_home';
    const recoverySecret = new Uint8Array(32).fill(5);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const key = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret));
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId: 'account-one', recoverySecret, randomBytes,
    });
    offerFeatureDescriptor(homeId);
    const requests: string[] = [];
    app.addHook('onRequest', async (request) => { requests.push(request.url); });
    app.get('/v1/account/profile', async () => ({ id: 'account-one' }));
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'e2ee',
      version: 1,
      updatedAt: 1,
      signingKeyFingerprint: 'signing',
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(key.publicKey),
      recipientEnvelopeReadiness: { status: 'available' },
    }));
    app.get('/v2/account/settings', async () => ({
      content: { t: 'encrypted', c: 'corrupt-e2ee-settings' }, version: 15,
    }));
    app.post('/v1/auth/api-tokens/create', async () => ({}));
    app.post('/v1/account/private-labels/recipient-census', async () => ({
      contentEncryptionMode: 'e2ee',
      recipients: [{
        account: { kind: 'account', accountId: 'account-one', firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: {
          status: 'available',
          contentPublicKey: encodeBase64(key.publicKey),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(key.publicKey),
        },
        envelopeStatus: 'missing',
        signedXWingRecipient,
        recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
      }],
    }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsDataKey({ token: 'interactive', machineKey: key.secretKey, publicKey: key.publicKey, contentRoot });
      await handleAuthCommand(['api-tokens', 'create', '--label', 'build', '--json']);

      expect(requests).toContain('/v2/account/settings');
      expect(requests).not.toContain('/v1/auth/api-tokens/create');
      const result = JSON.parse(output.text());
      expect(result).toMatchObject({ ok: false, error: { code: 'api_token_operation_failed' } });
      expect(result.error.message).toMatch(/Account settings.*before trying again/i);
      expect(result.error).not.toHaveProperty('tokenId');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('dispatches with the stored interactive credential and endpoint of the explicitly selected Home', async () => {
    const app = fastify();
    let authorization: string | undefined;
    app.post('/v1/auth/api-tokens/list', async (request) => {
      authorization = request.headers.authorization;
      return { tokens: [] };
    });
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain',
      version: 1,
      updatedAt: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'https://company.test' });
    const output = captureConsoleText();
    try {
      const company = await addServerProfile({
        name: 'company',
        serverUrl: 'https://company.test',
        webappUrl: 'https://company.test',
        use: false,
      });
      await writeCredentialsTokenOnlyForServerId(company.id, { token: 'company-interactive' });
      const resolvedSelection = await resolveServerSelectionFromArgs([
        'list', '--server', 'company', '--no-persist', '--json',
      ]);
      expect(resolvedSelection.selection).toMatchObject({
        activeServerId: company.id,
        serverUrl: 'https://company.test',
        application: { kind: 'ephemeralEnv' },
      });
      await handleAuthCommand(['api-tokens', 'list', '--server', 'company', '--no-persist', '--json']);

      const envelope = JSON.parse(output.text());
      expect(envelope.ok).toBe(true);
      expect(envelope).toMatchObject({ data: { tokens: [] } });
      expect(authorization).toBe('Bearer company-interactive');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('manages the single strict list and both revocation intents without accepting a supplied PAT', async () => {
    const app = fastify();
    const requests: string[] = [];
    let currentnessReads = 0;
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    const unavailableTokenId = '22345678-1234-4234-8234-123456789abc';
    const embedTokenId = '32345678-1234-4234-8234-123456789abc';
    const embedConfig = {
      v: 1 as const, ui: { attachments: true }, newChat: null,
      organization: { folderId: null, tagIds: [] }, style: null,
    };
    const embedGrant = buildEmbedParentGrantV1({
      send: false, approve: false, changeModel: false, models: null, permissionModes: null,
      sites: ['https://embed.example.test'], targets: { sessions: ['existing-session'], machines: [] }, create: null,
    }, embedConfig);
    const baseSummary = {
      ...TOKEN_SCOPE_FIELDS,
      label: readPlainLabel('build'),
      displayPrefix: 'hap_v1_12345678',
      createdAt: '2026-09-05T00:00:00Z',
      expiresAt: null,
      lastUsedAt: null,
      hasEncryptionAccess: false,
    };
    app.post('/v1/auth/api-tokens/list', async (request) => {
      requests.push('list');
      expect(request.body).toEqual({});
      expect(request.query).toEqual({});
      return {
        tokens: [
          { ...baseSummary, tokenId, hasUnattendedTeamAccess: false },
          {
            ...baseSummary,
            tokenId: unavailableTokenId,
            label: {
              content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(7), 'base64') },
              recipientEnvelope: null,
            },
            displayPrefix: 'hap_v1_22345678',
            hasUnattendedTeamAccess: true,
            hasEncryptionAccess: true,
            embedSessionRecipient: { publicKey: encodeBase64(new Uint8Array(1216).fill(1), 'base64url') },
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.transcript.get'] } },
          },
          {
            ...baseSummary,
            tokenId: embedTokenId,
            label: readPlainLabel('Embed'),
            displayPrefix: 'hap_v1_32345678',
            hasUnattendedTeamAccess: false,
            hasEncryptionAccess: true,
            embedSessionRecipient: { publicKey: encodeBase64(new Uint8Array(1216).fill(2), 'base64url') },
            embedConfig,
            grant: embedGrant,
          },
        ],
      };
    });
    app.post('/v1/auth/api-tokens/revoke', async (request) => {
      requests.push('revoke'); expect(request.body).toEqual({ tokenId: unavailableTokenId }); return { revoked: true };
    });
    app.post('/v1/auth/api-tokens/revoke-all', async () => { requests.push('revoke-all'); return { revokedCount: 1 }; });
    app.get('/v1/account/encryption/currentness', async () => {
      currentnessReads += 1;
      return {
        mode: 'plain',
        version: 1,
        updatedAt: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      };
    });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await saveCliApprovalWaiver('account.apiTokens.revoke');
      for (const command of [['list'], ['revoke', unavailableTokenId], ['revoke-all', '--yes']]) {
        output.lines.length = 0;
        await handleAuthCommand(['api-tokens', ...command, '--json']);
        const result = JSON.parse(output.text());
        expect(result.ok).toBe(true);
        if (command[0] === 'list') {
          expect(result.data.tokens).toMatchObject([
            { tokenId, label: 'build', hasUnattendedTeamAccess: false },
            { tokenId: unavailableTokenId, label: null, hasUnattendedTeamAccess: true },
            { tokenId: embedTokenId, label: 'Embed', embedConfig, grant: embedGrant },
          ]);
        } else if (command[0] === 'revoke') {
          expect(result.data).toEqual({ revoked: true });
        } else {
          expect(result.data).toEqual({ revokedCount: 1 });
        }
      }
      output.lines.length = 0;
      await handleAuthCommand(['api-tokens', 'list']);
      expect(output.text()).toContain('Access');
      expect(output.text()).toContain('Full access');
      expect(output.text()).toContain('Limited');
      const limitedLine = output.text().split('\n').find((line) => line.includes(unavailableTokenId));
      expect(limitedLine).toMatch(/label unavailable/i);
      // A limited token has a key of its own, not the Account's.
      expect(limitedLine).toContain('content of its own sessions');
      const embedLine = output.text().split('\n').find((line) => line.includes(embedTokenId));
      expect(embedLine).toContain('content of allowed sessions');
      env.patch({ HAPPIER_TOKEN: `hap_v1_${tokenId}_${'A'.repeat(43)}` });
      for (const command of [['create', '--label', 'denied'], ['list'], ['revoke', tokenId], ['revoke-all']]) {
        output.lines.length = 0;
        await handleAuthCommand(['api-tokens', ...command, '--json']);
        expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'present_user_required' } });
      }
      env.patch({ HAPPIER_TOKEN: formatAccountApiTokenCredentialV1({
        bearer: `hap_v1_${tokenId}_${'A'.repeat(43)}`,
        wrappingSecret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
        serverIdentityId: 'srv_cli_management_denied',
        accountId: 'account-1',
        contentPublicKey: encodeBase64(new Uint8Array(32).fill(9)),
      }) });
      output.lines.length = 0;
      await handleAuthCommand(['api-tokens', 'list', '--json']);
      expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'present_user_required' } });
      expect(requests).toEqual(['list', 'revoke', 'revoke-all', 'list']);
      expect(currentnessReads).toBe(2);
    } finally { output.restore(); restore(); await app.close(); }
  });

  it.each(['legacy', 'dataKey', 'reissueBeforeWriteUpgrade', 'reissue', 'reissueWrongHome', 'reissueRequiresPresentAccount', 'reissueAfterRotation', 'reissueStaleRotation', 'rootOnlyAfterRotation', 'unreadableIssuedLabel', 'plain', 'censusModeMismatch', 'stale', 'wrongPair', 'conflict', 'evidenceLimit', 'evidenceUnavailable', 'mismatch', 'malformed', 'noEffect503', 'lostAfterCommit', 'cancelled'] as const)('enforces content-key issuance and recovery with %s credentials', async (kind) => {
    const app = fastify();
    const secret = new Uint8Array(32).fill(7);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const rotated = kind === 'reissueAfterRotation' || kind === 'reissueStaleRotation' || kind === 'rootOnlyAfterRotation';
    const beforeWriteUpgrade = kind === 'reissueBeforeWriteUpgrade';
    const reissuing = beforeWriteUpgrade || kind === 'reissue' || kind === 'reissueWrongHome' || kind === 'reissueRequiresPresentAccount' || rotated;
    const incumbent = tweetnacl.sign.keyPair.fromSeed(secret);
    const contentRoot = deriveAccountContentRootV2(secret);
    const serverIdentityId = 'srv_cli_token_home';
    const currentSecret = new Uint8Array(32).fill(13);
    const currentRoot = deriveAccountContentRootV2(currentSecret);
    let rotatedContentKeyFingerprint: string | undefined;
    let signedRotationRecipient: AccountPqCurrentBindingProof | undefined;
    let historyReads = 0;
    if (rotated) {
      const { publicKey: recipient } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(currentRoot));
      const locator = encodeBase64(incumbent.publicKey, 'base64url');
      const scope = { homeId: serverIdentityId, accountId: 'account-one' };
      const history = sealAccountRecoveryHistoryV1({
        scope: { ...scope, locator: incumbent.publicKey },
        recoverySecret: currentSecret, legacyContentKey: machineKey, legacySecretboxKey: secret,
        predecessorContentRoots: [contentRoot], randomBytes: tweetnacl.randomBytes,
      });
      const seed = deriveAccountSigningSeedV2(currentSecret);
      const binding = {
        v: 2 as const, ...scope, ed25519Pk: locator,
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
        xWingDraft11Pk: encodeBase64(recipient, 'base64url'),
        previousBindingDigest: computeAccountRecoveryHistoryDigestV1(contentRoot),
        historyDigest: computeAccountRecoveryHistoryDigestV1(history),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
      };
      const possessionSignature = encodeBase64(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), seed, tweetnacl.randomBytes,
      ), 'base64url');
      signedRotationRecipient = { binding, possessionSignature };
      rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
        kind === 'reissueStaleRotation' ? new Uint8Array(recipient.length).fill(17) : recipient,
      );
      app.post(ACCOUNT_RECOVERY_HISTORY_PATH_V1, async request => {
        historyReads++;
        expect(request.headers.authorization).toBe('Bearer interactive');
        expect(request.body).toEqual({ ...scope, locator });
        return { binding, possessionSignature, historyCapsule: encodeBase64(history, 'base64url') };
      });
    }
    const signEnrollment = (homeId: string) => createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId: 'account-one', recoverySecret: secret, randomBytes,
    });
    const enrolledRecipient = beforeWriteUpgrade ? await signEnrollment(serverIdentityId) : undefined;
    let enrollmentReads = 0;
    app.patch('/v1/account/encryption', async (request, reply) => {
      enrollmentReads++;
      expect(request.body).toEqual({ operation: 'prepare_pq_enrollment' });
      if (rotated) return reply.code(409).send({ error: 'account_pq_enrollment_conflict' });
      if (kind === 'reissueRequiresPresentAccount') return reply.code(403).send({ error: 'present_user_required' });
      return { status: 'enrolled', enrollment: await signEnrollment(
        kind === 'reissueWrongHome' ? 'srv_cli_different_home' : serverIdentityId,
      ) };
    });
    let captured: { tokenId: string; encryptionAccess: unknown } | undefined;
    const controller = new AbortController();
    let createCount = 0;
    let listCount = 0;
    app.post('/v1/auth/api-tokens/list', async () => { listCount++; return { tokens: [] }; });
    app.get('/v1/account/profile', async () => ({ id: 'account-one' }));
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: kind === 'plain' ? 'plain' : 'e2ee',
      version: 1,
      updatedAt: 1,
      ...(enrolledRecipient ? { accountScopedWriteV2At: null, pqEnrollmentAvailable: true, signedXWingRecipient: enrolledRecipient }
        : reissuing ? { accountScopedWriteV2At: 12 } : {}),
      ...(rotatedContentKeyFingerprint ? { rotatedContentKeyFingerprint } : {}),
      signingKeyFingerprint: kind === 'plain' ? null : reissuing
        ? computeAccountEncryptionMigrateKeyFingerprintV1(incumbent.publicKey) : 'signing',
      contentKeyFingerprint: kind === 'plain'
        ? null
        : kind === 'stale'
          ? 'other-key'
          : computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      recipientEnvelopeReadiness: kind === 'plain'
        ? { status: 'unavailable', reason: 'plain_account' }
        : { status: 'available' },
    }));
    app.post('/v1/auth/api-tokens/create', async (request, reply) => {
      createCount++;
      const body = request.body as {
        tokenId: string;
        label: ReturnType<typeof storedPlainLabel> | {
          content: { t: 'encrypted'; c: string };
          recipients: Array<{ accountId: string; envelope: { encryptedDataKey: string; recipientContentPublicKeyFingerprint: string } }>;
        };
        encryption?: { access: unknown };
      };
      captured = body.encryption ? { tokenId: body.tokenId, encryptionAccess: body.encryption.access } : undefined;
      if (kind === 'conflict') return reply.code(409).send({ error: 'api_token_id_conflict' });
      if (kind === 'evidenceLimit') {
        return reply.code(400).send({
          error: 'credential_authentication_evidence_limit',
        });
      }
      if (kind === 'evidenceUnavailable') {
        return reply.code(409).send({ error: 'credential_authentication_evidence_unavailable' });
      }
      if (kind === 'noEffect503') return reply.code(503).send({ error: 'unavailable', secret: 'DO_NOT_DISCLOSE' });
      if (kind === 'lostAfterCommit') {
        reply.hijack();
        request.raw.socket.destroy();
        return reply;
      }
      if (kind === 'malformed') return { accepted: true };
      const tokenId = kind === 'mismatch' ? '12345678-1234-4234-8234-123456789abc' : captured!.tokenId;
      return {
        token: `hap_v1_${tokenId}_${'A'.repeat(43)}`,
        apiToken: {
          ...TOKEN_SCOPE_FIELDS,
          tokenId,
          label: {
            content: body.label.content,
            recipientEnvelope: body.label.content.t === 'plain' || kind === 'unreadableIssuedLabel'
              ? null : body.label.recipients[0]!.envelope,
          },
          displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`,
          createdAt: '2026-09-05T00:00:00Z',
          expiresAt: null,
          lastUsedAt: null,
          hasEncryptionAccess: true,
          hasUnattendedTeamAccess: false,
        },
      };
    });
    const signedXWingRecipient = kind === 'plain' || kind === 'censusModeMismatch' ? undefined
      : signedRotationRecipient ?? await signEnrollment(serverIdentityId);
    app.post('/v1/account/private-labels/recipient-census', async () => ({
      contentEncryptionMode: kind === 'plain' || kind === 'censusModeMismatch' ? 'plain' : 'e2ee',
      recipients: kind === 'plain' || kind === 'censusModeMismatch' ? [] : [{
        account: { kind: 'account', accountId: 'account-one', firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: {
          status: 'available',
          contentPublicKey: encodeBase64(publicKey),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
        },
        envelopeStatus: 'missing',
        ...(signedXWingRecipient ? { signedXWingRecipient, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk } : {}),
      }],
    }));
    offerFeatureDescriptor(serverIdentityId);
    let restore = () => {};
    if (kind === 'lostAfterCommit') {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP API-token test address.');
      const origin = `http://127.0.0.1:${address.port}`;
      env.patch({
        HAPPIER_SERVER_URL: origin,
        HAPPIER_PUBLIC_SERVER_URL: origin,
        HAPPIER_WEBAPP_URL: origin,
      });
      reloadConfiguration();
    } else {
      restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    }
    const output = captureConsoleText();
    try {
      if (kind === 'rootOnlyAfterRotation') {
        await persistence.writeRotatedTerminalCredentials('interactive', {
          type: 'rotatedContent', contentRoot: currentRoot, recoveryLocator: incumbent.publicKey,
        });
        expect((await persistence.readStoredCredentials())?.encryption?.type).toBe('rotatedContent');
      } else if (rotated) await persistence.writeCredentialsLegacy({ token: 'interactive', secret: currentSecret, recoveryLocator: incumbent.publicKey });
      else if (kind === 'legacy') await persistence.writeCredentialsLegacy({ token: 'interactive', secret });
      else await persistence.writeCredentialsDataKey({
        token: 'interactive', machineKey, publicKey: kind === 'wrongPair' ? new Uint8Array(32).fill(9) : publicKey,
        contentRoot,
      });
      await saveCliApprovalWaiver(ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1);
      if (kind === 'cancelled') controller.abort();
      await handleAuthCommand(['api-tokens', 'create', '--label', 'build', '--encryption', '--json'], controller.signal);
      const result = JSON.parse(output.text());
      if (kind === 'censusModeMismatch') {
        expect(result).toMatchObject({ ok: false, error: { code: 'private_label_unavailable' } });
        expect(createCount).toBe(0);
        expect(output.text()).not.toContain('build');
        return;
      }
      if (kind === 'plain' || kind === 'stale' || kind === 'wrongPair') {
        expect(result).toMatchObject({ ok: false, error: { code: kind === 'plain' ? 'api_token_encryption_not_ready' : 'api_token_encryption_stale' } });
        expect(createCount).toBe(0); return;
      }
      if (kind === 'conflict' || kind === 'evidenceLimit' || kind === 'evidenceUnavailable' || kind === 'mismatch' || kind === 'malformed' || kind === 'noEffect503' || kind === 'lostAfterCommit' || kind === 'cancelled') {
        const expectedCode = kind === 'conflict'
          ? 'api_token_id_conflict'
          : kind === 'evidenceLimit'
            ? 'credential_authentication_evidence_limit'
            : kind === 'evidenceUnavailable'
              ? 'credential_authentication_evidence_unavailable'
            : kind === 'mismatch'
              ? 'api_token_creation_outcome_unknown'
              : kind === 'cancelled'
                ? 'cancelled'
                : kind === 'lostAfterCommit' || kind === 'malformed'
                  ? 'api_token_creation_outcome_unknown'
                  : 'api_token_operation_failed';
        if (kind === 'mismatch' || kind === 'lostAfterCommit' || kind === 'malformed') {
          expect(result).toMatchObject({ ok: false, error: { code: expectedCode, tokenId: captured!.tokenId } });
        } else {
          expect(result).toMatchObject({ ok: false, error: { code: expectedCode } });
          expect(result.error).not.toHaveProperty('tokenId');
        }
        if (kind === 'noEffect503') {
          expect(result.error.message).toMatch(/Account settings.*before trying again/i);
        }
        expect(createCount).toBe(kind === 'cancelled' ? 0 : 1); expect(listCount).toBe(0);
        expect(output.text()).not.toMatch(/hapc_v1|hap_v1|DO_NOT_DISCLOSE/);
        return;
      }
      if (kind === 'reissueStaleRotation') {
        expect(result).toMatchObject({ ok: false, error: { code: 'api_token_encryption_stale' } });
        expect(enrollmentReads).toBe(0);
        expect(historyReads).toBe(1);
        expect(createCount).toBe(0);
        return;
      }
      if (kind === 'reissueRequiresPresentAccount') {
        expect(enrollmentReads).toBe(1);
        expect(result).toMatchObject({ ok: false, error: { code: 'present_user_required' } });
        expect(createCount).toBe(0);
        return;
      }
      if (kind === 'reissueWrongHome') {
        expect(result).toMatchObject({ ok: false, error: { code: 'api_token_encryption_stale' } });
        expect(enrollmentReads).toBe(1);
        expect(createCount).toBe(0);
        return;
      }
      expect(result).toMatchObject({ ok: true, data: { apiToken: { label: 'build' } } });
      const credential = parseAccountApiTokenCredentialV1(result.data.token);
      expect(credential).not.toBeNull();
      if (!credential?.contentPublicKey || !captured) throw new Error('Expected the credential and its exact issued wrapper');
      const context = { ...credential, tokenId: captured.tokenId };
      const wrappingSecret = decodeBase64(credential.wrappingSecret, 'base64url');
      if (reissuing) {
        expect(enrollmentReads).toBe(rotated ? 0 : 1);
        expect(historyReads).toBe(rotated ? 1 : 0);
        const accountXWingPublicKey = credential.accountXWingPublicKey;
        if (!accountXWingPublicKey) throw new Error('Expected the reissued Account X-Wing pin');
        expect(await openApiTokenEncryptionAccessV2({ context: { ...context, accountXWingPublicKey },
          wrappingSecret, encryptionAccess: captured.encryptionAccess })).toEqual({ contentPrivateKey: machineKey, contentRoot: rotated ? currentRoot : contentRoot });
      } else {
        expect(enrollmentReads).toBe(0);
        expect(openApiTokenEncryptionAccessV1({ context, wrappingSecret, encryptionAccess: captured.encryptionAccess })).toEqual(machineKey);
      }
      expect(JSON.stringify(captured)).not.toContain(credential!.wrappingSecret);
    } finally {
      vi.unstubAllGlobals();
      output.restore(); restore(); await app.close();
    }
  });

  it('refuses revoke-all without a completed direct CLI confirmation before dispatch', async () => {
    const app = fastify();
    let requests = 0;
    app.post('/v1/auth/api-tokens/revoke-all', async () => { requests += 1; return {}; });
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      await handleAuthCommand(['api-tokens', 'revoke-all', '--json']);

      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        error: { code: 'confirmation_declined' },
      });
      expect(requests).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });
});
