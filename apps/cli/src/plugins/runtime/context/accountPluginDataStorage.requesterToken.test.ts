import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import {
  API_TOKEN_FULL_GRANT_V1,
  normalizePluginAccountCollectionContractV1,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';

import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import {
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from '@happier-dev/protocol';
import { createAccountPluginDataStorageHost } from './accountPluginDataStorage';

const PLUGIN_ID = 'happier.database';
const definition = {
  id: 'saved-queries',
  schemaVersion: 1,
  schema: {
    type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64 },
      status: { type: 'string', enum: ['open', 'closed'] },
    },
    required: ['id', 'status'],
    additionalProperties: false,
  },
  rowIdField: 'id',
  serverReadable: ['status'],
  indexes: [
    { id: 'by-status', fields: [{ field: 'status', direction: 'asc' as const }] },
  ],
  uiQueries: [],
  relations: [],
  identityFields: [],
} satisfies PluginAccountCollectionDefinition;
const contract = normalizePluginAccountCollectionContractV1({
  pluginId: PLUGIN_ID,
  contribution: { ...definition, migrations: [] },
});
const serverIdentityId = 'srv_token-home';
const home = 'https://token-home.test';
const requester = 'token-requester';
const target = { kind: 'machine' as const, machineId: 'machine-local' };

function tokenRoot(
  mode: 'plain' | 'e2ee',
): ExternalActionExecutionAuthorizationV1 {
  return {
    v: 1,
    token: 'token-root-proof',
    binding: {
      accountId: requester,
      principalId: requester,
      credentialId: '33333333-3333-4333-8333-333333333333',
      grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: mode,
      serverIdentityId,
      machineId: target.machineId,
      custodianAccountId: 'daemon-owner',
      installationId: 'installation',
      actionId: 'action.invoke',
      contributedActionId: `${PLUGIN_ID}/actions/queries/list`,
      requestId: 'token-request',
      requestEnvelopeDigest: 'e'.repeat(43),
      target,
    },
    requesterHttpProjection: {
      accountId: requester,
      serverId: 'home',
      serverIdentityId,
      serverHttpBaseUrl: home,
      accountEncryptionMode: mode,
      isCurrent: async () => true,
      createRequestHeaders: async (request) =>
        request.effectActionId === 'action.invoke'
          ? { 'x-requester-root': `${request.method} ${request.path}` }
          : null,
    },
  } as ExternalActionExecutionAuthorizationV1;
}

/** Home HTTP is the boundary; requester selection, signing choice, codec and storage stay real. */
function bindStorage(
  authorization: ExternalActionExecutionAuthorizationV1,
  mode: 'plain' | 'e2ee',
  machineKey?: Uint8Array,
) {
  const seen: Array<
    Readonly<{ method: string; path: string; headers: Record<string, string> }>
  > = [];
  const readCredentials = vi.fn(async () => ({
    token: 'installed-custodian',
    encryption: null,
  }));
  const currentness = () => {
    if (mode === 'plain')
      return {
        mode: 'plain',
        version: 4,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        updatedAt: 1,
        recipientEnvelopeReadiness: {
          status: 'unavailable',
          reason: 'plain_account',
        },
      };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'dataKey', machineKey: machineKey! },
      dataKeyPublicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey!)
        .publicKey,
    });
    return {
      mode: 'e2ee',
      version: 4,
      signingKeyFingerprint: null,
      updatedAt: 1,
      contentKeyFingerprint:
        convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          snapshot.contentPublicKeyFingerprint,
        ),
      recipientEnvelopeReadiness: { status: 'available' },
    };
  };
  vi.spyOn(axios, 'get').mockImplementation(
    async (url: string, config?: { headers?: Record<string, string> }) => {
      const path = new URL(url).pathname;
      seen.push({ method: 'GET', path, headers: config?.headers ?? {} });
      if (path !== '/v1/account/encryption/currentness')
        throw new Error(`Unexpected GET ${path}`);
      return { status: 200, data: currentness() };
    },
  );
  const host = createAccountPluginDataStorageHost({
    contracts: [contract],
    readCredentials,
    isCurrentAccount: () => true,
    resolveAccountScopeKey: () => 'installed-scope',
    resolveBaseUrl: () => 'https://installed-home.test',
    http: {
      get: async (url, config) => {
        const path = new URL(url).pathname;
        seen.push({
          method: 'GET',
          path,
          headers: (config as { headers: Record<string, string> }).headers,
        });
        return { status: 200, data: { status: 'absent' } };
      },
      post: async (url, _body, config) => {
        const path = new URL(url).pathname;
        seen.push({
          method: 'POST',
          path,
          headers: (config as { headers: Record<string, string> }).headers,
        });
        return {
          status: 200,
          data: path.endsWith('/query')
            ? { rows: [], changeCursor: 1 }
            : { row: null, absenceEpoch: 0 },
        };
      },
    },
  });
  const account = host.bind({
    pluginId: PLUGIN_ID,
    occurrenceId: '1',
    signal: new AbortController().signal,
    isOccurrenceCurrent: () => true,
    requester: {
      externalActionContext: {
        authority: 'account_automation',
        serverId: 'home',
        serverIdentityId,
        actionRequestId: 'token-request',
        externalActionExecutionAuthorization: authorization,
        externalActionTarget: target,
      },
    },
  });
  if (!account) throw new Error('Expected Account Data binding');
  return { account, seen, readCredentials };
}

