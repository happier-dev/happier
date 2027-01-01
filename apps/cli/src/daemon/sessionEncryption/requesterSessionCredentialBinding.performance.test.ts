import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { Credentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/utils/logger';
import { refreshActiveProfileCatalog } from '@/settings/profiles/hydrateProfileCatalog';
import { bindRequesterSessionMachineControl, bindRequesterSessionRuntimeMachineAdmissionCurrentness, prepareRequesterSessionBootstrap,
  verifyRequesterSessionCredentialBinding, verifyRequesterSessionMachineAdmissionCurrent } from './requesterSessionCredentials';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

it('uses the existing binding POST directly after a proven fresh requester birth', async () => {
  const app = fastify();
  const origin = 'http://fresh-requester-access-key.test';
  const endpoint = '/v1/access-keys/fresh-session/machine';
  const calls: string[] = [];
  app.get(endpoint, async request => { calls.push(request.method); return { accessKey: null }; });
  app.post(endpoint, async request => { calls.push(request.method); return { success: true }; });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin });
  try {
    await bindRequesterSessionMachineControl({
      credentials: { token: 'requester', encryption: null },
      sessionId: 'fresh-session',
      attribution: { serverId: 'home', accountId: 'bob', machineId: 'machine', installationId: 'installation' },
      serverHttpBaseUrl: origin,
      sessionCreatedByCaller: true,
    });
    expect(calls).toEqual(['POST']);
  } finally {
    restore();
    await app.close();
  }
});

