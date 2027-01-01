import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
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
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PLUGIN_COLLECTION_GET_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';

import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol';

import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import {
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from '@happier-dev/protocol';
import { readSignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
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
type HomeDataRefusal = (
  method: 'GET' | 'POST',
  url: string,
) => Readonly<{ status: number; data: unknown }> | null;

function bindStorage(
  authorization: ExternalActionExecutionAuthorizationV1,
  mode: 'plain' | 'e2ee',
  machineKey?: Uint8Array,
  refuse: HomeDataRefusal = () => null,
  refuseCurrentness: HomeDataRefusal = () => null,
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
    async (url: string, config) => {
      const path = new URL(url).pathname;
      seen.push({ method: 'GET', path, headers: readTextHeaders(config?.headers) });
      if (path !== '/v1/account/encryption/currentness')
        throw new Error(`Unexpected GET ${path}`);
      return refuseCurrentness('GET', url) ?? { status: 200, data: currentness() };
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
        return refuse('GET', url) ?? { status: 200, data: { status: 'absent' } };
      },
      post: async (url, _body, config) => {
        const path = new URL(url).pathname;
        seen.push({
          method: 'POST',
          path,
          headers: (config as { headers: Record<string, string> }).headers,
        });
        const refused = refuse('POST', url);
        if (refused) return refused;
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

  it.each([['plain', 'plain'], ['e2ee', 'plain']] as const)(
    'writes for a token admitted as %s only while the Home still reports that mode (%s)', async (admittedMode, reportedMode) => {
    const authorization = tokenRoot(admittedMode);
    Object.defineProperty(authorization, 'requesterAccountProjection', {
      enumerable: false,
      value: Object.freeze({
        accountId: requester, serverId: 'home', accountEncryptionMode: admittedMode, isCurrent: async () => true,
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain' }), readArtifact: async () => null,
      }),
    });
    const { account, seen } = bindStorage(authorization, reportedMode, undefined, (method, url) => {
      const path = new URL(url).pathname;
      if (method !== 'POST') return null;
      if (path.endsWith('/mutate')) return { status: 200, data: { status: 'updated', changeCursor: 1,
        results: [{ rowId: 'query-1', revision: 1, deleted: false }] } };
      return path.includes('/plugin-storage/') ? { status: 200, data: { status: 'updated', revision: 1 } } : null;
    });
    const row = account.collection(definition).put({ id: 'query-1', status: 'open' }, { expectedRevision: 'absent' });
    const value = account.kv.set('capture', { on: true }, { expectedVersion: 'absent' });
    if (admittedMode === reportedMode) {
      await expect(row).resolves.toMatchObject({ revision: 1 });
      await expect(value).resolves.toBeDefined();
      return;
    }
    await expect(row).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
    await expect(value).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
    expect(seen.filter(request => request.method === 'POST')).toEqual([]);
  });

  it("passes Home's typed scope refusal of a target-restricted token's Account Data through as credential_scope_denied", async () => {
    // Home's signed-child purpose answers a target-restricted grant's plugin Account Data request
    // with this payload (externalActionAccountTransportPurpose.sqlite.integration.spec.ts).
    const scopeDenied = {
      status: 403,
      data: {
        error: 'credential_scope_denied',
        authorizationRefusal: 'credential_action_admission',
        details: { reason: 'target_not_granted' },
      },
    };
    const withPlainProjection = () => {
      const authorization = tokenRoot('plain');
      Object.defineProperty(authorization, 'requesterAccountProjection', {
        enumerable: false,
        value: Object.freeze({
          accountId: requester,
          serverId: 'home',
          accountEncryptionMode: 'plain',
          isCurrent: async () => true,
          projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain' }),
          readArtifact: async () => null,
        }),
      });
      return authorization;
    };
    const denied = { code: 'credential_scope_denied', details: { reason: 'target_not_granted' } };

    // Every read is refused: the Collection query and the KV read carry the typed cause.
    const reads = bindStorage(withPlainProjection(), 'plain', undefined, () => scopeDenied);
    await expect(
      reads.account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }),
    ).rejects.toMatchObject(denied);
    await expect(reads.account.kv.get('capture')).rejects.toMatchObject(denied);

    // The credential transport throws Home's typed refusal instead of returning the response.
    const thrown = bindStorage(withPlainProjection(), 'plain', undefined, (_method, url) => {
      throw readSignedHomeAuthorizationHttpError(403, scopeDenied.data, url);
    });
    await expect(thrown.account.kv.get('capture')).rejects.toMatchObject(denied);

    // A refused KV write is a known refusal, not an unknown outcome.
    const writes = bindStorage(withPlainProjection(), 'plain', undefined, (method) =>
      method === 'POST' ? scopeDenied : null);
    await expect(writes.account.kv.set('capture', { on: true }, { expectedVersion: 'absent' })).rejects.toMatchObject(denied);
  });

  it.each(['signed refusal', 'projected refusal', 'unavailable'] as const)(
    'stops Account Data before storage when currentness returns %s',
    async outcome => {
      const authorization = tokenRoot('plain');
      Object.defineProperty(authorization, 'requesterAccountProjection', {
        enumerable: false,
        value: Object.freeze({
          accountId: requester,
          serverId: 'home',
          accountEncryptionMode: 'plain',
          isCurrent: async () => true,
          projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain' }),
          readArtifact: async () => null,
        }),
      });
      const failureCause = {
        phase: 'dispatch.authorization.credential_action_admission',
        errorClass: 'HttpStatusError',
        errorCode: 'credential_scope_denied',
        httpStatus: 403,
      };
      const data = {
        error: 'credential_scope_denied',
        authorizationRefusal: 'credential_action_admission',
        details: { reason: 'target_not_granted' },
        failureCause,
      };
      const { account, seen } = bindStorage(authorization, 'plain', undefined, undefined, (_method, url) => {
        if (outcome === 'signed refusal') throw readSignedHomeAuthorizationHttpError(403, data, url);
        if (outcome === 'unavailable') return { status: 503, data: { error: 'unavailable' } };
        return { status: 403, data };
      });
      const expected = outcome === 'unavailable'
        ? { code: 'plugin_account_storage_unavailable', retryable: true }
        : {
          code: 'credential_scope_denied', retryable: false, details: data.details,
          data: { failureCause, effectAttempted: false },
        };
      await expect(account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }))
        .rejects.toMatchObject(expected);
      await expect(account.kv.get('capture')).rejects.toMatchObject(expected);
      expect(seen.map(({ method, path }) => [method, path])).toEqual([
        ['GET', '/v1/account/encryption/currentness'],
        ['GET', '/v1/account/encryption/currentness'],
      ]);
    },
  );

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

  it.each(['direct', 'workbench'] as const)("serves an E2EE PAT action.invoke root's KV and Collection through the daemon's real signer and projection (%s)", async occurrence => {
    // Producers as the daemon ingress runs them for a PAT `action.invoke` root:
    // the real signed requester HTTP projection, the real token content
    // projection, the verified-requester carrier, and the plugin seed's
    // requester shape. Only Home HTTP and the Machine key are boundaries.
    const machineKey = new Uint8Array(32).fill(31);
    const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(9);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(5));
    const installationId = 'installation';
    const { requesterHttpProjection: _stub, ...wire } = tokenRoot('e2ee');
    const series = WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1;
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(occurrence === 'direct' ? wire : {
      ...wire, binding: { ...wire.binding, contributedActionId: `${series.pluginId}/actions/${series.localId}` },
    });
    const binding = root.binding as Extract<typeof root.binding, { credentialId: string }>;
    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: root, serverId: 'home',
      serverIdentityId, serverHttpBaseUrl: home, target, installationId, privateKey: installation.secretKey,
      rootAdmitted: true, resolvedTargetAdmitted: true, isCurrent: async () => true });
    if (!projected) throw new Error('Expected the requester HTTP projection');
    let admitted: ExternalActionExecutionAuthorizationV1 = Object.defineProperties({ ...projected },
      Object.getOwnPropertyDescriptors(projected));
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({
      context: { serverIdentityId, accountId: requester, tokenId: binding.credentialId, contentPublicKey },
      wrappingSecret, contentPrivateKey: machineKey, randomBytes: (length) => new Uint8Array(length).fill(2),
    });
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200,
      data: { v: 1, accountId: requester, tokenId: binding.credentialId, encryptionAccess } });
    const retire = retainApiTokenDeploymentContentAccess(admitted, {
      contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
    const custody = await prepareApiTokenDeploymentAccountProjection(admitted);
    expect(custody).not.toBeNull();
    admitted = retainVerifiedExternalActionRequester({ authorization: admitted, isCurrent: async () => true });

    // At the HTTP boundary the signature must identify the consumer of the
    // Collection. Currentness continues to use the original Action.
    const refused: string[] = [];
    const admit = (method: string, path: string, headers: Record<string, string>, body?: string) => {
      const parsed = body === undefined ? undefined : JSON.parse(body) as unknown;
      const effectActionId = occurrence === 'workbench' && path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1
        ? DATABASE_STATEMENT_RUN_ACTION_ID_V1 : 'action.invoke';
      const signed = headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === root.token
        && headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] === effectActionId
        && verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId, target,
          installationId, requestId: binding.requestId, method, path, ...(parsed === undefined ? {} : { body: parsed }),
          publicKey: installation.publicKey, signature: headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? '' });
      if (!signed || headers.Authorization !== undefined) refused.push(`${method} ${path}`);
      return signed && headers.Authorization === undefined;
    };
    const unauthorized = { status: 401, data: { error: 'invalid_token' } };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
      const path = new URL(url).pathname;
      if (path !== '/v1/account/encryption/currentness') throw new Error(`Unexpected GET ${path}`);
      if (!admit('GET', path, readTextHeaders(config?.headers))) return unauthorized;
      const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey }, dataKeyPublicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey });
      return { status: 200, data: { mode: 'e2ee', version: 4, signingKeyFingerprint: null, updatedAt: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          snapshot.contentPublicKeyFingerprint),
        recipientEnvelopeReadiness: { status: 'available' } } };
    });
    const readCredentials = vi.fn(async () => ({ token: 'installed-custodian', encryption: null }));
    const host = createAccountPluginDataStorageHost({
      contracts: [contract], readCredentials, isCurrentAccount: () => true,
      resolveAccountScopeKey: () => 'installed-scope', resolveBaseUrl: () => 'https://installed-home.test',
      http: {
        get: async (url, config) => {
          const path = new URL(url).pathname;
          return admit('GET', path, (config as { headers: Record<string, string> }).headers)
            ? { status: 200, data: { status: 'absent' } } : unauthorized;
        },
        post: async (url, body, config) => {
          const path = new URL(url).pathname;
          if (!admit('POST', path, (config as { headers: Record<string, string> }).headers, body as string)) return unauthorized;
          return { status: 200, data: path.endsWith('/query') ? { rows: [], changeCursor: 1 } : { row: null, absenceEpoch: 0 } };
        },
      },
    });
    // The plugin seed's requester, as the committed contributed-Action owner projects it.
    const externalActionContext = {
      authority: 'account_automation' as const, serverId: 'home', serverIdentityId, actionRequestId: binding.requestId,
      externalActionCredential: { accountId: requester, principalId: requester, credentialId: binding.credentialId,
        grant: binding.grant, authority: 'account_automation' as const },
      externalActionExecutionAuthorization: admitted, externalActionTarget: target,
    };
    const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal: new AbortController().signal,
      ...(occurrence === 'workbench' ? { consumerId: DATABASE_STATEMENT_RUN_ACTION_ID_V1 } : {}),
      isOccurrenceCurrent: () => true,
      requester: { accountId: requester, externalActionContext, agentCaller: false,
        approvalContext: { authority: 'account_automation', surface: 'api', serverId: 'home', serverIdentityId,
          actionRequestId: binding.requestId, externalActionCredential: externalActionContext.externalActionCredential,
          externalActionExecutionAuthorization: admitted, externalActionTarget: target } },
    });
    if (!account) throw new Error('Expected Account Data binding');
    try {
      if (occurrence === 'workbench') {
        await expect(account.collection(definition).get('saved-query')).resolves.toBeNull();
      } else {
        await expect(account.kv.get('capture')).resolves.toBeNull();
        await expect(account.collection(definition).query({ index: 'by-status', prefix: ['open'], order: 'asc' }))
          .resolves.toMatchObject({ rows: [] });
      }
      expect(refused).toEqual([]);
      expect(readCredentials).not.toHaveBeenCalled();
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

function readTextHeaders(headers: object | undefined): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) if (typeof value === 'string') text[name] = value;
  return text;
}
