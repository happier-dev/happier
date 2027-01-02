import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { doesExternalActionConsumeRequesterAccountContentV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext, sealExternalActionTransportCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import * as serverProfiles from '@/server/serverProfiles';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { AUTHORING_MEMORY_ACCOUNT_SCOPED_BLOB_KIND_V1, AUTHORING_MEMORY_ROUTE_V1, buildProjectLastOpenedMemoryKeyV1 } from '@happier-dev/protocol/account/authoringMemory';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { readProjectLastOpenedMemoryMap } from '@/workspaces/projectLastOpenedMemory';
import { USAGE_COACH_APPLY_ACTION_ID } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { admitOwnAccountAction, hasAdmittedRequesterApiTokenContentCustody, prepareApiTokenDeploymentAccountProjection, readRequesterActionCredentialRefusal, readRequesterDeploymentArtifactStore, readRequesterTokenAccountKvCredentials } from './requesterAccountActionProjection';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => {
  vi.restoreAllMocks();
});

const accountId = 'account-owner';
const tokenId = '11111111-1111-4111-8111-111111111111';

const contentPrivateKey = new Uint8Array(32).fill(9);
const wrappingSecret = new Uint8Array(32).fill(3);
const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey);

function createTokenRoot(options?: Readonly<{
  actionId?: string;
  grant?: ApiTokenGrantV1;
  source?: Parameters<typeof retainApiTokenDeploymentContentAccess>[2];
}>) {
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    ...ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'signed-execution',
      binding: {
        serverIdentityId: 'srv_home',
        accountId,
        principalId: accountId,
        credentialId: tokenId,
        grant: options?.grant ?? API_TOKEN_FULL_GRANT_V1,
        accountEncryptionMode: 'e2ee',
        machineId: 'machine-a',
        installationId: 'installation-a',
        custodianAccountId: accountId,
        actionId: options?.actionId ?? 'action.invoke',
        requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine-a' },
      },
    }),
    requesterHttpProjection: {
      accountId,
      serverId: 'srv_home',
      serverIdentityId: 'srv_home',
      serverHttpBaseUrl: 'https://token.test',
      accountEncryptionMode: 'e2ee',
      isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
    },
  };
  const release = retainApiTokenDeploymentContentAccess(authorization, {
    contentPublicKey,
    wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
  }, options?.source);
  return { authorization, release };
}

describe('token content custody keeps Home’s typed encryption-access refusal', () => {
  it.each([
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [
      409,
      { error: 'api_token_encryption_stale' },
      'api_token_encryption_stale',
    ],
    [
      409,
      { error: 'api_token_encryption_unavailable' },
      'api_token_encryption_unavailable',
    ],
  ] as const)(
    'refuses with the typed cause when encryption access answers %i',
    async (status, data, errorCode) => {
      const { authorization, release } = createTokenRoot();
      vi.spyOn(axios, 'request').mockImplementation(async (request) => {
        if (
          new URL(String(request.url)).pathname ===
          '/v1/auth/api-tokens/encryption-access'
        )
          return { status, data };
        throw new Error('Unexpected requester HTTP read');
      });
      try {
        const refused = await prepareApiTokenDeploymentAccountProjection(
          authorization,
        ).then(() => null, (error: unknown) => error);
        expect(parseActionExecuteFailure(refused)).toMatchObject({
          ok: false,
          errorCode,
        });
        expect(authorization.requesterAccountProjection).toBeUndefined();
      } finally {
        release();
      }
    },
  );
});