it.each([
  { name: 'opens owner metadata only for creation correspondence', checkBirth: false },
  { name: 'reuses the exact birth owner envelope', checkBirth: true },
])('$name while retaining fresh requester authorization', async ({ checkBirth }) => {
  const app = fastify();
  const origin = 'http://requester-binding.test';
  const attribution = { serverId: 'bob-home', accountId: 'bob', machineId: 'machine', installationId: 'installation' };
  const secret = new Uint8Array(32).fill(19);
  const installation = installationKeyPairFixture();
  let materialReads = 0;
  let access = true;
  let mode: 'plain' | 'e2ee' = 'e2ee';
  let role: 'owner' | 'view' = 'owner';
  const requests: string[] = [];
  const responses: string[] = [];
  let heldSession: (() => Promise<void>) | undefined;
  let sessionStatus = 200;
  const credentials: Credentials = { token: 'bob-ordinary', encryption: {
    // Observe real key demand; decryption and authorization remain production code.
    type: 'legacy', get secret() { materialReads++; return secret; },
  } };
  const correspondence = SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag: `create:v1:${'a'.repeat(43)}`,
    recipe: { execution: { machineId: 'machine', directory: { kind: 'path', path: '/workspace' } },
      organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
      connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
      agentSessionStartupInstructionsMarkerV1: null, checkout: null } });
  const metadata = encodeBase64(encryptLegacy({ machineId: 'machine', path: '/workspace',
    sessionCreationCorrespondenceV1: correspondence }, secret));
  let layout1Tuple: ReturnType<typeof buildSessionMetadataEnvelopeFields> | undefined;
  app.addHook('onRequest', async request => { requests.push(request.url);
    if (request.url === '/v2/sessions/session') await heldSession?.(); });
  app.addHook('onResponse', async (request, reply) => { responses.push(`${request.url} ${reply.statusCode}`); });
  app.get('/v1/account/profile', async () => ({ id: 'bob' }));
  app.get('/v1/account/encryption/currentness', async () => ({ mode, version: 1, updatedAt: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null }));
  app.get('/v2/account/settings', async () => ({ content: null, version: 1 }));
  app.get('/v1/access-keys/session/machine', async () => ({ accessKey: { id: 'existing' } }));
  app.get('/v1/machines/machine', async (_request, reply) => access ? { machine: {
    id: 'machine', installationId: 'installation', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    access: { custodian: { accountId: 'alice', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
  } } : reply.code(403).send({ kind: 'refused', code: 'access_denied' }));
  app.post('/v1/machines/machine/admission/verify', async (request, reply) => {
    // The Home HTTP service is the boundary; signing and verification stay real.
    const body = request.body as { context: SocketRpcMachineAdmissionContextV1;
      purpose: { kind: 'requester_session_currentness'; sessionId: string };
      proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
    const valid = body.purpose?.kind === 'requester_session_currentness' && body.purpose.sessionId === 'session'
      && verifyMachineInstallationProof({ publicKey: installation.publicKey, proof: body.proof,
        payload: { version: 1, accountId: 'alice', machineId: 'machine', installationId: 'installation',
          rpcAdmission: { context: body.context, purpose: body.purpose } } });
    return access && valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
  });
  app.get('/v2/sessions/session', async (_request, reply) => sessionStatus !== 200
    ? reply.code(sessionStatus).send({ error: 'private-response-body' }) : ({ session: createSessionRecordFixture({ id: 'session',
    encryptionMode: 'e2ee', metadata, dataEncryptionKey: null,
    ...(layout1Tuple ? {
      metadataLayoutVersion: 1,
      metadata: layout1Tuple.sharedMetadata.ciphertext,
      ownerMetadata: layout1Tuple.ownerMetadata,
    } : {}),
    share: role === 'owner' ? null : { accessLevel: 'view', canApprovePermissions: false },
  }) }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin });
  const directory = await mkdtemp(join(tmpdir(), 'requester-binding-performance-'));
  const channel = await createRequesterCurrentnessSocketHarness();
  let bootstrap: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> = null;
  try {
    const binding = { credentials, attribution, sessionId: 'session', serverHttpBaseUrl: origin,
      verifyMachineAdmissionCurrent: () => verifyRequesterSessionMachineAdmissionCurrent({ credentials, attribution,
        sessionId: 'session', serverHttpBaseUrl: origin, boundary: { machineId: 'machine', daemonToken: 'alice-daemon',
          isHomeCurrent: () => true, readInstallation: () => ({ installationId: 'installation', privateKey: installation.secretKey }) },
      }) };
    if (checkBirth) {
      const layout1Metadata = { machineId: 'machine', path: '/workspace', sessionCreationCorrespondenceV1: correspondence };
      layout1Tuple = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'e2ee',
        storedContentMode: 'e2ee', metadata: layout1Metadata, agentState: null, encryptionKey: secret, encryptionVariant: 'legacy' });
      const ownerMetadata = createSessionOwnerMetadataV1({ metadata: layout1Metadata });
      if (!ownerMetadata.ok) throw new Error('Expected the committed owner metadata');
      const exactBirth = { accountEncryptionMode: 'e2ee' as const, sessionKeyEnvelope: null,
        sharedMetadataCiphertext: layout1Tuple.sharedMetadata.ciphertext,
        ownerMetadata: ownerMetadata.ownerMetadata, ownerMetadataEnvelope: layout1Tuple.ownerMetadata };
      const exactBinding = { ...binding, expectedSessionCreationTag: correspondence.sessionCreationTag, openedBirthMetadata: exactBirth };
      materialReads = 0;
      expect(await verifyRequesterSessionCredentialBinding(exactBinding)).toBe(true);
      expect(materialReads).toBe(0);
      role = 'view';
      expect(await verifyRequesterSessionCredentialBinding(exactBinding)).toBe(false);
      role = 'owner';
      // Valid private facts cannot cover unreadable shared state when its bytes changed.
      layout1Tuple = { ...layout1Tuple, sharedMetadata: { ...layout1Tuple.sharedMetadata, ciphertext: 'invalid' } };
      expect(await verifyRequesterSessionCredentialBinding(exactBinding)).toBe(false);
      layout1Tuple = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'e2ee',
        storedContentMode: 'e2ee', metadata: { ...layout1Metadata, sessionCreationCorrespondenceV1: {
          ...correspondence, sessionCreationTag: `create:v1:${'b'.repeat(43)}`,
        } }, agentState: null, encryptionKey: secret, encryptionVariant: 'legacy' });
      expect(await verifyRequesterSessionCredentialBinding(exactBinding)).toBe(false);
      return;
    }
    expect(await verifyRequesterSessionCredentialBinding(binding), JSON.stringify(responses)).toBe(true);
    console.info('single binding HTTP reads', { profile: requests.filter(path => path === '/v1/account/profile').length,
      access: requests.filter(path => path === '/v1/machines/machine').length,
      signed: requests.filter(path => path === '/v1/machines/machine/admission/verify').length });
    // One signed admission per request; it already names the Account, so nothing reads the profile.
    expect(requests.filter(path => path === '/v1/account/profile')).toEqual([]);
    expect(requests.filter(path => path === '/v1/machines/machine')).toHaveLength(1);
    expect(requests.filter(path => path === '/v1/machines/machine/admission/verify')).toHaveLength(1);
    expect(materialReads).toBe(0);
    const phaseLog = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    try {
      sessionStatus = 403;
      expect(await verifyRequesterSessionCredentialBinding(binding)).toBe(false);
      const failed = phaseLog.mock.calls.filter(([message]) => message === '[PluginExec] Requester currentness phase');
      expect(failed).toEqual(expect.arrayContaining([[expect.any(String), expect.objectContaining({
        phase: 'session', status: 'failed', errorClass: 'HttpStatusError', errorCode: null, httpStatus: 403,
        stackFrames: expect.arrayContaining([expect.objectContaining({ file: expect.stringContaining('sessionsHttp.ts') })]),
      })]]));
      expect(JSON.stringify(failed)).not.toMatch(/private-response-body|bob-ordinary|Unauthorized|Zod/);
    } finally { sessionStatus = 200; phaseLog.mockRestore(); }
    requests.length = 0;
    let releaseSession: (() => void) | undefined;
    let enteredSession: (() => void) | undefined;
    const entered = new Promise<void>(resolve => { enteredSession = resolve; });
    heldSession = async () => { enteredSession?.(); await new Promise<void>(resolve => { releaseSession = resolve; }); };
    const pendingBinding = verifyRequesterSessionCredentialBinding(binding);
    await entered;
    access = false;
    heldSession = undefined;
    releaseSession?.();
    // A request that was admitted finishes. Access withdrawn meanwhile refuses the next one.
    expect(await pendingBinding).toBe(true);
    expect(requests.filter(path => path === '/v1/machines/machine/admission/verify')).toHaveLength(1);
    expect(await verifyRequesterSessionCredentialBinding(binding)).toBe(false);
    access = true;
    expect(requests).toEqual(expect.arrayContaining(['/v1/account/encryption/currentness',
      '/v2/sessions/session', '/v1/machines/machine/admission/verify']));
    expect(await verifyRequesterSessionCredentialBinding({ ...binding, expectedSessionCreationTag: correspondence.sessionCreationTag })).toBe(true);
    expect(materialReads).toBeGreaterThan(0);
    expect(await verifyRequesterSessionCredentialBinding({ ...binding, expectedSessionCreationTag: `create:v1:${'b'.repeat(43)}` })).toBe(false);
    expect(await verifyRequesterSessionCredentialBinding({ ...binding, attribution: { ...attribution, machineId: 'other-machine' },
      expectedSessionCreationTag: correspondence.sessionCreationTag })).toBe(false);
    bootstrap = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials, attribution,
      preparedSessionId: 'session', boundary: { serverId: attribution.serverId, serverHttpBaseUrl: origin, happyHomeDir: directory },
      verifyMachineAdmissionCurrent: binding.verifyMachineAdmissionCurrent });
    expect(bootstrap).not.toBeNull();
    bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap: bootstrap!.admitted,
      boundary: { machineId: 'machine', daemonToken: 'alice-daemon', isHomeCurrent: () => true,
        readInstallation: () => ({ installationId: 'installation', privateKey: installation.secretKey }) } });
    expect(await bootstrap!.admitted.bindSession('session', `create:v1:${'b'.repeat(43)}`)).toBeNull();
    expect(await bootstrap!.admitted.bindSession('session', correspondence.sessionCreationTag)).not.toBeNull();
    materialReads = 0;
    requests.length = 0;
    expect(await bootstrap!.admitted.isCurrent()).toBe(true);
    // The Session was admitted once. A later check follows the Account's encryption only, and opens no owner content.
    expect(materialReads).toBe(0);
    expect(requests.filter(path => path !== '/v1/account/encryption/currentness')).toEqual([]);
    expect(await bootstrap!.admitted.bindSession('session', `create:v1:${'b'.repeat(43)}`)).toBeNull();
    access = false;
    expect(await bootstrap!.admitted.isCurrent()).toBe(true);
    access = true; mode = 'plain';
    await channel.push('bob', { mode, version: 2, updatedAt: 2, signingKeyFingerprint: null, contentKeyFingerprint: null });
    expect(await bootstrap!.admitted.isCurrent()).toBe(false);
    mode = 'e2ee';
    materialReads = 0;
    role = 'view';
    expect(await verifyRequesterSessionCredentialBinding(binding)).toBe(false);
    role = 'owner'; mode = 'plain';
    expect(await verifyRequesterSessionCredentialBinding(binding)).toBe(false);
    mode = 'e2ee'; access = false;
    expect(await verifyRequesterSessionCredentialBinding(binding)).toBe(false);
    access = true;
    expect(await verifyRequesterSessionCredentialBinding({ ...binding, signal: AbortSignal.abort() })).toBe(false);
    expect(materialReads).toBe(0);
  } finally { await bootstrap?.cleanupOnFailure(); restore(); await channel.close(); await app.close(); await rm(directory, { recursive: true, force: true }); }
});