describe('Account Data for an API-token root', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the requester's own Collection and KV through the admitted plain projection, never the custodian", async () => {
    const authorization = tokenRoot('plain');
    Object.defineProperty(authorization, 'requesterAccountProjection', {
      enumerable: false,
      value: Object.freeze({
        accountId: requester,
        serverId: 'home',
        accountEncryptionMode: 'plain',
        isCurrent: async () => true,
        projectAccountRowCipher: createProjectAccountRowCipherV1({
          mode: 'plain',
        }),
        readArtifact: async () => null,
      }),
    });
    const { account, seen, readCredentials } = bindStorage(
      authorization,
      'plain',
    );
    await expect(
      account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }),
    ).resolves.toMatchObject({ rows: [] });
    await expect(account.kv.get('capture')).resolves.toBeNull();
    expect(readCredentials).not.toHaveBeenCalled();
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request.headers.Authorization).toBeUndefined();
      expect(request.headers['x-requester-root']).toBe(
        `${request.method} ${request.path}`,
      );
    }
    expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual(
      expect.arrayContaining([
        'POST /v1/plugins/data/query',
        `GET /v1/account/plugin-storage/${PLUGIN_ID}`,
      ]),
    );
  });

  it("opens the requester's encrypted Collection with the token's projected content key", async () => {
    const machineKey = new Uint8Array(32).fill(31);
    const contentPublicKey = encodeBase64(
      tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
    );
    const wrappingSecret = new Uint8Array(32).fill(9);
    const authorization = tokenRoot('e2ee');
    const binding = authorization.binding as Extract<
      typeof authorization.binding,
      { credentialId: string }
    >;
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({
      context: {
        serverIdentityId,
        accountId: requester,
        tokenId: binding.credentialId,
        contentPublicKey,
      },
      wrappingSecret,
      contentPrivateKey: machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(2),
    });
    vi.spyOn(axios, 'request').mockResolvedValue({
      status: 200,
      data: {
        v: 1,
        accountId: requester,
        tokenId: binding.credentialId,
        encryptionAccess,
      },
    });
    const retire = retainApiTokenDeploymentContentAccess(authorization, {
      contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
    });
    const custody =
      await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      expect(custody).not.toBeNull();
      const { account, seen, readCredentials } = bindStorage(
        authorization,
        'e2ee',
        machineKey,
      );
      await expect(
        account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }),
      ).resolves.toMatchObject({ rows: [] });
      expect(readCredentials).not.toHaveBeenCalled();
      expect(
        seen.every((request) => request.headers.Authorization === undefined),
      ).toBe(true);
    } finally {
      custody?.dispose();
      retire();
    }
  });

  it.each([
    [
      'no admitted content projection',
      (root: ExternalActionExecutionAuthorizationV1) => root,
    ],
    [
      'a projection for another person',
      (root: ExternalActionExecutionAuthorizationV1) =>
        Object.defineProperty(root, 'requesterAccountProjection', {
          enumerable: false,
          value: Object.freeze({
            accountId: 'other-person',
            serverId: 'home',
            accountEncryptionMode: 'plain',
            isCurrent: async () => true,
            projectAccountRowCipher: createProjectAccountRowCipherV1({
              mode: 'plain',
            }),
            readArtifact: async () => null,
          }),
        }),
    ],
  ])(
    'refuses %s with the typed requester material cause and no request',
    async (_case, shape) => {
      const { account, seen, readCredentials } = bindStorage(
        shape(tokenRoot('plain')),
        'plain',
      );
      await expect(
        account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }),
      ).rejects.toMatchObject({
        code: 'requester_account_material_unavailable',
      });
      await expect(account.kv.get('capture')).rejects.toMatchObject({
        code: 'requester_account_material_unavailable',
      });
      expect(seen).toEqual([]);
      expect(readCredentials).not.toHaveBeenCalled();
    },
  );
});