it.each([
  ['workflow.run.wait', { runId: '4c4a99bb-98a8-4295-9158-11dce09e76eb', conditions: ['terminal'] }],
  ['workflow.run.invocations.list', { runId: '4c4a99bb-98a8-4295-9158-11dce09e76eb', includeContent: true }],
] as const)('permits the proven limited token to use %s on its own computer', async (actionId, input) => {
  const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } };
  const { authorization, release } = createTokenRoot({ actionId, grant });
  const refusal = { ok: false as const, error: 'client_required', errorCode: 'client_required' };
  const credentials = { token: 'fixture', encryption: null, encryptionUnavailable: refusal };
  const fallback = () => readRequesterActionCredentialRefusal(credentials, actionId, input, authorization);
  try {
    expect(fallback()).toEqual(refusal);
    // The sealed-call admission boundary already verified this Action and this computer.
    const admitted = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, {
      metadataOnly: true,
      limitedToken: { request: { input: JSON.parse(JSON.stringify(input)) }, invocationKey: new Uint8Array(32),
        recipientTokenId: tokenId, recipientPublicKey: contentPublicKey, keylessSessionStatusTarget: undefined },
    });
    try {
      expect(admitted).not.toBeNull();
      expect(fallback()).toBeUndefined();
      expect(readRequesterActionCredentialRefusal(credentials, 'workflow.run.get', { runId: input.runId }, authorization)).toEqual(refusal);
    } finally { admitted?.dispose(); }
  } finally { release(); }
});

