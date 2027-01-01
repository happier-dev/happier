import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { accountSettingsParse, createActionExecutor, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
} from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionDeps } from '../createCliActionDeps';

const actionId = 'artifact.public_link.join';
const recipient = 'recipient';
const installed = 'installed';
const origin = 'http://artifact-join.home.test';
const serverIdentityId = 'join-home';
const path = '/v1/artifact-signed-in-links/lookup/join';
const caller = { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 1 } as const;
const target = { kind: 'machine', machineId: 'agent-host' } as const;
const installationId = 'agent-installation';
const secret = 'a'.repeat(43);
const openingSecret = { ref: formatSharedSavedSecretRefV1('opening'), resourceRevision: 1 };
const input = { lookupId: 'lookup', openingSecret };
const receipt = { artifactId: 'document', authorAccountId: 'author', follow: true };
const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
const isCurrent = async () => true;
const credentialsFor = (id: string) => ({
  token: `fixture.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.fixture`, encryption: null,
});
const requester = credentialsFor(recipient);
const daemon = credentialsFor(installed);
const snapshotFor = (token: string) => ({ source: 'network' as const, settings: accountSettingsParse({}),
  settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) });
const operationFor = (credentials: ReturnType<typeof credentialsFor>) => createInvocationSavedSecretOperationContextV1({
  credentials, snapshot: snapshotFor(credentials.token), serverHttpBaseUrl: origin, isCurrent,
});
const requestId = 'open-artifact';
const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-join', binding: {
  serverIdentityId, accountId: recipient, custodianAccountId: installed, authentication: { kind: 'account', tokenEpoch: 1 },
  accountEncryptionMode: 'plain', machineId: target.machineId, installationId, actionId, requestId,
  requestEnvelopeDigest: 'A'.repeat(43), target,
  sessionActionOrigin: { v: 1, requestId, caller, sourceTurnId: 'agent-turn', callerPermissionMode: 'yolo',
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } },
  sessionActionSource: { machineId: target.machineId, installationId },
} });