it.each([
  { scenario: 'spawn preparation', revoke: 'access' }, { scenario: 'unknown Profile', revoke: 'access' },
  { scenario: 'spawn preparation', revoke: 'mode' }, { scenario: 'unknown Profile', revoke: 'mode' },
] as const)('asks the Home nothing about access again for $scenario, also when $revoke changes meanwhile', async ({ scenario, revoke }) => {
  const app = fastify();
  const origin = 'http://requester-preparation.test';
  const directory = await mkdtemp(join(tmpdir(), 'requester-preparation-'));
  // A changed encryption mode reaches a running Session over this channel.
  const channel = await createRequesterCurrentnessSocketHarness();
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.fixture`;
  const credentials = { token, encryption: null };
  let current = true;
  let mode: 'plain' | 'e2ee' = 'plain';
  const installation = installationKeyPairFixture();
  const attribution = { serverId: 'bob-home', accountId: 'bob', machineId: 'machine', installationId: 'installation' };
  let hold: string | undefined;
  let entered: (() => void) | undefined;
  let release: (() => void) | undefined;
  const requests: string[] = [];
  app.addHook('onRequest', async request => {
    requests.push(`${request.method} ${request.url}`);
    if (request.url === hold) {
      entered?.();
      await new Promise<void>(resolve => { release = resolve; });
    }
  });
  app.get('/v1/account/profile', async () => ({ id: 'bob' }));
  app.get('/v1/account/encryption/currentness', async () => ({ mode, version: 1, updatedAt: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null }));
  app.get('/v1/machines/machine', async (_request, reply) => current ? { machine: {
    id: 'machine', installationId: 'installation', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    access: { custodian: { accountId: 'alice', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
  } } : reply.code(403).send({ kind: 'refused', code: 'access_denied' }));
  app.post('/v1/machines/machine/admission/verify', async (request, reply) => {
    const body = request.body as { context: SocketRpcMachineAdmissionContextV1;
      purpose: { kind: 'requester_session_currentness'; sessionId: string };
      proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
    const valid = body.purpose?.kind === 'requester_session_currentness' && body.purpose.sessionId === 'session'
      && verifyMachineInstallationProof({ publicKey: installation.publicKey, proof: body.proof,
        payload: { version: 1, accountId: 'alice', machineId: 'machine', installationId: 'installation',
          rpcAdmission: { context: body.context, purpose: body.purpose } } });
    return current && valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
  });
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
  app.get('/v2/sessions/session', async () => ({ session: createSessionRecordFixture({ id: 'session',
    encryptionMode: 'plain', ownerAccountId: 'bob', dataEncryptionKey: null, share: null,
    origin: { kind: 'none' }, metadata: JSON.stringify({ machineId: 'machine', path: '/workspace', flavor: 'codex' }),
  }) }));
  app.get('/v1/account/entity-rows/acp', async () => ({ status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, definitions: [] } } }));
  app.get('/v1/account/entity-rows/prompt-library', async () => ({ status: 'listed',
    rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
      content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
  }));
  app.get('/v1/artifacts', async (request) => artifactListResponse(request.url, []));
  app.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', rows: [], nextCursor: null,
    complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }));
  app.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: 1 }));
  app.get('/v1/account/entity-rows/profiles/transfer', async () => ({ status: 'absent' }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin });
  let prepared: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> = null;
  try {
    // Only Home HTTP responses and installation storage are boundaries. Machine
    // proof signing/verification, requester custody, catalogs and Actions run.
    prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials,
      attribution,
      boundary: { serverId: 'bob-home', serverHttpBaseUrl: origin, happyHomeDir: directory },
      preparedSessionId: 'session', boundSessionId: 'session', verifyMachineAdmissionCurrent: signal =>
        verifyRequesterSessionMachineAdmissionCurrent({ credentials, attribution, sessionId: 'session', serverHttpBaseUrl: origin,
          boundary: { machineId: 'machine', daemonToken: 'alice-daemon', isHomeCurrent: () => true,
            readInstallation: () => ({ installationId: 'installation', privateKey: installation.secretKey }) }, signal }),
    });
    if (!prepared) throw new Error('Missing real requester bootstrap');
    const bootstrap = prepared.admitted;
    const deps = createCliActionDeps({ token, credentials: bootstrap.credentials, sessionId: 'session', mode: 'plain', ctx: null,
      serverId: 'bob-home', serverHttpBaseUrl: origin, rawSession: { workDepth: 0 },
      getCurrentSessionMetadata: () => ({ machineId: 'machine', path: '/workspace', flavor: 'codex' }),
      savedSecretOperationContext: bootstrap.savedSecretOperationContext,
      getCurrentAppliedChildSelection: () => ({ status: 'applied', modelId: 'applied-model', connectedServices: null,
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }),
      actionsSettingsProvider: createActionSettingsProvider({ scopeKey: bootstrap.savedSecretOperationContext.readSnapshot()?.scopeKey,
        getAccountSettings: () => bootstrap.savedSecretOperationContext.readSnapshot()?.settings ?? null }),
    });
    const diagnostics: unknown[] = [];
    const context = { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default', defaultSessionId: 'session', serverId: 'bob-home',
      runtimeAccountId: 'bob', actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      recordActionStartDiagnostic: value => { diagnostics.push(value); },
    } satisfies ActionExecutorContext;
    const sessionReads = () => requests.filter(path => path === 'GET /v2/sessions/session').length;
    await runWithServerHttpBaseUrl(origin, async () => {
      for (let invocation = 0; invocation < 2; invocation++) {
        requests.length = 0;
        if (scenario === 'spawn preparation') {
          const start = await deps.resolveAgentStartContext!(context);
          expect(start, JSON.stringify(diagnostics)).toMatchObject({ baseline: { machineId: 'machine', directory: '/workspace' } });
        } else {
          const refused = await createActionExecutor(deps).execute('session.spawn_new', { creationKey: `unknown-profile-${invocation}`, profileId: 'missing-profile',
            executionTarget: { serverId: 'bob-home', machineId: 'machine' }, directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          }, context);
          expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
            details: { reason: 'profile_unavailable' } });
        }
        console.info('requester preparation HTTP reads', { scenario, invocation, session: sessionReads(),
          profile: requests.filter(path => path === 'GET /v1/account/profile').length,
          access: requests.filter(path => path === 'GET /v1/machines/machine').length,
          signed: requests.filter(path => path === 'POST /v1/machines/machine/admission/verify').length,
          encryption: requests.filter(path => path === 'GET /v1/account/encryption/currentness').length });
        // The Session was admitted with its access; a start inside it repeats none of those reads and writes nothing.
        expect(requests.filter(path => !path.startsWith('GET ') && path !== 'POST /v1/account/entity-rows/profiles/records/read')).toEqual([]);
        expect(requests.filter(path => ['GET /v2/sessions/session', 'GET /v1/account/profile', 'GET /v1/machines/machine'].includes(path))).toEqual([]);
      }
      for (const cancel of [true, false]) {
        const controller = new AbortController();
        const previousProfileCatalog = bootstrap.savedSecretOperationContext.readSnapshot()?.profileCatalog;
        hold = scenario === 'spawn preparation' ? '/v1/account/entity-rows/acp' : '/v1/account/entity-rows/profiles';
        const held = new Promise<void>(resolve => { entered = resolve; });
        const pending = scenario === 'spawn preparation'
          ? deps.resolveAgentStartContext!({ ...context, signal: controller.signal })
          : refreshActiveProfileCatalog({ credentials: bootstrap.credentials, signal: controller.signal,
            operationContext: bootstrap.savedSecretOperationContext });
        await held;
        if (cancel) controller.abort(); else if (revoke === 'access') current = false;
        else {
          mode = 'e2ee';
          await channel.push('bob', { mode, version: 2, updatedAt: 2, signingKeyFingerprint: null, contentKeyFingerprint: null });
        }
        hold = undefined;
        release?.();
        if (!cancel && revoke === 'access') {
          // Work that was admitted finishes; the withdrawn access refuses the next request.
          await expect(pending).resolves.toMatchObject(scenario === 'spawn preparation'
            ? { baseline: { machineId: 'machine', directory: '/workspace' } } : { status: 'ready' });
        } else if (scenario === 'unknown Profile') {
          await expect(pending).resolves.toMatchObject({ status: 'unavailable' });
          if (cancel) expect(bootstrap.savedSecretOperationContext.readSnapshot()?.profileCatalog).toBe(previousProfileCatalog);
        } else if (cancel) await expect(pending).rejects.toBeDefined();
        else await expect(pending).rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE', reason: 'scope-retired' });
        if (!cancel) {
          expect(await bootstrap.isCurrent()).toBe(revoke === 'access');
          expect(bootstrap.savedSecretOperationContext.readSnapshot() === null).toBe(revoke === 'mode');
        }
        current = true;
        mode = 'plain';
      }
    });
  } finally {
    release?.();
    await prepared?.cleanupOnFailure();
    restore(); await channel.close(); await app.close(); await rm(directory, { recursive: true, force: true });
  }
});