describe('v2 PAT content custody', () => {
  it('opens remembered repository Workflow trust for the API token requester after an additive Home currentness answer', async () => {
    const contentRoot = new Uint8Array(32).fill(51);
    const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
    const serverId = 'srv_home';
    const baseUrl = 'https://token.test';
    await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: baseUrl });
    const material = { type: 'contentRoot' as const, contentRoot };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const currentness = await createAccountSealCurrentnessFixture({
      token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: { type: 'dataKey', machineKey: contentPrivateKey,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey, contentRoot },
    }, serverId);
    const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
      context: { serverIdentityId: serverId, accountId, tokenId, contentPublicKey, accountXWingPublicKey },
      wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
    });
    const { authorization, release } = createTokenRoot({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      source: { resolveAccountId: () => accountId, contentRoot, requestCiphertext: sealExternalActionTransportCiphertext({
        material, framing: writePolicy, payload: {}, randomBytes: tweetnacl.randomBytes,
      }) },
    });
    const project = { serverId, projectId: 'ledger' };
    const value = { project, digestsByPath: { '.happier/workflows/ci.yaml': 'a'.repeat(64) } };
    const content = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, material, writePolicy,
      payload: value, randomBytes: tweetnacl.randomBytes,
    }) };
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      if (url === `${baseUrl}/v1/auth/api-tokens/encryption-access`) {
        return { status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } };
      }
      expect(url).toBe(`${baseUrl}${ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1}`);
      return { status: 200, data: { ...currentness, accountScopedWriteV2At: 1, laterCurrentnessHint: true } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      expect(url).toBe(`${baseUrl}${PROJECT_TRUST_ROUTE_V1}/read`);
      expect(body).toEqual({ project, purpose: 'workflows' });
      expect(config?.headers?.['x-test-root']).toBe('signed');
      return { status: 200, data: { status: 'present', revision: 3, content } };
    });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      expect(custody).not.toBeNull();
      const trust = createProjectSetupTrustClient({ serverHttpBaseUrl: baseUrl, authorization });
      await expect(trust.readWorkflowTrust(project)).resolves.toEqual({ ...value, expectedRevision: 3 });
    } finally { custody?.dispose(); release(); }
  });

  it.each([
    { localAccountId: accountId, limited: false, accepted: true },
    { localAccountId: 'other-account', limited: false, accepted: false },
    { localAccountId: accountId, limited: true, accepted: false },
  ])('admits only own unrestricted custody ($localAccountId, limited=$limited)', async ({ localAccountId, limited, accepted }) => {
    const contentRoot = new Uint8Array(32).fill(51);
    const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
    const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
      context: { serverIdentityId: 'srv_home', accountId, tokenId, contentPublicKey, accountXWingPublicKey },
      wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
    });
    const requestCiphertext = sealExternalActionTransportCiphertext({
      material: { type: 'contentRoot', contentRoot },
      framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      payload: {}, randomBytes: tweetnacl.randomBytes,
    });
    const { authorization, release } = createTokenRoot({
      ...(limited ? { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['action.invoke'] } } } : {}),
      source: { resolveAccountId: () => localAccountId, contentRoot, requestCiphertext },
    });
    vi.spyOn(axios, 'request').mockResolvedValue({
      status: 200, data: { v: 1, accountId, tokenId, encryptionAccess },
    });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      if (!accepted) {
        expect(custody).toBeNull();
        expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
        return;
      }
      expect(custody).not.toBeNull();
      const material = readRequesterTokenAccountKvCredentials(authorization)?.encryption;
      expect(material).toMatchObject({ type: 'dataKey', machineKey: contentPrivateKey, contentRoot });
      custody?.dispose();
      expect(material).toMatchObject({ machineKey: new Uint8Array(32), contentRoot: new Uint8Array(32) });
      expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
      expect(contentRoot).toEqual(new Uint8Array(32).fill(51));
    } finally { custody?.dispose(); release(); }
  });

  it.each([
    { requesterAccountId: accountId, limited: false, accepted: true },
    { requesterAccountId: 'other-account', limited: false, accepted: false },
    { requesterAccountId: accountId, limited: true, accepted: false },
  ])('opens admitted Coach Apply evidence only for the matching full-grant requester (%j)',
    async ({ requesterAccountId, limited, accepted }) => {
      const input = { query: normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, session: 'session' }),
        evidenceKey: 'current-finding' };
      const contentRoot = new Uint8Array(32).fill(51);
      const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
      const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
        context: { serverIdentityId: 'srv_home', accountId, tokenId, contentPublicKey, accountXWingPublicKey },
        wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
      });
      const { authorization, release } = createTokenRoot({
        actionId: USAGE_COACH_APPLY_ACTION_ID,
        ...(limited ? { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [USAGE_COACH_APPLY_ACTION_ID] } } } : {}),
        source: { resolveAccountId: () => requesterAccountId, contentRoot, requestCiphertext: sealExternalActionTransportCiphertext({
          material: { type: 'contentRoot', contentRoot },
          framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          payload: input, randomBytes: tweetnacl.randomBytes,
        }) },
      });
      vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } });
      const consumesContent = doesExternalActionConsumeRequesterAccountContentV1({ actionId: authorization.binding.actionId,
        target: authorization.binding.target, input });
      const custody = await prepareApiTokenDeploymentAccountProjection(authorization, undefined,
        consumesContent ? undefined : { metadataOnly: true });
      try {
        expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(accepted);
      } finally { custody?.dispose(); release(); }
    });

  it.each([
    { intent: 'attach', requesterAccountId: accountId, accepted: true },
    { intent: 'attach', requesterAccountId: 'other-account', accepted: false },
    { intent: 'rename', requesterAccountId: accountId, accepted: false },
  ] as const)('opens requester custody only when Source $intent consumes the matching Account’s content',
    async ({ intent, requesterAccountId, accepted }) => {
      const serverId = 'srv_home';
      const input = { serverId, sourceId: 'source', expectedRevision: 1,
        patch: intent === 'rename' ? { name: 'Renamed' } : { attachment: { kind: 'attach', attachment: {
          purpose: 'setup', ref: { kind: 'doc', artifactId: 'setup', serverId },
          contentRevision: { headerVersion: 1, bodyVersion: 1 },
        } } },
      };
      const contentRoot = new Uint8Array(32).fill(51);
      const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
      const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
        context: { serverIdentityId: serverId, accountId, tokenId, contentPublicKey, accountXWingPublicKey },
        wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
      });
      const { authorization, release } = createTokenRoot({
        actionId: PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
        source: { resolveAccountId: () => requesterAccountId, contentRoot, requestCiphertext: sealExternalActionTransportCiphertext({
          material: { type: 'contentRoot', contentRoot },
          framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          payload: input, randomBytes: tweetnacl.randomBytes,
        }) },
      });
      vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } });
      const consumesContent = doesExternalActionConsumeRequesterAccountContentV1({ actionId: authorization.binding.actionId,
        target: authorization.binding.target, input });
      const custody = await prepareApiTokenDeploymentAccountProjection(authorization, undefined,
        consumesContent ? undefined : { metadataOnly: true });
      try {
        expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(accepted);
      } finally { custody?.dispose(); release(); }
    });
});

