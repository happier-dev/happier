import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import credentialAxios from '@/api/client/credentialAxios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import nacl from 'tweetnacl';
import { z } from 'zod/mini';
import {
  CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
  accountSettingsParse,
  createAccountScopedCryptoMaterialSnapshotV1,
  ConnectedServiceCredentialRecordV1Schema,
  FeaturesResponseSchema,
  QualifiedConnectedAccountCredentialPayloadV1Schema,
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountConfigurationPatchV4Schema,
  QualifiedConnectedAccountConfigurationSnapshotV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountProfileV4Schema,
  PluginConnectedAccountAuthenticationModeV2Schema,
  sealSavedSecretResourceStoredContentV1,
  openQualifiedConnectedAccountContentEnvelope,
  openConnectedServiceCredentialCiphertext,
  sealAccountScopedBlobCiphertext,
  sealQualifiedConnectedAccountContentEnvelope,
} from '@happier-dev/protocol';
import type {
  ConnectedAccountDeviceTransactionSnapshot,
} from '@happier-dev/cli-common/connectedAccounts';
import { createConnectedAccountAuthenticationAttemptOwner, createConnectedAccountConfigurationOwner } from '@happier-dev/cli-common/connectedAccounts';
import {
  commitActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
  QualifiedConnectedAccountCredentialConflictError,
} from '@/api/client/qualifiedConnectedAccountApi';

import {
  createActiveAccountSettingsConnectedAccountSecrets,
  createQualifiedConnectedAccountDaemonPersistence,
} from './qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountAttemptTransactionAdapters } from './qualifiedConnectedAccountAttemptTransactionAdapters';
import { createConnectedAccountAttemptTransactionApiBoundary } from '@/testkit/connectedAccountAttemptTransactionApi';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';

const requestPlainCurrentness = createAccountEncryptionCurrentnessRequestFixture({ token: 'fixture', encryption: null });

const service = Object.freeze({ pluginId: 'acme.accounts', localId: 'work' });
const account = Object.freeze({ service, accountId: 'account-1' });
const managedCustody = (immutableGenerationId = 'artifact-1') => Object.freeze({
  kind: 'managed' as const,
  immutableGenerationId,
  installSource: 'npm' as const,
});
const runtimeIdentity = (
  occurrenceId = 'generation-1',
  immutableGenerationId = 'artifact-1',
) => Object.freeze({
  occurrenceId,
  sourceCustody: managedCustody(immutableGenerationId),
});
type QualifiedConnectedAccountCredentialMutationV4 = ReturnType<
  typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse
>;

function retainStringValues(
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') output[key] = value;
  }
  return output;
}

// Exact credential root accepted by released CLI v0.2.1
// (4913c1e533c872a0712ba1c25b3104fd470aacc2).
const ReleasedCredentialRecordSchema = z.discriminatedUnion('kind', [
  z.object({
    v: z.literal(1),
    serviceId: z.string(),
    profileId: z.string(),
    createdAt: z.number().check(z.int(), z.nonnegative()),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
    expiresAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
    kind: z.literal('oauth'),
    oauth: z.object({
      accessToken: z.string().check(z.minLength(1)),
      refreshToken: z.string().check(z.minLength(1)),
      idToken: z.nullable(z.string().check(z.minLength(1))),
      tokenType: z.nullable(z.string().check(z.minLength(1))),
      scope: z.nullable(z.string().check(z.minLength(1))),
      providerAccountId: z.nullable(z.string().check(z.minLength(1))),
      providerEmail: z.nullable(z.string().check(z.minLength(1))),
      raw: z.nullable(z.unknown()),
    }),
    token: z.null(),
  }),
  z.object({
    v: z.literal(1),
    serviceId: z.string(),
    profileId: z.string(),
    createdAt: z.number().check(z.int(), z.nonnegative()),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
    expiresAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
    kind: z.literal('token'),
    oauth: z.null(),
    token: z.object({
      token: z.string().check(z.minLength(1)),
      providerAccountId: z.nullable(z.string().check(z.minLength(1))),
      providerEmail: z.nullable(z.string().check(z.minLength(1))),
      raw: z.nullable(z.unknown()),
    }),
  }),
]);