function joinHome(options: Readonly<{ direct?: 'cli' | 'mcp'; forbidden?: true; returnedRecipient?: string }> = {}) {
  const app = fastify();
  const signing = installationKeyPairFixture();
  const materialReaders: string[] = [];
  const joins: { method: string; body: unknown }[] = [];
  const wireBodies: unknown[] = [];
  app.get('/v1/account/encryption/currentness', async () => currentness);
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.get('/v1/account/saved-secrets/resources/materials', async (request, reply) => {
    const account = request.headers.authorization === `Bearer ${requester.token}` ? recipient
      : request.headers.authorization === `Bearer ${daemon.token}` ? installed : null;
    if (!account) return reply.code(403).send({ error: 'action_forbidden' });
    materialReaders.push(account);
    // The installed Account has its own identically named Saved Secret. A fallback would succeed.
    return { resources: options.forbidden && account === recipient ? [] : [{
      resourceId: 'opening', encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref: openingSecret.ref, source: 'shared_resource', relationship: 'owner', name: 'Opening', kind: 'token',
        ownerAccountId: account, revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: { t: 'plain', v: { v: 1, name: 'Opening', kind: 'token', value: secret } },
    }] };
  });
  app.route({ method: ['GET', 'POST'], url: path, handler: async (request, reply) => {
    wireBodies.push(request.body);
    const frame = decodeExternalActionHttpBodyV1(request.body);
    const method = request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1
      ? 'GET' : request.method;
    if (options.direct) {
      if (request.headers.authorization !== `Bearer ${requester.token}`) return reply.code(403).send({ error: 'action_forbidden' });
    } else if (request.headers.authorization || !frame || frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== signed.token
        || !verifyExternalActionMachineRequestV1({ authorizationToken: signed.token, effectActionId: actionId, target,
          installationId, requestId, method, path, body: frame.body,
          signature: String(frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: signing.publicKey })) {
      return reply.code(403).send({ error: 'action_forbidden' });
    }
    joins.push({ method, body: options.direct ? request.body : frame?.body });
    if (method === 'POST') return { artifactId: 'document', ownerAccountId: 'author', access: 'view' };
    return { artifactId: 'document', authorAccountId: 'author', recipientAccountId: options.returnedRecipient ?? recipient,
      recipientContentKey: { status: 'unavailable', reason: 'plain_account' }, subject: { kind: 'artifact', id: 'document' },
      encryptionMode: 'plain', encryptedDataKey: null, keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
      content: { kind: 'artifact', header: encodePlainArtifactStoredContent({ title: 'Shared document' }),
        body: encodePlainArtifactStoredContent({ body: 'Private document' }), headerVersion: 1, bodyVersion: 1 } };
  } });
  const restore = installAxiosFastifyAdapter({ app, origin });
  const credentials = options.direct ? requester : daemon;
  const deps = createCliActionDeps({
    token: credentials.token, credentials, isCredentialCurrent: isCurrent,
    ...(options.direct === 'cli' ? {} : { savedSecretOperationContext: operationFor(credentials) }),
    serverHttpBaseUrl: origin, serverId: serverIdentityId, serverIdentityId, sessionId: caller.sessionId,
    mode: 'plain', admittedAccountEncryptionMode: 'plain', ctx: null,
    externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: signing.secretKey,
  });
  const executor = createActionExecutor(deps);
  // Start the signed cases at the host effect port with an admitted Session root
  // and its retained requester custody, which the approval owner passes to the effect.
  const runAdmittedJoin = (authorization = signed) => deps.artifactAction!({ actionId, input, context: {
    surface: 'agent', authority: 'account_automation', actionCaller: caller,
    externalActionTarget: target, externalActionExecutionAuthorization: authorization,
  } });
  return { executor, runAdmittedJoin, joins, wireBodies, materialReaders, close: async () => { restore(); await app.close(); } };
}

async function admitRequester() {
  const projection = await projectRequesterAccountActionAuthorization({ authorization: signed, serverIdentityId,
    bootstrap: { credentials: requester, serverHttpBaseUrl: origin, isCurrent, getBoundSessionId: () => caller.sessionId,
      attribution: { serverId: serverIdentityId, accountId: recipient, machineId: target.machineId, installationId } } });
  if (!projection) throw new Error('Requester custody was refused in the fixture');
  const operation = operationFor(requester);
  return rebindRequesterAccountActionContext(projection, projection, {
    authorization: projection, credentials: requester, serverHttpBaseUrl: origin, isCurrent,
    savedSecretOperationContext: operation, accountSettingsContext: { ...snapshotFor(requester.token), whenRefreshed: null },
    accountEncryptionCurrentness: currentness, resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
    subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
  });
}

describe('headless signed-in Artifact join', () => {
  it('uses the admitted Agent Session Account and sends only the signed join request', async () => {
    const home = joinHome();
    try {
      const authorization = await admitRequester();
      const result = await home.runAdmittedJoin(authorization);
      expect(readActionFailureEnvelope(result)?.errorCode ?? 'ok').toBe('ok');
      expect(result).toMatchObject(receipt);
      expect(home.materialReaders).toEqual([recipient]);
      expect(home.joins).toEqual([{ method: 'GET', body: undefined }, { method: 'POST', body: {} }]);
      for (const value of [home.wireBodies, result]) {
        expect(JSON.stringify(value).includes(secret)).toBe(false);
        expect(JSON.stringify(value).includes(openingSecret.ref)).toBe(false);
      }
    } finally { await home.close(); }
  });

  it('refuses another person’s installed custody before fetching Saved Secret material', async () => {
    const home = joinHome();
    try {
      expect(await home.runAdmittedJoin()).toMatchObject({ ok: false, errorCode: 'client_required' });
      expect(home.materialReaders).toEqual([]);
      expect(home.joins).toEqual([]);
    } finally { await home.close(); }
  });

  it('refuses a Home join response for a different recipient before committing the grant', async () => {
    const home = joinHome({ returnedRecipient: installed });
    try {
      const authorization = await admitRequester();
      expect(await home.runAdmittedJoin(authorization))
        .toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable' });
      expect(home.joins).toEqual([{ method: 'GET', body: undefined }]);
    } finally { await home.close(); }
  });

  it('carries reference_forbidden from the requester’s Saved Secret catalog before reading the Artifact', async () => {
    const home = joinHome({ forbidden: true });
    try {
      const authorization = await admitRequester();
      expect(await home.runAdmittedJoin(authorization))
        .toMatchObject({ ok: false, errorCode: 'reference_forbidden' });
      expect(home.materialReaders).toEqual([recipient]);
      expect(home.joins).toEqual([]);
    } finally { await home.close(); }
  });

  it('refuses opening material supplied as Action input before any custody or join request', async () => {
    const home = joinHome({ direct: 'mcp' });
    try {
      const result = await home.executor.execute(actionId, { lookupId: 'lookup', openingSecret: secret },
        { surface: 'mcp', authority: 'account_automation', bypassApprovals: true });
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(JSON.stringify(result).includes(secret)).toBe(false);
      expect(home.materialReaders).toEqual([]);
      expect(home.joins).toEqual([]);
    } finally { await home.close(); }
  });

  it.each(['cli', 'mcp'] as const)('joins with the current Account’s saved reference from %s', async surface => {
    const home = joinHome({ direct: surface });
    try {
      expect(await home.executor.execute(actionId, input, { surface, authority: 'account_automation', bypassApprovals: true }))
        .toMatchObject({ ok: true, result: receipt });
      expect(home.materialReaders).toEqual([recipient]);
      expect(home.joins).toEqual([{ method: 'GET', body: undefined }, { method: 'POST', body: {} }]);
    } finally { await home.close(); }
  });
});