it('reads the original Plain MCP requester’s Project recency through its signed Account transport', async () => {
  const { authorization: root, release } = createTokenRoot({ actionId: 'projects.list' });
  const key = buildProjectLastOpenedMemoryKeyV1({ serverId: 'srv_home', projectKey: 'requester-project' });
  const createRequestHeaders = vi.fn(async () => ({ 'x-test-root': 'signed' }));
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    ...root,
    binding: { ...root.binding, accountEncryptionMode: 'plain', homeMcp: true },
    requesterHttpProjection: { ...root.requesterHttpProjection!, accountEncryptionMode: 'plain', createRequestHeaders },
  };
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    expect(url).toBe(`https://token.test${AUTHORING_MEMORY_ROUTE_V1}`);
    expect(options?.headers).toMatchObject({ 'x-test-root': 'signed' });
    expect(options?.headers).not.toHaveProperty('Authorization');
    return { status: 200, data: { rows: [{ key, revision: 1, content: { t: 'plain', v: 42 } }] } };
  });
  const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
  const read = () => readProjectLastOpenedMemoryMap({ authorization, effectActionId: 'projects.list' });
  try {
    expect(custody).not.toBeNull();
    await expect(read()).resolves.toEqual(new Map([[key, 42]]));
    expect(createRequestHeaders).toHaveBeenCalledWith({
      effectActionId: 'projects.list', method: 'GET', path: AUTHORING_MEMORY_ROUTE_V1,
    });
  } finally { custody?.dispose(); release(); }
  await expect(read()).rejects.toMatchObject({ code: 'authoring_memory_unavailable' });
});

it.each(['proven', 'widened', 'missing-root', 'held', 'held-unchanged', 'held-with-removed-ask', 'held-with-changed-base', 'held-with-added-action'] as const)(
  'opens consented Project content only with the proven rules (%s)', async scenario => {
  const contentRoot = new Uint8Array(32).fill(17);
  const material = { type: 'contentRoot', contentRoot } as const;
  const held = scenario.startsWith('held');
  const approvalProfile = { profileId: 'project-profile', profileRevision: { headerVersion: 1, bodyVersion: 1 } };
  const actionPolicy = { 'projects.list': { approvalRequiredSurfaces: ['mcp' as const] } };
  const grant: ApiTokenGrantV1 = {
    ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: [], ids: held ? ['projects.list', 'session.status.get'] : ['projects.list'] },
    ...(held ? { approvalProfile, actionPolicy } : {}),
    oauth: { resource: 'https://token.test/mcp', scope: 'mcp:tools', encryptedContent: 'via_home' as const },
  };
  const { authorization, release } = createTokenRoot({
    actionId: 'projects.list',
    grant: {
      ...grant,
      actions: { families: [], ids: scenario === 'widened' || scenario === 'held-with-added-action'
        ? ['projects.list', 'session.spawn_new'] : scenario === 'held-unchanged' ? grant.actions!.ids : ['projects.list'] },
      ...(held ? { approvalProfileUpdating: true } : {}),
      ...(scenario === 'held-with-removed-ask' ? { actionPolicy: {} } : {}),
      oauth: { ...grant.oauth!, ...(held && scenario !== 'held-unchanged' ? { profileProofRules: {
        actions: scenario === 'held-with-changed-base' ? { families: [], ids: ['projects.list'] } : grant.actions, actionPolicy,
      } } : {}), encryptedContentProof: createRemoteAssistantConsentProofV2({
        accountContentRoot: contentRoot, serverIdentityId: 'srv_home', accountId, tokenId, grant,
      }) },
    },
  });
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true };
  const key = buildProjectLastOpenedMemoryKeyV1({ serverId: 'srv_home', projectKey: 'requester-project' });
  const ciphertext = sealAccountScopedBlobCiphertext({
    kind: AUTHORING_MEMORY_ACCOUNT_SCOPED_BLOB_KIND_V1, material,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    payload: { key, value: 42 }, randomBytes: tweetnacl.randomBytes,
  });
  const readRows = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    expect(url).toBe(`https://token.test${AUTHORING_MEMORY_ROUTE_V1}`);
    expect(options?.headers).toMatchObject({ 'x-test-root': 'signed' });
    expect(options?.headers).not.toHaveProperty('Authorization');
    return { status: 200, data: { rows: [{ key, revision: 1, content: { t: 'encrypted', c: ciphertext } }] } };
  });
  const prepare = async (metadataOnly?: true) => {
    const admitted = await admitOwnAccountAction({ binding: authorization.binding, installedAccountId: accountId,
      receivingCustody: {
        ...testAccountActionCustody,
        readInstalledAccountKeys: async () => ({ token: 'installed', encryption: scenario === 'missing-root'
          ? { type: 'dataKey', machineKey: contentPrivateKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey }
          : { type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32).fill(18) } }),
      } });
    return prepareApiTokenDeploymentAccountProjection(authorization, undefined, {
      metadataOnly, ...(admitted ? { openedOwnAccountRoot: admitted } : {}),
    });
  };
  if (scenario !== 'proven' && scenario !== 'held' && scenario !== 'held-unchanged') {
    await expect(prepare()).rejects.toMatchObject({ code: scenario === 'missing-root' ? 're_link_required' : 'client_required' });
    if (scenario === 'missing-root') {
      await expect(prepare(true)).rejects.toMatchObject({ code: 're_link_required' });
    }
    expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(false);
    expect(readRows).not.toHaveBeenCalled();
    return;
  }
  const custody = await prepare();
  try {
    expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(true);
    await expect(readProjectLastOpenedMemoryMap({ authorization, effectActionId: 'projects.list' })).resolves.toEqual(new Map([[key, 42]]));
    expect(readRows).toHaveBeenCalledTimes(1);
  } finally { custody?.dispose(); }
});