describe('createQualifiedConnectedAccountDaemonPersistence', () => {
  afterEach(() => vi.restoreAllMocks());

  it('preserves the retired Account reason for service configuration reads and writes', async () => {
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: { token: 'retired-account-fixture', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const target = { kind: 'service' as const, service, modeId: 'oauth' };
    await expect(persistence.configuration.read(target)).rejects.toMatchObject({
      code: 'connected_account_configuration_persistence_unavailable',
      data: { failureCause: { phase: 'connected_account.configuration.service_read', errorCode: 'scope-retired' } },
    });
    await expect(persistence.configuration.replace({ target, expectedRevision: null,
      replacement: { values: {}, secretRefs: {} }, ...runtimeIdentity() })).resolves.toMatchObject({
      status: 'unavailable', code: 'connected_account_configuration_persistence_unavailable',
      diagnostic: { details: { failureCause: { phase: 'connected_account.configuration.service_read', errorCode: 'scope-retired' } } },
    });
  });

  it('reimports the same retained native grant through its fenced credential and recovers health', async () => {
    const oldRevision = 'csr_0000000000000000000000';
    const nextRevision = 'csr_1234567890123456789012';
    const providerIdentity = { accountId: '123' };
    const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({
      id: 'native-import', kind: 'manual', credentialOrigin: 'native_import',
      outcomeReconciliation: 'none', directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
      fields: [{ id: 'source', title: 'Source', schema: { type: 'string' }, secret: false }],
    });
    const transactionApi = createConnectedAccountAttemptTransactionApiBoundary();
    const credentials = { token: 'fixture-token', encryption: null };
    const transactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
      credentials, getAccountEncryptionMode: async () => 'plain', getMachineId: () => 'machine-1',
      now: () => 1_000, api: transactionApi, requestCurrentness: requestPlainCurrentness,
    });
    const mutateCredential = vi.fn(async ({ mutation }: Readonly<{ mutation: unknown }>) => {
      expect(QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutation)).toMatchObject({
        ref: account, authenticationModeId: 'native-import', expectedCredentialRevision: oldRevision,
        expectedConfigurationRevision: null, savedSecretResourceIds: [],
        content: { t: 'plain', v: { v: 1, values: { token: 'replacement-native-token' } } },
        metadata: { providerIdentity },
      });
      return { success: true as const, credentialRevision: nextRevision, configurationRevision: null };
    });
    const mutateCredentialHealth = vi.fn(async ({ patch }: Readonly<{ patch: unknown }>) => {
      expect(patch).toEqual({ ref: account, expectedCredentialRevision: nextRevision, expectedConfigurationRevision: null,
        health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: expect.any(Number) } });
      return { success: true as const, credentialRevision: nextRevision, configurationRevision: null };
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials, getAccountEncryptionMode: async () => 'plain', attemptTransactions: transactions,
      listProfiles: async () => ({ service, accounts: [QualifiedConnectedAccountProfileV4Schema.parse({
        ref: account, authenticationModeId: 'native-import', status: 'needs_reauth',
        revisionSemantics: 'revisioned', credentialRevision: oldRevision,
        configurationReady: true, configurationRevision: null, scopes: [], providerIdentity,
      })] }),
      readCredential: async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account, authenticationModeId: 'native-import', revisionSemantics: 'revisioned', credentialRevision: oldRevision,
        configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { token: 'replacement-native-token' } } },
        metadata: { providerIdentity, scopes: [] }, health: { v: 1, status: 'needs_reauth', reconnectRequired: true },
      }),
      readConfiguration: async () => null, mutateCredential, mutateCredentialHealth, mutateConfiguration: vi.fn(),
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const configuration = createConnectedAccountConfigurationOwner({ ...persistence.configuration, isRuntimeCurrent: () => true });
    const invoke = vi.fn(async ({ context }: Parameters<Parameters<typeof createConnectedAccountAuthenticationAttemptOwner>[0]['runtime']['invoke']>[0]) => {
      await context.attemptCredentials.set('token', 'replacement-native-token');
      return { status: 'connected' as const, providerIdentity, displayName: 'octocat', scopes: [] };
    });
    const createAccountId = vi.fn(() => 'duplicate-account');
    const owner = createConnectedAccountAuthenticationAttemptOwner({
      createAttemptId: () => 'attempt-import', createAccountId, now: () => 1_000,
      accounts: persistence.attempts.accounts, configuration, attemptAddresses: transactions.address, oauth: transactions.oauth,
      runtime: { admit: async () => ({ service, descriptor: mode, occurrenceId: 'generation-1', sourceCustody: managedCustody() }),
        isCurrent: () => true, invoke }, settlement: persistence.attempts.settlement,
    });
    try {
      await owner.beginConnect({ service, modeId: 'native-import' });
      await expect(owner.submitManual({ attemptId: 'attempt-import', fields: { source: 'native' } }))
        .resolves.toMatchObject({ status: 'connected', account });
      expect(createAccountId).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledOnce();
      expect(mutateCredential).toHaveBeenCalledOnce();
      expect(mutateCredentialHealth).toHaveBeenCalledOnce();
      expect(transactionApi.records.has('attempt-import')).toBe(false);
    } finally { owner.dispose(); }
  });

  it.each(['token', 'oauth'] as const)('settles another verified %s for the same provider account to the existing destination', async modeId => {
    const providerIdentity = { accountId: '123', organizationId: 'https://mastodon.example.test' };
    const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse(modeId === 'oauth' ? {
      id: modeId, kind: 'oauthAuthorizationCode', pkce: 'required', outcomeReconciliation: 'none',
      callbackUrl: 'https://mastodon.example.test/oauth/callback',
    } : {
      id: modeId, kind: 'manual', credentialOrigin: 'authentication', outcomeReconciliation: 'none',
      fields: [{ id: 'source', title: 'Source', schema: { type: 'string' }, secret: false }],
    });
    const credentials = { token: 'requesting-account', encryption: null };
    const transactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
      credentials, getAccountEncryptionMode: async () => 'plain', getMachineId: () => 'machine-1',
      now: () => 1_000, api: createConnectedAccountAttemptTransactionApiBoundary(), requestCurrentness: requestPlainCurrentness,
    });
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: account, authenticationModeId: modeId, status: 'connected', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0000000000000000000000', configurationReady: true,
      configurationRevision: null, scopes: [], providerIdentity,
    });
    const nextRevision = 'csr_1234567890123456789012';
    const mutateCredential = vi.fn(async ({ mutation }: Readonly<{ mutation: unknown }>) => {
      expect(QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutation)).toMatchObject({
        ref: account, expectedCredentialRevision: profile.credentialRevision,
        content: { t: 'plain', v: { v: 1, values: { token: 'second-verified-token' } } },
      });
      return { success: true as const, credentialRevision: nextRevision, configurationRevision: null };
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials, getAccountEncryptionMode: async () => 'plain', attemptTransactions: transactions,
      listProfiles: async ({ token, service: requested }) => {
        expect(token).toBe(credentials.token);
        return { service: requested, accounts: [
          { ...profile, ref: { service, accountId: 'a-other-person' }, providerIdentity: { ...providerIdentity, accountId: '456' } },
          { ...profile, ref: { service, accountId: 'a-other-instance' }, providerIdentity: { ...providerIdentity, organizationId: 'https://other.example.test' } },
          profile,
        ] };
      },
      readCredential: async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account, authenticationModeId: modeId, revisionSemantics: 'revisioned', credentialRevision: profile.credentialRevision,
        configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { token: 'first-verified-token' } } },
        metadata: { providerIdentity, scopes: [] },
      }),
      readConfiguration: async () => null, mutateCredential, mutateConfiguration: vi.fn(),
      mutateCredentialHealth: async () => ({ success: true as const, credentialRevision: nextRevision, configurationRevision: null }),
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const owner = createConnectedAccountAuthenticationAttemptOwner({
      createAttemptId: () => 'attempt-token', createAccountId: () => 'duplicate-account', now: () => 1_000,
      accounts: persistence.attempts.accounts,
      configuration: createConnectedAccountConfigurationOwner({ ...persistence.configuration, isRuntimeCurrent: () => true }),
      attemptAddresses: transactions.address, oauth: transactions.oauth, settlement: persistence.attempts.settlement,
      runtime: {
        admit: async () => ({ service, descriptor: mode, occurrenceId: 'generation-1', sourceCustody: managedCustody() }),
        isCurrent: () => true,
        async invoke({ context, operation }) {
          if (operation.kind === 'beginOAuth') {
            return { status: 'awaitingOAuthRedirect', authorizationUrl: 'https://mastodon.example.test/oauth/authorize' };
          }
          await context.attemptCredentials.set('token', 'second-verified-token');
          return { status: 'connected', providerIdentity, displayName: 'fixture', scopes: [] };
        },
      },
    });
    try {
      const attemptId = 'attempt-token';
      await owner.beginConnect({ service, modeId });
      if (modeId === 'oauth') {
        await expect(owner.read({ attemptId, waitForProviderStart: true })).resolves.toMatchObject({ status: 'awaitingOAuth' });
        const transaction = await transactions.oauth.read!(attemptId);
        if (!transaction) throw new Error('Expected an OAuth transaction');
        const { callbackUrl, state } = transaction.request;
        expect(await owner.completeOAuth({ attemptId, completion: { callbackUrl, state, code: 'fixture-code' } }))
          .toMatchObject({ status: 'connected', account });
      } else {
        expect(await owner.submitManual({ attemptId, fields: { source: 'fixture' } }))
          .toMatchObject({ status: 'connected', account });
      }
      expect(mutateCredential).toHaveBeenCalledOnce();
    } finally { owner.dispose(); }
  });

  it.each(['connected', 'refreshing', 'refresh_failed_retryable', 'needs_reauth', 'different', 'unknown', 'different-organization'] as const)(
    'finds an existing imported subject within its qualified service (%s)', async scenario => {
      const profile = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: account, authenticationModeId: 'native-import',
        status: scenario === 'refreshing' || scenario === 'refresh_failed_retryable' || scenario === 'needs_reauth' ? scenario : 'connected',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_1234567890123456789012',
        configurationReady: false, configurationRevision: null, expiresAt: null, scopes: [],
        ...(scenario === 'unknown' ? {} : { providerIdentity: {
          accountId: scenario === 'different' ? '456' : '123',
          ...(scenario === 'different-organization' ? { organizationId: 'other' } : {}),
        } }),
      });
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials: { token: 'fixture-token', encryption: null },
        getAccountEncryptionMode: async () => 'plain',
        listProfiles: async ({ service: requested }) => ({ service: requested, accounts: [
          { ...profile, ref: { service: { ...requested, localId: 'other-host' }, accountId: 'a-foreign' } },
          { ...profile, ref: { service: requested, accountId: 'z-account' } }, profile,
        ] }),
        readCredential: async ({ ref }) => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref, authenticationModeId: 'native-import', revisionSemantics: 'revisioned', credentialRevision: 'csr_1234567890123456789012',
          configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { accessToken: 'same-grant' } } },
          metadata: { providerIdentity: profile.providerIdentity, scopes: [] },
        }), readConfiguration: vi.fn(), mutateCredential: vi.fn(), mutateConfiguration: vi.fn(),
        secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
      });
      await expect(persistence.attempts.accounts.findByProviderIdentity?.({ service, providerIdentity: { accountId: '123' }, stagedCredentials: { accessToken: 'same-grant' } }))
        .resolves.toEqual(scenario === 'different' || scenario === 'unknown' || scenario === 'different-organization' ? null : profile);
    },
  );

  it('selects a public OAuth client only from one exact service declaration and its declared mode', async () => {
    const selected = { service, clientId: 'operator-client', scopesByMode: { oauth: ['profile.read'] } };
    const features = (clients: readonly {
      service: { pluginId: string; localId: string };
      clientId: string;
      scopesByMode: Readonly<Record<string, readonly string[] | null>>;
    }[]) => FeaturesResponseSchema.parse({
      features: {}, capabilities: { connectedServices: { publicOAuthClients: clients } },
    });
    let current = features([
      { ...selected, service: { ...service, localId: 'other' }, clientId: 'other-client' },
      selected,
    ]);
    let ready = true;
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: { token: 'token-1', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
      resolveServerFeaturesSnapshot: () => ready
        ? { status: 'ready', features: current }
        : { status: 'unsupported', reason: 'endpoint_missing' },
      readCredential: async () => null,
      readConfiguration: async () => null,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const read = persistence.configuration.readPublicOAuthClient;
    expect(await read?.({ service, modeId: 'oauth' })).toEqual({ clientId: 'operator-client', scopes: ['profile.read'] });
    expect(await read?.({ service: { ...service, pluginId: 'other.plugin' }, modeId: 'oauth' })).toBeNull();
    expect(await read?.({ service, modeId: 'unknown' })).toBeNull();
    expect(await read?.({ service, modeId: 'constructor' })).toBeNull();

    current = features([{ ...selected, scopesByMode: { oauth: null } }]);
    const declared = { service, modeId: 'oauth', defaultScopes: ['offline_access', 'openid'] };
    expect(await read?.(declared)).toEqual({ clientId: 'operator-client', scopes: declared.defaultScopes });
    expect(await read?.({ service, modeId: 'oauth' })).toBeNull();
    expect(await read?.({ ...declared, modeId: 'unknown' })).toBeNull();
    current = features([selected]);
    expect(await read?.(declared)).toEqual({ clientId: 'operator-client', scopes: ['profile.read'] });
    current = features([selected, { ...selected, clientId: 'conflicting-client' }]);
    expect(await read?.({ service, modeId: 'oauth' })).toBeNull();
    current = features([]);
    expect(await read?.({ service, modeId: 'oauth' })).toBeNull();
    current = features([selected]);
    ready = false;
    expect(await read?.({ service, modeId: 'oauth' })).toBeNull();
  });

  it('renews a confidential OAuth grant at the Home it was created for', async () => {
    const post = vi.spyOn(credentialAxios, 'post').mockResolvedValue({
      status: 200, data: { accessToken: 'access-two', refreshToken: 'refresh-one', expiresAtMs: 4_000 },
    });
    try {
      const persistence = runWithServerHttpBaseUrl('https://own-home.example', () =>
        createQualifiedConnectedAccountDaemonPersistence({
          credentials: { token: 'token-1', encryption: null },
          getAccountEncryptionMode: async () => 'plain',
          secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
        }));
      const grant = { kind: 'refreshToken' as const, refreshToken: 'refresh-one' };
      await expect(runWithServerHttpBaseUrl('https://other-home.example', async () =>
        await persistence.configuration.exchangeConfidentialOAuth?.({
          target: { kind: 'account', account: { service, accountId: 'work' }, modeId: 'oauth' }, clientId: 'home-client', grant,
        }))).resolves.toEqual({ accessToken: 'access-two', refreshToken: 'refresh-one', expiresAtMs: 4_000 });
      expect(post).toHaveBeenCalledExactlyOnceWith('https://own-home.example/v1/connect/qualified/oauth/token',
        { service, modeId: 'oauth', clientId: 'home-client', grant }, expect.anything());
    } finally {
      post.mockRestore();
    }
  });


  it.each([HAPPIER_CLOUD_ORIGIN, 'https://api-alpha.happier.dev'])(
    'keeps the confidential OAuth grant off the wire to %s', async home => {
      const post = vi.spyOn(credentialAxios, 'post').mockResolvedValue({
        status: 200, data: { accessToken: 'access-two', refreshToken: 'refresh-one', expiresAtMs: 4_000 },
      });
      try {
        const persistence = runWithServerHttpBaseUrl(home, () =>
          createQualifiedConnectedAccountDaemonPersistence({
            credentials: { token: 'token-1', encryption: null },
            getAccountEncryptionMode: async () => 'e2ee',
            secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
          }));
        const grants = [
          { kind: 'refreshToken' as const, refreshToken: 'fixture-refresh' },
          { kind: 'authorizationCode' as const, code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://own.example/return' },
        ];
        for (const grant of grants) {
          await expect.soft(runWithServerHttpBaseUrl('https://other-home.example', async () =>
            await persistence.configuration.exchangeConfidentialOAuth?.({
              target: { kind: 'account', account: { service, accountId: 'work' }, modeId: 'oauth' }, clientId: 'home-client', grant,
            }))).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
        }
        expect(post).not.toHaveBeenCalled();
      } finally {
        post.mockRestore();
      }
    },
  );

  it('refuses OAuth creation when durable transaction support is missing', async () => {
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: { token: 'token-1', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
      readCredential: async () => null,
      readConfiguration: async () => null,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    await expect(persistence.attempts.oauth.create({
      attemptId: 'attempt-no-durable', service,
      callbackUrl: 'https://accounts.example/oauth/callback',
      snapshot: {
        attemptId: 'attempt-no-durable', createdAtMs: 1_000, intent: 'connect', service,
        modeId: 'oauth', sourceCustody: managedCustody(), phase: 'starting', stagedCredentials: {},
        expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null,
        expectedConfigurationRevision: 'configuration-1',
      },
    })).rejects.toMatchObject({ code: 'connected_account_oauth_transaction_unavailable' });
  });

  it('keeps independent live attempt configurations beyond 64 until their owner closes them', async () => {
    const attemptTransactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
      credentials: { token: 'token-1', encryption: null }, getAccountEncryptionMode: async () => 'plain',
      requestCurrentness: requestPlainCurrentness,
      api: createConnectedAccountAttemptTransactionApiBoundary(),
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      attemptTransactions,
      credentials: { token: 'token-1', encryption: { type: 'dataKey', publicKey: new Uint8Array(32), machineKey: new Uint8Array(32) } },
      getAccountEncryptionMode: async () => 'plain',
      readCredential: async () => null,
      readConfiguration: async () => null,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const targets = [];
    for (let index = 0; index < 80; index += 1) {
      const attemptId = `attempt-${index}`;
      const target = { kind: 'attempt' as const, attemptId, service, modeId: 'oauth' };
      await attemptTransactions.address.acknowledge({ ...target, kind: 'oauth', phase: 'configurationRequired',
        createdAtMs: Date.now(), intent: 'connect' });
      const configured = await persistence.configuration.replace({ target, expectedRevision: null,
        replacement: { values: { tenant: 'acme' }, secretRefs: {} }, ...runtimeIdentity() });
      expect(configured.status).toBe('committed');
      if (configured.status !== 'committed') throw new Error('Expected attempt configuration');
      targets.push(target);
    }
    for (const target of targets) {
      expect(await persistence.configuration.read(target)).not.toBeNull();
      await attemptTransactions.address.clear(target.attemptId);
      await persistence.configuration.destroyAttempt(target.attemptId);
      expect(await persistence.configuration.read(target)).toBeNull();
    }
  });

  it('resolves shared Saved Secret references through the active Account catalog', async () => {
    resetActiveAccountSettingsSnapshotForTests();
    const resourceId = 'shared-resource-1';
    const secretRef = `happier:shared-secret:v1:${resourceId}`;
    commitActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({}),
      settingsVersion: 1,
      loadedAtMs: 100,
      settingsSecretsReadKeys: [],
      savedSecretResources: [{
        resourceId,
        ownerAccountId: 'owner-account',
        displayName: 'Shared configuration token',
        kind: 'token',
        encryptionMode: 'plain',
        revision: 1,
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId,
          mode: 'plain',
          content: {
            v: 1,
            name: 'Shared configuration token',
            kind: 'token',
            value: 'shared-token-value',
          },
        }),
        materialStatus: 'ready',
      }],
      scopeKey: 'account-a-scope',
    });

    const secrets = createActiveAccountSettingsConnectedAccountSecrets({ expectedScopeKey: 'account-a-scope' });
    await expect(secrets.has(secretRef)).resolves.toBe(true);
    await expect(secrets.read(secretRef)).resolves.toBe('shared-token-value');
    await expect(secrets.readMaterial!(secretRef)).resolves.toMatchObject({
      value: 'shared-token-value',
      fingerprint: expect.stringMatching(/^saved-secret-record:v1:/u),
    });

    resetActiveAccountSettingsSnapshotForTests();
  });

  it('keeps attempt secrets inline, target-bound, and inaccessible after destruction', async () => {
    const attemptTransactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
      credentials: { token: 'token-1', encryption: null }, getAccountEncryptionMode: async () => 'plain',
      requestCurrentness: requestPlainCurrentness,
      api: createConnectedAccountAttemptTransactionApiBoundary(),
    });
    const hasSavedSecret = vi.fn(async () => false);
    const readSavedSecret = vi.fn(async () => null);
    let revision = 0;
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      attemptTransactions,
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32).fill(3),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateCredential: vi.fn(),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: hasSavedSecret,
        read: readSavedSecret,
      },
      createConfigurationRevision: () => `configuration-${++revision}`,
    });
    const target = Object.freeze({
      kind: 'attempt' as const,
      attemptId: 'attempt-1',
      service,
      modeId: 'oauth',
    });

    await attemptTransactions.address.acknowledge({ ...target, kind: 'oauth', phase: 'configurationRequired',
      createdAtMs: Date.now(), intent: 'connect' });
    const committed = await persistence.configuration.replace({
      target,
      expectedRevision: null,
      replacement: {
        values: { tenant: 'acme' },
        secretRefs: {},
        secretValues: { clientSecret: 'attempt-secret' },
      },
      ...runtimeIdentity(),
    });
    expect(committed).toMatchObject({
      status: 'committed',
      record: {
        values: { tenant: 'acme' },
        secretRefs: {},
        secretValues: { clientSecret: 'attempt-secret' },
      },
    });
    if (committed.status !== 'committed') {
      throw new Error('Expected attempt configuration to commit');
    }
    await expect(persistence.configuration.read(target)).resolves.toEqual(
      committed.record,
    );
    await expect(persistence.configuration.read({
      ...target,
      service: { pluginId: 'other.accounts', localId: 'work' },
    })).resolves.toBeNull();
    await expect(persistence.configuration.read({
      ...target,
      modeId: 'device',
    })).resolves.toBeNull();
    await expect(persistence.configuration.replace({
      target: {
        ...target,
        service: { pluginId: 'other.accounts', localId: 'work' },
      },
      expectedRevision: committed.record.revision,
      replacement: {
        values: { tenant: 'other' },
        secretRefs: {},
        secretValues: { clientSecret: 'other-secret' },
      },
      ...runtimeIdentity(),
    })).resolves.toEqual({
      status: 'conflict',
      code: 'connected_account_configuration_changed',
    });
    await expect(persistence.configuration.replace({
      target: { ...target, attemptId: 'attempt-with-reference' },
      expectedRevision: null,
      replacement: {
        values: { tenant: 'acme' },
        secretRefs: { clientSecret: 'global-secret-id' },
      },
      ...runtimeIdentity(),
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_configuration_persistence_unavailable',
    });

    await attemptTransactions.address.clear(target.attemptId);
    await persistence.configuration.destroyAttempt(target.attemptId);
    await expect(persistence.configuration.read(target)).resolves.toBeNull();
    expect(hasSavedSecret).not.toHaveBeenCalled();
    expect(readSavedSecret).not.toHaveBeenCalled();
  });

  it('composes the injected device transaction owner used across daemon recreation', async () => {
    const api = createConnectedAccountAttemptTransactionApiBoundary();
    const transactionReads = vi.spyOn(api, 'read');
    const attemptTransactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
      credentials: { token: 'token-1', encryption: null },
      getAccountEncryptionMode: async () => 'plain', getMachineId: () => 'machine-1',
      requestCurrentness: requestPlainCurrentness,
      now: () => 1_000, api,
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateCredential: vi.fn(),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
      attemptTransactions,
    });
    const snapshot: ConnectedAccountDeviceTransactionSnapshot = Object.freeze({
      attemptId: 'attempt-device-1',
      createdAtMs: 1_000,
      intent: 'connect',
      service,
      modeId: 'device',
      sourceCustody: managedCustody('artifact-acme-1'),
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'configuration-1',
      expiresAtMs: 61_000,
      pollIntervalMs: 5_000,
      nextPollAtMs: 6_000,
      verificationUri: 'https://provider.example/device',
      userCode: 'ABCD',
      stagedCredentials: Object.freeze({
        deviceHandle: 'provider-device-handle',
      }),
      stagedAccountConfigurationContent: Object.freeze({
        values: Object.freeze({ tenant: 'acme-device' }),
        secretRefs: Object.freeze({}),
      }),
    });

    await persistence.attempts.deviceTransactions?.acknowledge(snapshot);
    expect(
      await persistence.attempts.deviceTransactions?.read('attempt-device-1'),
    ).toEqual(snapshot);
    transactionReads.mockClear();
    await expect(persistence.configuration.read({
      kind: 'attempt',
      attemptId: 'attempt-device-1',
      service,
      modeId: 'device',
    })).resolves.toEqual({
      revision: 'configuration-1',
      values: { tenant: 'acme-device' },
      secretRefs: {},
    });
    // One addressed record selects and seeds its canonical decoder, not an OAuth/device scan.
    expect(transactionReads).toHaveBeenCalledTimes(1);
    await persistence.attempts.deviceTransactions?.clear('attempt-device-1');
    expect(
      await persistence.attempts.deviceTransactions?.read('attempt-device-1'),
    ).toBeNull();
  });

  it('settles a lossless staged credential map through the qualified V4 CAS owner', async () => {
    const mutateCredential = vi.fn(async (input: Readonly<{
      token: string;
      mutation: unknown;
    }>) => {
      const mutation = input.mutation as QualifiedConnectedAccountCredentialMutationV4;
      const opened = openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential',
        accountMode: 'plain',
        envelope: mutation.content,
      });
      expect(QualifiedConnectedAccountCredentialPayloadV1Schema.parse(opened))
        .toEqual({
          v: 1,
          values: {
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
          },
        });
      expect(mutation).toMatchObject({
        ref: account,
        authenticationModeId: 'manual',
        directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
        contributionContractVersion: 'artifact-acme-1',
        expectedCredentialRevision: null,
        metadata: {
          providerIdentity: {
            accountId: 'provider-1',
            email: 'person@example.test',
          },
          displayName: 'Person',
          scopes: ['read', 'write'],
        },
      });
      return {
        success: true as const,
        credentialRevision: 'credential-1',
        configurationRevision: null,
      };
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: null,
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      mutateCredential,
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
      randomBytes: (length) => new Uint8Array(length).fill(7),
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service,
      accountId: account.accountId,
      authenticationModeId: 'manual',
      directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
      contributionContractVersion: 'artifact-acme-1',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: {
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
      },
      providerIdentity: {
        accountId: 'provider-1',
        email: 'person@example.test',
      },
      displayName: 'Person',
      scopes: ['read', 'write'],
    })).resolves.toEqual({
      status: 'connected',
      account,
    });
    expect(mutateCredential).toHaveBeenCalledTimes(1);
  });

  it('writes a qualified credential in the switched Account format through daemon settlement', async () => {
    const secret = new Uint8Array(32).fill(8);
    const material = { type: 'legacy' as const, secret };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint);
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(url).toEqual(expect.stringContaining('/v1/account/encryption/currentness'));
      return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 940,
        signingKeyFingerprint: null, contentKeyFingerprint, accountScopedWriteV2At: 940 } };
    });
    const mutateCredential = vi.fn(async (_input: Readonly<{ token: string; mutation: unknown }>) =>
      ({ success: true as const, credentialRevision: 'credential-1', configurationRevision: null }));
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: { token: 'token-1', encryption: material },
      getAccountEncryptionMode: async () => 'e2ee',
      mutateCredential,
      readCredential: async () => null,
      readConfiguration: async () => null,
      mutateConfiguration: vi.fn(),
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
      randomBytes: (length) => new Uint8Array(length).fill(7),
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service,
      accountId: account.accountId,
      authenticationModeId: 'manual',
      directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
      contributionContractVersion: 'artifact-acme-1',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1', refreshToken: 'refresh-1' },
      displayName: 'Person',
      scopes: [],
    })).resolves.toEqual({ status: 'connected', account });
    const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutateCredential.mock.calls[0]?.[0].mutation);
    expect(mutation.content).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
    expect(openQualifiedConnectedAccountContentEnvelope({
      kind: 'credential', accountMode: 'e2ee', envelope: mutation.content,
      material: { ...material, contentRoot: deriveAccountContentRootV2(secret) },
    })).toEqual({ v: 1, values: { accessToken: 'access-1', refreshToken: 'refresh-1' } });
  });

  it('writes a mapped built-in V4 credential with the exact old-CLI plaintext root', async () => {
    const builtInService = Object.freeze({
      pluginId: 'happier.voice.openai',
      localId: 'openai',
    });
    const builtInAccount = Object.freeze({
      service: builtInService,
      accountId: 'work',
    });
    const mutateCredential = vi.fn(async (input: Readonly<{
      token: string;
      mutation: unknown;
    }>) => {
      const mutation =
        QualifiedConnectedAccountCredentialMutationV4Schema.parse(
          input.mutation,
        );
      const plaintext = openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential',
        accountMode: 'plain',
        envelope: mutation.content,
      });
      expect(ReleasedCredentialRecordSchema.parse(plaintext))
        .toMatchObject({
          serviceId: 'openai',
          profileId: 'work',
          kind: 'token',
          token: { token: 'sk-test' },
        });
      return {
        success: true as const,
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: null,
      };
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      mutateCredential,
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
      now: () => 1_700_000_000_000,
      randomBytes: (length) => new Uint8Array(length).fill(7),
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service: builtInService,
      accountId: builtInAccount.accountId,
      authenticationModeId: 'api-key',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { apiKey: 'sk-test' },
      displayName: 'OpenAI',
      scopes: [],
    })).resolves.toEqual({
      status: 'connected',
      account: builtInAccount,
    });
    expect(mutateCredential).toHaveBeenCalledOnce();
  });

  it.each([
    {
      service: {
        pluginId: 'happier.agent.codex',
        localId: 'openai-codex',
      },
      legacyServiceId: 'openai-codex',
      authenticationModeId: 'oauth',
      stagedCredentials: {
        accessToken: 'codex-access',
        refreshToken: 'codex-refresh',
        idToken: 'codex-id',
        expiresAtMs: '1700100000000',
      },
    },
    {
      service: {
        pluginId: 'happier.voice.openai',
        localId: 'openai',
      },
      legacyServiceId: 'openai',
      authenticationModeId: 'api-key',
      stagedCredentials: { apiKey: 'openai-key' },
    },
    {
      service: {
        pluginId: 'happier.agent.claude',
        localId: 'anthropic',
      },
      legacyServiceId: 'anthropic',
      authenticationModeId: 'api-key',
      stagedCredentials: { token: 'anthropic-key' },
    },
    {
      service: {
        pluginId: 'happier.agent.claude',
        localId: 'claude-subscription',
      },
      legacyServiceId: 'claude-subscription',
      authenticationModeId: 'setup-token',
      stagedCredentials: { setupToken: 'claude-setup-token' },
    },
    {
      service: {
        pluginId: 'happier.agent.claude',
        localId: 'claude-subscription',
      },
      legacyServiceId: 'claude-subscription',
      authenticationModeId: 'oauth',
      stagedCredentials: {
        accessToken: 'claude-access',
        refreshToken: 'claude-refresh',
        expiresAtMs: '1700200000000',
      },
    },
    {
      service: {
        pluginId: 'happier.agent.gemini',
        localId: 'gemini-account',
      },
      legacyServiceId: 'gemini',
      authenticationModeId: 'api-key',
      stagedCredentials: { apiKey: 'gemini-key' },
    },
    {
      service: {
        pluginId: 'happier.scm.forge.github',
        localId: 'github-account',
      },
      legacyServiceId: 'github',
      authenticationModeId: 'fine-grained-pat',
      stagedCredentials: { token: 'github-token' },
    },
    {
      service: {
        pluginId: 'happier.scm.forge.bitbucket',
        localId: 'bitbucket-account',
      },
      legacyServiceId: 'bitbucket',
      authenticationModeId: 'manual',
      stagedCredentials: {
        identity: 'person@example.test',
        token: 'bitbucket-token',
      },
    },
  ] as const)(
    'writes $legacyServiceId/$authenticationModeId through the production V4 E2EE writer for the exact old CLI opener',
    async ({
      service: mappedService,
      legacyServiceId,
      authenticationModeId,
      stagedCredentials,
    }) => {
      const machineKey = new Uint8Array(32).fill(8);
      const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        expect(url).toEqual(expect.stringContaining('/v1/account/encryption/currentness'));
        return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
          accountScopedWriteV2At: null } };
      });
      const mutateCredential = vi.fn(async (input: Readonly<{
        token: string;
        mutation: unknown;
      }>) => {
        const mutation =
          QualifiedConnectedAccountCredentialMutationV4Schema.parse(
            input.mutation,
          );
        if (mutation.content.t !== 'encrypted') {
          throw new Error('test expected an encrypted V4 credential envelope');
        }
        const opened = openConnectedServiceCredentialCiphertext({
          material: { type: 'dataKey', machineKey },
          ciphertext: mutation.content.c,
        });
        expect(ReleasedCredentialRecordSchema.parse(opened?.value))
          .toMatchObject({
            serviceId: legacyServiceId,
            profileId: 'work',
          });
        return {
          success: true as const,
          credentialRevision: 'csr_1234567890123456789012',
          configurationRevision: null,
        };
      });
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials: {
          token: 'token-1',
          encryption: {
            type: 'dataKey',
            publicKey,
            machineKey,
          },
        },
        getAccountEncryptionMode:
          vi.fn(async (): Promise<'e2ee'> => 'e2ee'),
        mutateCredential,
        readCredential: vi.fn(async () => null),
        readConfiguration: vi.fn(async () => null),
        mutateConfiguration: vi.fn(),
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async () => false),
          read: vi.fn(async () => null),
        },
        now: () => 1_700_000_000_000,
        randomBytes: (length) => new Uint8Array(length).fill(7),
      });

      await expect(persistence.attempts.settlement.settle({
        intent: 'connect',
        service: mappedService,
        accountId: 'work',
        authenticationModeId,
        expectedCredentialRevision: null,
        expectedCredentialConfigurationRevision: null,
        expectedConfigurationRevision: 'unconfigured',
        sourceCustody: managedCustody(),
        stagedCredentials: retainStringValues(stagedCredentials),
        displayName: legacyServiceId,
        scopes: ['read', 'write'],
      })).resolves.toEqual({
        status: 'connected',
        account: {
          service: mappedService,
          accountId: 'work',
        },
      });
      expect(mutateCredential).toHaveBeenCalledOnce();
    },
  );

  it.each([
    null,
    'account-configuration-7',
  ] as const)(
    'settles reconnect with the captured account-configuration revision %s instead of the admitted service revision',
    async (configurationRevision) => {
      const credentialRevision = 'csr_1234567890123456789012';
      let recovered = false;
      const readCredential = vi.fn(async () => null);
      const mutateCredential = vi.fn(async (input: Readonly<{
        token: string;
        mutation: unknown;
      }>) => {
        expect(
          QualifiedConnectedAccountCredentialMutationV4Schema.parse(
            input.mutation,
          ),
        ).toMatchObject({
          ref: account,
          authenticationModeId: 'manual',
          expectedCredentialRevision: credentialRevision,
          expectedConfigurationRevision: configurationRevision,
          metadata: { authenticationProvenance: {
            authenticatedAt: 2_000, machine: { serverId: 'home-auth', machineId: 'machine-auth' },
          } },
        });
        return {
          success: true as const,
          credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
          configurationRevision,
        };
      });
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials: {
          token: 'token-1',
          encryption: {
            type: 'dataKey',
            publicKey: new Uint8Array(32),
            machineKey: new Uint8Array(32),
          },
        },
        getAccountEncryptionMode:
          vi.fn(async (): Promise<'plain'> => 'plain'),
        readCredential,
        readConfiguration: vi.fn(async () => null),
        mutateCredential,
        mutateCredentialHealth: async input => {
          expect(input).toEqual({ token: 'token-1', patch: { ref: account,
            expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', expectedConfigurationRevision: configurationRevision,
            health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: expect.any(Number) } } });
          recovered = true;
          return { success: true, credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationRevision };
        },
        mutateConfiguration: vi.fn(),
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async () => false),
          read: vi.fn(async () => null),
        },
      });

      await expect(persistence.attempts.settlement.settle({
        intent: 'reconnect',
        service,
        accountId: account.accountId,
        authenticationModeId: 'manual',
        expectedCredentialRevision: credentialRevision,
        expectedCredentialConfigurationRevision: configurationRevision,
        expectedConfigurationRevision: 'admitted-service-configuration',
        sourceCustody: managedCustody(),
        stagedCredentials: { token: 'new-token' },
        providerIdentity: { accountId: 'provider-account-1' },
        authenticationProvenance: {
          authenticatedAt: 2_000, machine: { serverId: 'home-auth', machineId: 'machine-auth' },
        },
        displayName: 'Person',
        scopes: ['read'],
      })).resolves.toEqual({
        status: 'connected',
        account,
      });
      expect(readCredential).not.toHaveBeenCalled();
      expect(mutateCredential).toHaveBeenCalledTimes(1);
      expect(recovered).toBe(true);
    },
  );

  it('fails closed when first-connect configuration settlement does not return an atomic configuration revision', async () => {
    const mutateConfiguration = vi.fn();
    const mutateCredential = vi.fn(async () => ({
      success: true as const,
      credentialRevision: 'csr_1234567890123456789012',
      configurationRevision: null,
    }));
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateCredential,
      mutateConfiguration,
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'configuration-1',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1' },
      stagedAccountConfigurationContent: {
        values: { tenant: 'acme' },
        secretRefs: {},
        secretValues: { clientSecret: 'attempt-secret' },
      },
      displayName: 'Person',
      scopes: [],
    })).rejects.toThrow(
      'Qualified Connected Account settlement did not commit the exact configuration basis',
    );
    expect(mutateCredential).toHaveBeenCalledOnce();
    expect(mutateConfiguration).not.toHaveBeenCalled();
  });

  it('returns a stale settlement conflict without a configuration or Account Settings side effect', async () => {
    const mutateConfiguration = vi.fn();
    const mutateCredential = vi.fn(async () => {
      const conflict = new Error('stale credential');
      Object.assign(conflict, { response: { status: 409 } });
      throw conflict;
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateCredential,
      mutateConfiguration,
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1' },
      displayName: 'Person',
      scopes: [],
    })).resolves.toEqual({
      status: 'conflict',
      code: 'connected_account_settlement_conflict',
    });
    expect(mutateCredential).toHaveBeenCalledOnce();
    expect(mutateConfiguration).not.toHaveBeenCalled();
  });

  it('preserves the server-named credential refusal instead of one settlement conflict', async () => {
    // Identity and authentication-mode mismatch are not CAS races: the caller
    // must be able to tell them apart from a stale write.
    for (const [serverCode, expected] of [
      [
        'connect_reconnect_provider_identity_mismatch',
        { status: 'conflict', code: 'connect_reconnect_provider_identity_mismatch' },
      ],
      [
        'connect_authentication_mode_mismatch',
        { status: 'conflict', code: 'connect_authentication_mode_mismatch' },
      ],
    ] as const) {
      const mutateConfiguration = vi.fn();
      const readCredential = vi.fn(async () => null);
      const mutateCredential = vi.fn(async () => {
        throw new QualifiedConnectedAccountCredentialConflictError(serverCode);
      });
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials: {
          token: 'token-1',
          encryption: {
            type: 'dataKey',
            publicKey: new Uint8Array(32),
            machineKey: new Uint8Array(32),
          },
        },
        getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
        readCredential,
        readConfiguration: vi.fn(async () => null),
        mutateCredential,
        mutateConfiguration,
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async () => false),
          read: vi.fn(async () => null),
        },
      });

      await expect(persistence.attempts.settlement.settle({
        intent: 'connect',
        service,
        accountId: account.accountId,
        authenticationModeId: 'oauth',
        expectedCredentialRevision: null,
        expectedCredentialConfigurationRevision: null,
        expectedConfigurationRevision: 'unconfigured',
        sourceCustody: managedCustody(),
        stagedCredentials: { accessToken: 'access-1' },
        displayName: 'Person',
        scopes: [],
      })).resolves.toEqual(expected);
      expect(mutateCredential).toHaveBeenCalledOnce();
      // A named refusal is terminal: no configuration write and no Account
      // Settings effect. One read asks whether the account is already connected;
      // it isn't, so the Home's own code stays.
      expect(readCredential).toHaveBeenCalledOnce();
      expect(mutateConfiguration).not.toHaveBeenCalled();
    }
  });

  it('rejects reconnect staging and account SavedSecret references before any credential effect', async () => {
    const mutateCredential = vi.fn();
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateCredential,
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });
    const common = {
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'configuration-1',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1' },
      displayName: 'Person',
      scopes: [],
    } as const;

    await expect(persistence.attempts.settlement.settle({
      ...common,
      intent: 'reconnect',
      expectedCredentialRevision: 'csr_1234567890123456789012',
      stagedAccountConfigurationContent: {
        values: { tenant: 'acme' },
        secretRefs: {},
        secretValues: { clientSecret: 'attempt-secret' },
      },
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_settlement_configuration_invalid',
    });
    await expect(persistence.attempts.settlement.settle({
      ...common,
      intent: 'connect',
      expectedCredentialRevision: null,
      stagedAccountConfigurationContent: {
        values: { tenant: 'acme' },
        secretRefs: { clientSecret: 'global-secret-id' },
      },
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_settlement_configuration_invalid',
    });
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it('reconciles a lost settlement acknowledgement from the exact committed credential and initial configuration', async () => {
    const readCredential = vi.fn(async () =>
      QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: 'configuration-1',
        content: {
          t: 'plain',
          v: {
            v: 1,
            values: {
              accessToken: 'access-1',
              refreshToken: 'refresh-1',
            },
          },
        },
        metadata: { displayName: 'Person', scopes: ['read'] },
        health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: 123 },
      }));
    const readConfiguration = vi.fn(async () =>
      QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
        target: { kind: 'account', ref: account },
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: 'configuration-1',
        configurationContent: {
          t: 'plain',
          v: {
            values: { endpoint: 'https://api.example.test' },
            secretRefs: {},
          },
        },
      }));
    const mutateCredential = vi.fn(async () => {
      throw new Error('acknowledgement lost after commit');
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential,
      readConfiguration,
      mutateCredential,
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: {
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
      },
      stagedAccountConfigurationContent: {
        values: { endpoint: 'https://api.example.test' },
        secretRefs: {},
      },
      displayName: 'Person',
      scopes: ['read'],
    })).resolves.toEqual({
      status: 'connected',
      account,
    });
    expect(mutateCredential).toHaveBeenCalledTimes(1);
    expect(readCredential).toHaveBeenCalledTimes(1);
    expect(readConfiguration).toHaveBeenCalledTimes(1);
  });

  it('reconciles an outcome-unknown retry conflict from the exact committed reconnect row', async () => {
    const oldCredential =
      QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0000000000000000000000',
        configurationRevision: null,
        content: {
          t: 'plain',
          v: { v: 1, values: { accessToken: 'old-access' } },
        },
        metadata: { scopes: [], authenticationProvenance: {
          authenticatedAt: 1_000, machine: { serverId: 'home-auth', machineId: 'machine-auth' },
        } },
      });
    const committedCredential =
      QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: null,
        content: {
          t: 'plain',
          v: { v: 1, values: { accessToken: 'access-1' } },
        },
        metadata: { displayName: 'Person', scopes: [], authenticationProvenance: {
          authenticatedAt: 1_000, machine: { serverId: 'home-auth', machineId: 'machine-auth' },
        } },
        health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: 456 },
      });
    const readCredential = vi.fn()
      .mockResolvedValueOnce(oldCredential)
      .mockResolvedValueOnce(committedCredential);
    const lostAcknowledgement =
      new Error('acknowledgement and first proof read lost');
    const staleRetry = Object.assign(
      new Error('the exact retry observed the committed revision'),
      { response: { status: 409 } },
    );
    const mutateCredential = vi.fn()
      .mockRejectedValueOnce(lostAcknowledgement)
      .mockRejectedValueOnce(staleRetry);
    let recovered = false;
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential,
      readConfiguration: vi.fn(async () => null),
      mutateCredential,
      mutateCredentialHealth: async input => {
        expect(input.patch).toEqual({ ref: account,
          expectedCredentialRevision: committedCredential.credentialRevision, expectedConfigurationRevision: null,
          health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: expect.any(Number) } });
        recovered = true;
        return { success: true, credentialRevision: 'csr_1234567890123456789012', configurationRevision: null };
      },
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });
    const request = {
      intent: 'reconnect' as const,
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: oldCredential.credentialRevision,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1' },
      displayName: 'Person',
      scopes: [],
    };

    await expect(
      persistence.attempts.settlement.settle(request),
    ).rejects.toThrow(lostAcknowledgement);
    expect(persistence.attempts.settlement.reconcile).toBeTypeOf('function');
    await expect(
      persistence.attempts.settlement.reconcile!(request),
    ).resolves.toEqual({
      status: 'connected',
      account,
    });
    expect(mutateCredential).toHaveBeenCalledTimes(1);
    expect(recovered).toBe(true);
    expect(readCredential).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      divergentBasis: 'prepared metadata',
      metadata: { displayName: 'Someone else', scopes: [] },
      configurationRevision: 'configuration-1',
    },
    {
      divergentBasis: 'non-staged configuration revision',
      metadata: { displayName: 'Person', scopes: [] },
      configurationRevision: 'configuration-2',
    },
  ])(
    'rejects an outcome-unknown retry when the committed $divergentBasis differs',
    async ({ metadata, configurationRevision }) => {
      const committedCredential =
        QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: account,
          authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned',
          credentialRevision: 'csr_1234567890123456789012',
          configurationRevision,
          content: {
            t: 'plain',
            v: { v: 1, values: { accessToken: 'access-1' } },
          },
          metadata,
        });
      const readCredential = vi.fn(async () => committedCredential);
      const mutateCredential = vi.fn(async () => {
        throw Object.assign(
          new Error('the exact retry observed a committed revision'),
          { response: { status: 409 } },
        );
      });
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials: {
          token: 'token-1',
          encryption: {
            type: 'dataKey',
            publicKey: new Uint8Array(32),
            machineKey: new Uint8Array(32),
          },
        },
        getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
        readCredential,
        readConfiguration: vi.fn(async () => null),
        mutateCredential,
        mutateConfiguration: vi.fn(),
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async () => false),
          read: vi.fn(async () => null),
        },
      });

      await expect(persistence.attempts.settlement.reconcile!({
        intent: 'reconnect',
        service,
        accountId: account.accountId,
        authenticationModeId: 'oauth',
        expectedCredentialRevision: 'csr_0000000000000000000000',
        expectedCredentialConfigurationRevision: 'configuration-1',
        expectedConfigurationRevision: 'configuration-1',
        sourceCustody: managedCustody(),
        stagedCredentials: { accessToken: 'access-1' },
        displayName: 'Person',
        scopes: [],
      })).resolves.toEqual({
        status: 'conflict',
        code: 'connected_account_settlement_conflict',
      });
      expect(mutateCredential).not.toHaveBeenCalled();
      expect(readCredential).toHaveBeenCalledTimes(1);
    },
  );

  it('retains an unknown settlement outcome when the reread cannot prove the staged bytes', async () => {
    const lostAcknowledgement = Object.assign(new Error('private acknowledgement access-1 token-1'), { code: 'ECONNABORTED' });
    const diagnostic = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const legacySnapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: account,
      authenticationModeId: 'oauth',
      revisionSemantics: 'legacy_unfenced',
      credentialRevision: null,
      configurationRevision: null,
      content: { t: 'plain', v: { v: 1, values: { accessToken: 'access-1' } } },
      metadata: { displayName: 'Person', scopes: [] },
    });
    const publications: unknown[] = [];
    // Axios is the Account HTTP boundary; keep the actual V4 codec and recovery owner.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body: unknown) => {
      expect(QualifiedConnectedAccountCredentialMutationV4Schema.parse(body)).toMatchObject({
        ref: account,
        authenticationModeId: 'oauth',
        expectedCredentialRevision: null,
      });
      throw lostAcknowledgement;
    });
    const get = vi.spyOn(axios, 'get');
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      onAccountSettled: async (settled) => { publications.push(settled); },
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    const request = {
      intent: 'connect' as const,
      service,
      accountId: account.accountId,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { accessToken: 'access-1' },
      displayName: 'Person',
      scopes: [],
    };
    try {
      for (const snapshot of [null, legacySnapshot]) {
        get.mockResolvedValueOnce({ status: snapshot ? 200 : 404, data: snapshot });
        await expect(persistence.attempts.settlement.settle(request)).rejects.toBe(lostAcknowledgement);
        expect(publications).toEqual([]);
      }
      expect(post).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenCalledTimes(2);
      expect(diagnostic.mock.calls.map(([, value]) => value)).toEqual([
        expect.objectContaining({ account, reconciliation: false, failedStage: 'credential_write',
          failureCode: 'ECONNABORTED', failureHttpStatus: null }),
        expect.objectContaining({ account, reconciliation: false, failedStage: 'credential_write',
          failureCode: 'ECONNABORTED', failureHttpStatus: null }),
      ]);
      expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private acknowledgement|access-1|token-1/);
    } finally {
      post.mockRestore();
      get.mockRestore();
      diagnostic.mockRestore();
    }
  });

  it('reads exact qualified account and account-configuration revisions', async () => {
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'manual',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: 'configuration-7',
        content: { t: 'plain', v: { v: 1, values: { token: 'secret' } } },
        metadata: { scopes: [] },
      })),
      readConfiguration: vi.fn(async () => QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
        target: { kind: 'account', ref: account },
        authenticationModeId: 'manual',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_1234567890123456789012',
        configurationRevision: 'configuration-7',
        configurationContent: {
          t: 'plain',
          v: {
            values: { endpoint: 'https://api.example.test' },
            secretRefs: {},
          },
        },
      })),
      mutateCredential: vi.fn(),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.accounts.readExact(account)).resolves.toEqual({
      account,
      authenticationModeId: 'manual',
      credentialRevision: 'csr_1234567890123456789012',
      configurationRevision: 'configuration-7',
    });
    await expect(persistence.configuration.read({
      kind: 'account',
      account,
      modeId: 'manual',
    })).resolves.toEqual({
      revision: 'configuration-7',
      values: { endpoint: 'https://api.example.test' },
      secretRefs: {},
    });
  });

  it('rejects an unfenced credential snapshot at the qualified attempt boundary', async () => {
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode: vi.fn(async (): Promise<'plain'> => 'plain'),
      readCredential: vi.fn(async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'manual',
        revisionSemantics: 'legacy_unfenced',
        credentialRevision: null,
        configurationRevision: null,
        content: { t: 'plain', v: { v: 1, values: { token: 'secret' } } },
        metadata: { scopes: [] },
      })),
      readConfiguration: vi.fn(async () => null),
      mutateCredential: vi.fn(),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.accounts.readExact(account)).resolves.toBeNull();
  });

  it.each(['plain', 'e2ee'] as const)(
    'stores %s account secrets only inside the exact opaque configuration row and rejects invalid storage shapes',
    async (accountMode) => {
      const material = {
        type: 'dataKey' as const,
        machineKey: new Uint8Array(32).fill(5),
      };
      const credentials = {
        token: 'token-1',
        encryption: {
          type: 'dataKey' as const,
          publicKey: nacl.box.keyPair.fromSecretKey(material.machineKey).publicKey,
          machineKey: material.machineKey,
        },
      };
      // An encrypted write asks the Home for the Account's current write rule first.
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        expect(url).toEqual(expect.stringContaining('/v1/account/encryption/currentness'));
        return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(credentials.encryption.publicKey),
          accountScopedWriteV2At: null } };
      });
      const credentialRevision = 'csr_1234567890123456789012';
      const credentialContent =
        accountMode === 'plain'
          ? sealQualifiedConnectedAccountContentEnvelope({
              kind: 'credential',
              accountMode: 'plain',
              payload: { v: 1, values: { accessToken: 'credential-secret' } },
              randomBytes: (length) => new Uint8Array(length).fill(7),
            })
          : sealQualifiedConnectedAccountContentEnvelope({
              writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
              kind: 'credential',
              accountMode: 'e2ee',
              material,
              payload: { v: 1, values: { accessToken: 'credential-secret' } },
              randomBytes: (length) => new Uint8Array(length).fill(7),
            });
      let storedConfigurationContent:
        ReturnType<
          typeof QualifiedConnectedAccountConfigurationPatchV4Schema.parse
        >['replacementContentEnvelope']
        | null = null;
      const mutateConfiguration = vi.fn(async (input: Readonly<{
        token: string;
        patch: unknown;
      }>) => {
        const patch =
          QualifiedConnectedAccountConfigurationPatchV4Schema.parse(input.patch);
        storedConfigurationContent = patch.replacementContentEnvelope;
        return {
          success: true as const,
          credentialRevision,
          configurationRevision: 'configuration-1',
        };
      });
      const readCredential = vi.fn(async () =>
        QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: account,
          authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned',
          credentialRevision,
          configurationRevision:
            storedConfigurationContent ? 'configuration-1' : null,
          content: credentialContent,
          metadata: { scopes: [] },
        }));
      const readConfiguration = vi.fn(async () => {
        if (!storedConfigurationContent) return null;
        return QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
          target: { kind: 'account', ref: account },
          authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned',
          credentialRevision,
          configurationRevision: 'configuration-1',
          configurationContent: storedConfigurationContent,
        });
      });
      const hasSavedSecret = vi.fn(async () => false);
      const readSavedSecret = vi.fn(async () => null);
      const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials,
        getAccountEncryptionMode:
          vi.fn(async (): Promise<typeof accountMode> => accountMode),
        readCredential,
        readConfiguration,
        mutateCredential: vi.fn(),
        mutateConfiguration,
        secrets: {
          admit: vi.fn(async () => undefined),
          has: hasSavedSecret,
          read: readSavedSecret,
        },
        randomBytes: (length) => new Uint8Array(length).fill(7),
      });
      const target = Object.freeze({
        kind: 'account' as const,
        account,
        modeId: 'oauth',
      });
      const replacement = Object.freeze({
        values: { tenant: 'acme' },
        secretRefs: {},
        secretValues: { clientSecret: 'account-secret' },
      });

      await expect(persistence.configuration.replace({
        target,
        expectedRevision: null,
        replacement,
        ...runtimeIdentity(),
      })).resolves.toEqual({
        status: 'committed',
        record: {
          revision: 'configuration-1',
          ...replacement,
        },
      });
      expect(mutateConfiguration).toHaveBeenCalledOnce();
      const storedPatch =
        QualifiedConnectedAccountConfigurationPatchV4Schema.parse(
          mutateConfiguration.mock.calls[0]![0].patch,
        );
      expect(storedPatch.replacementContentEnvelope.t).toBe(
        accountMode === 'plain' ? 'plain' : 'encrypted',
      );
      await expect(persistence.configuration.read(target)).resolves.toEqual({
        revision: 'configuration-1',
        ...replacement,
      });
      await expect(persistence.configuration.read({
        ...target,
        modeId: 'manual',
      })).resolves.toBeNull();
      expect(hasSavedSecret).not.toHaveBeenCalled();
      expect(readSavedSecret).not.toHaveBeenCalled();

      mutateConfiguration.mockRejectedValueOnce(Object.assign(new Error('private fixture response'), { code: 'ECONNRESET' }));
      const refused = await persistence.configuration.replace({
        target,
        expectedRevision: 'configuration-1',
        replacement,
        ...runtimeIdentity(),
      });
      expect(refused).toMatchObject({
        status: 'unavailable',
        code: 'connected_account_configuration_persistence_unavailable',
        diagnostic: { details: { failureCause: { phase: 'connected_account.configuration.account_write', errorCode: 'ECONNRESET' } } },
      });
      expect(JSON.stringify(refused)).not.toContain('private fixture response');

      storedConfigurationContent =
        accountMode === 'plain'
          ? sealQualifiedConnectedAccountContentEnvelope({
              kind: 'configuration',
              accountMode: 'plain',
              payload: {
                values: { tenant: 'acme' },
                secretRefs: { clientSecret: 'global-secret-id' },
              },
              randomBytes: (length) => new Uint8Array(length).fill(8),
            })
          : sealQualifiedConnectedAccountContentEnvelope({
              writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
              kind: 'configuration',
              accountMode: 'e2ee',
              material,
              payload: {
                values: { tenant: 'acme' },
                secretRefs: { clientSecret: 'global-secret-id' },
              },
              randomBytes: (length) => new Uint8Array(length).fill(8),
            });
      await expect(persistence.configuration.read(target)).rejects.toThrow(
        'Connected-account account and attempt configuration cannot contain SavedSecret references',
      );

      storedConfigurationContent =
        accountMode === 'plain'
          ? sealQualifiedConnectedAccountContentEnvelope({
              writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
              kind: 'configuration',
              accountMode: 'e2ee',
              material,
              payload: replacement,
              randomBytes: (length) => new Uint8Array(length).fill(9),
            })
          : sealQualifiedConnectedAccountContentEnvelope({
              kind: 'configuration',
              accountMode: 'plain',
              payload: replacement,
              randomBytes: (length) => new Uint8Array(length).fill(9),
            });
      await expect(persistence.configuration.read(target)).rejects.toThrow(
        'Connected-account configuration content does not match the persisted Account encryption mode',
      );

      await expect(persistence.configuration.replace({
        target,
        expectedRevision: 'configuration-1',
        replacement: {
          values: { tenant: 'acme' },
          secretRefs: { clientSecret: 'global-secret-id' },
        },
        ...runtimeIdentity(),
      })).resolves.toEqual({
        status: 'unavailable',
        code: 'connected_account_configuration_persistence_unavailable',
      });
      expect(mutateConfiguration).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    { pluginId: 'happier.voice.openai', localId: 'openai' },
    { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
  ])('refuses a credential settlement without advertised V4 for $pluginId/$localId', async (service) => {
    const mutateCredential = vi.fn();
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: { token: 'fixture', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: { connectedServices: { credentialDelete: { revisionGuard: true } } } }) }),
      mutateCredential,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    await expect(persistence.attempts.settlement.settle({
      intent: 'connect', service, accountId: 'work', authenticationModeId: 'api-key',
      expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured', sourceCustody: managedCustody(),
      stagedCredentials: { apiKey: 'fixture-key' }, displayName: 'Fixture', scopes: [],
    })).rejects.toMatchObject({ code: 'connected_account_capability_indeterminate' });
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it('rejects configured revisioned authentication before provider or credential effects', () => {
    const revisionedFeatures = FeaturesResponseSchema.parse({
      features: {},
      capabilities: {
        connectedServices: {
          credentialDelete: { revisionGuard: true },
        },
        session: {
          runtimeActivity: { protocolVersion: 2 },
          pendingInput: { protocolVersion: 1 },
          publisherAuthority: { protocolVersion: 1 },
        },
      },
    });
    const mutateCredential = vi.fn();
    const readCredential = vi.fn(async () => null);
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode:
        vi.fn(async (): Promise<'plain'> => 'plain'),
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: revisionedFeatures,
      }),
      mutateCredential,
      readCredential,
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });
    const builtInService = Object.freeze({
      pluginId: 'happier.voice.openai',
      localId: 'openai',
    });

    expect(() => persistence.attempts
      .assertAuthenticationActionAllowed?.({
        intent: 'connect',
        service: builtInService,
      })).toThrow(expect.objectContaining({ code: 'connected_account_capability_indeterminate' }));
    expect(() => persistence.attempts
      .assertAuthenticationActionAllowed?.({
        intent: 'connect',
        service: builtInService,
        configurationState: 'configured',
      })).toThrow(expect.objectContaining({
      code: 'connected_account_capability_indeterminate',
    }));
    expect(() => persistence.attempts
      .assertAuthenticationActionAllowed?.({
        intent: 'connect',
        service: builtInService,
        authenticationModeId: 'service-account',
        configurationState: 'unconfigured',
        authenticationModeCardinality: 'single',
      })).toThrow(expect.objectContaining({
        code: 'connected_account_capability_indeterminate',
      }));
    expect(readCredential).not.toHaveBeenCalled();
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it('rejects multi-mode revisioned authentication during begin preflight', () => {
    const revisionedFeatures = FeaturesResponseSchema.parse({
      features: {},
      capabilities: {
        connectedServices: {
          credentialDelete: { revisionGuard: true },
        },
        session: {
          runtimeActivity: { protocolVersion: 2 },
          pendingInput: { protocolVersion: 1 },
          publisherAuthority: { protocolVersion: 1 },
        },
      },
    });
    const mutateCredential = vi.fn();
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode:
        vi.fn(async (): Promise<'plain'> => 'plain'),
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: revisionedFeatures,
      }),
      mutateCredential,
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    expect(() => persistence.attempts
      .assertAuthenticationActionAllowed?.({
        intent: 'connect',
        service: {
          pluginId: 'happier.agent.gemini',
          localId: 'gemini-account',
        },
      })).toThrow(expect.objectContaining({
        code: 'connected_account_capability_indeterminate',
      }));
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it('rejects exact-old connect settlement before any credential read or mutation effect', async () => {
    const exactOldFeatures = FeaturesResponseSchema.parse({
      features: {
        sharing: {
          pendingQueueV2: { enabled: true },
        },
      },
      capabilities: {},
    });
    const readPlain = vi.fn(async () => null);
    const registerPlain = vi.fn();
    const mutateCredential = vi.fn();
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode:
        vi.fn(async (): Promise<'plain'> => 'plain'),
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: exactOldFeatures,
      }),
      resolveSessionSyncPendingInputServerContractResult: () => ({
        mode: 'released_server_v0_2_1',
        runtimeActivity: 'legacy',
        pendingInput: 'released_server_v0_2_1',
        publisherAuthority: 'indeterminate',
        sessionConnectionEpoch: 4,
        socket: { connected: true },
      }),
      mutateCredential,
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });
    const builtInService = Object.freeze({
      pluginId: 'happier.voice.openai',
      localId: 'openai',
    });

    expect(() => persistence.attempts
      .assertAuthenticationActionAllowed?.({
        intent: 'connect',
        service: builtInService,
      })).toThrow(expect.objectContaining({
        code: 'connected_account_capability_indeterminate',
      }));
    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service: builtInService,
      accountId: 'work',
      authenticationModeId: 'api-key',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { apiKey: 'sk-test' },
      displayName: 'OpenAI',
      scopes: [],
    })).rejects.toMatchObject({
        code: 'connected_account_capability_indeterminate',
    });
    expect(readPlain).not.toHaveBeenCalled();
    expect(registerPlain).not.toHaveBeenCalled();
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it('rejects a multi-mode built-in before either credential transport on an old peer', async () => {
    const revisionedFeatures = FeaturesResponseSchema.parse({
      features: {},
      capabilities: {
        connectedServices: {
          credentialDelete: { revisionGuard: true },
        },
      },
    });
    const mutateCredential = vi.fn();
    const registerPlain = vi.fn();
    const readPlain = vi.fn(async () => null);
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials: {
        token: 'token-1',
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(32),
          machineKey: new Uint8Array(32),
        },
      },
      getAccountEncryptionMode:
        vi.fn(async (): Promise<'plain'> => 'plain'),
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: revisionedFeatures,
      }),
      mutateCredential,
      readCredential: vi.fn(async () => null),
      readConfiguration: vi.fn(async () => null),
      mutateConfiguration: vi.fn(),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    });

    await expect(persistence.attempts.settlement.settle({
      intent: 'connect',
      service: {
        pluginId: 'happier.agent.claude',
        localId: 'claude-subscription',
      },
      accountId: 'work',
      authenticationModeId: 'setup-token',
      expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null,
      expectedConfigurationRevision: 'unconfigured',
      sourceCustody: managedCustody(),
      stagedCredentials: { setupToken: 'setup-token' },
      displayName: 'Claude',
      scopes: [],
    })).rejects.toMatchObject({
        code: 'connected_account_capability_indeterminate',
    });
    expect(mutateCredential).not.toHaveBeenCalled();
    expect(readPlain).not.toHaveBeenCalled();
    expect(registerPlain).not.toHaveBeenCalled();
  });

});