it('keeps metadata-only MCP custody out of credential-backed content callers', async () => {
  const { authorization, release } = createTokenRoot();
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true };
  const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
  try {
    expect(custody).not.toBeNull();
    expect(authorization.requesterAccountProjection).toMatchObject({ accountId, accountEncryptionMode: 'e2ee' });
    expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
    expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(false);
  } finally { custody?.dispose(); }
});

it('preserves the typed E2EE Home MCP refusal when opening stored Project rows without consent', async () => {
  const { authorization, release } = createTokenRoot({ actionId: 'projects.list' });
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true };
  const key = { kind: 'workspace-ref', serverId: 'srv_home', id: 'requester-project' } as const;
  const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee',
    material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(17) },
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    randomBytes: tweetnacl.randomBytes,
  });
  const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {
    status: 'listed', coverage: 'complete', rows: [{ key, revision: 1, content: cipher.seal({ key,
      value: { id: key.id, serverId: key.serverId, machineId: 'machine-a', rootPath: '/work/requester', createdAtMs: 1 },
    }) }],
  } });
  const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
  try {
    await expect(readProjectAccountRows({ authorization, effectActionId: 'projects.list',
      selection: { kinds: ['workspace-ref'], serverId: 'srv_home' },
    })).rejects.toMatchObject({ ok: false, errorCode: 'e2ee_machine_required' });
    expect(post).toHaveBeenCalledWith('https://token.test/v1/account/project-rows/list',
      { kinds: ['workspace-ref'], serverId: 'srv_home' }, expect.objectContaining({
        headers: expect.objectContaining({ 'x-test-root': 'signed' }),
      }));
  } finally { custody?.dispose(); }
});

it.each([
  { sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' } },
  { workflowActionOrigin: { runId: 'requester-run', requestId: 'request' } },
] as const)('keeps the typed E2EE MCP content refusal for an originated root (%j)', async origin => {
  const { authorization, release } = createTokenRoot();
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true, ...origin };
  const failure = await prepareApiTokenDeploymentAccountProjection(authorization).then(() => null, (error: unknown) => error);
  expect(parseActionExecuteFailure(failure)).toMatchObject({ ok: false, errorCode: 'e2ee_machine_required' });
  expect(authorization.requesterAccountProjection).toBeUndefined();
  expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
});

describe('requester Artifact Home custody', () => {
  const requesterHome = 'srv_home';
  const receiverHome = 'srv_receiver';

  it.each([
    { activeHome: receiverHome, proofHome: requesterHome, accepted: true },
    { activeHome: null, proofHome: requesterHome, accepted: true },
    { activeHome: receiverHome, proofHome: receiverHome, accepted: false },
  ])('uses the admitted Home with active Home $activeHome and seal proof from $proofHome',
    async ({ activeHome, proofHome, accepted }) => {
      vi.spyOn(serverProfiles, 'resolveServerProfileHomeIdentityId').mockResolvedValue(activeHome);
      const contentRoot = new Uint8Array(32).fill(51);
      const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
      const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
        context: { serverIdentityId: requesterHome, accountId, tokenId, contentPublicKey, accountXWingPublicKey },
        wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
      });
      const { authorization, release } = createTokenRoot({
        source: {
          resolveAccountId: () => accountId, contentRoot,
          requestCiphertext: sealExternalActionTransportCiphertext({
            material: { type: 'contentRoot', contentRoot },
            framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            payload: {}, randomBytes: tweetnacl.randomBytes,
          }),
        },
      });
      const http = authorization.requesterHttpProjection!;
      const currentness = await createAccountSealCurrentnessFixture({
        token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey,
          machineKey: contentPrivateKey, contentRoot },
      }, proofHome);
      vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(request.url).toBe(`${http.serverHttpBaseUrl}/v1/auth/api-tokens/encryption-access`);
        return { status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } };
      });
      const artifactId = 'private-requester-artifact';
      const input = { artifactId, header: { title: 'Private Artifact' }, body: 'Private content',
        authorizationHeaders: async () => ({ 'x-test-root': 'signed' }) };
      let stored: Record<string, unknown> | undefined;
      const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        expect(config?.headers?.['x-test-root']).toBe('signed');
        if (url === `${http.serverHttpBaseUrl}/v1/account/encryption/currentness?recipient=seal`) {
          return { status: 200, data: currentness };
        }
        expect(url).toBe(`${http.serverHttpBaseUrl}/v1/artifacts/${artifactId}`);
        return { status: stored ? 200 : 404, data: stored };
      });
      const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        expect(url).toBe(`${http.serverHttpBaseUrl}/v1/artifacts`);
        expect(config?.headers?.['x-test-root']).toBe('signed');
        const mutation = readCarrierMutation(body);
        expect(mutation).toMatchObject({ id: artifactId, header: expect.any(String), body: expect.any(String) });
        expect(mutation.header).not.toContain(input.header.title);
        expect(mutation.body).not.toContain(input.body);
        stored = { ...mutation, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: stored };
      });
      try {
        const foreign = { ...authorization, requesterHttpProjection: { ...http, accountId: 'foreign-account' } };
        await expect(prepareApiTokenDeploymentAccountProjection(foreign)).resolves.toBeNull();
        expect(readRequesterDeploymentArtifactStore(foreign)).toBeNull();

        const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
        if (!custody) throw new Error('Expected the requester’s Artifact custody');
        try {
          const store = readRequesterDeploymentArtifactStore(authorization);
          if (!store) throw new Error('Expected the requester’s Artifact store');
          await runWithServerHttpBaseUrl(http.serverHttpBaseUrl, async () => {
            if (!accepted) {
              await expect(store.create(input)).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
              expect(writes).not.toHaveBeenCalled();
              expect(reads).toHaveBeenCalledWith(
                `${http.serverHttpBaseUrl}/v1/account/encryption/currentness?recipient=seal`,
                expect.anything(),
              );
              return;
            }
            await expect(store.create(input)).resolves.toMatchObject({ artifactId });
            const read = authorization.requesterAccountProjection?.readArtifact;
            if (!read) throw new Error('Expected the requester’s Artifact reader');
            const ref = { kind: 'doc' as const, artifactId, serverId: requesterHome };
            await expect(read(ref, { authorization: { ...authorization, binding: {
              ...authorization.binding, accountId: 'foreign-account',
            } } })).resolves.toBeNull();
            await expect(read(ref, { authorization })).resolves.toMatchObject({
              artifactId, document: { header: input.header, body: input.body },
            });
          });
        } finally {
          custody.dispose();
        }
      } finally {
        release();
      }
    });
});
