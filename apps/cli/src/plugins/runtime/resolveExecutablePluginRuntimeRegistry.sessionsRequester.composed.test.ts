import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import {
  defineProtocolObject,
  defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import {
  buildSessionMediaCategoryDirectory,
  buildSessionMediaSessionDirectory,
} from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { CLI_API_TOKEN_ENV } from '@/auth/cliApiToken';
import { createLocalInferenceService, type DaemonLocalInferenceService } from '@/daemon/inference/createLocalInferenceService';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createVoiceInferenceWorkerLifecycle } from '@/daemon/voiceInference/voiceInferenceWorker.lifecycle';
import { BIREFNET_LITE_MODEL_PACK_ID } from '@happier-dev/protocol/modelPacks/catalog';
import { configuration } from '@/configuration';
import { writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import {
  createAccountEncryptionCurrentnessRequestFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';

const identities = createRequesterHopFixture({
  installed: { accountId: 'installed-account', kind: 'terminal' },
  requester: { accountId: 'requester-account', kind: 'terminal' },
  foreign: { accountId: 'other-account', kind: 'terminal' },
  sessionId: 'c-agent-session-0000000000',
});
const installed = identities.installed.credentials;
const requesterCredentials = identities.requester.credentials;
const machineId = 'sessions-requester-machine';
const homeUrl = 'http://sessions-requester-home.test';
const attachmentSource = join(configuration.happyHomeDir, 'note.txt');
const sessionsByToken = new Map([
  [installed.token, 'c-installed-session-00000000'],
  [requesterCredentials.token, 'c-requester-session-00000000'],
]);

beforeAll(async () => {
  // The Vitest worker owns and cleans up this disposable CLI Home.
  await writeStoredCredentialsForServerId(configuration.activeServerId, installed);
  await writeFile(attachmentSource, 'note');
});
const runtimeModuleBoundary = vi.hoisted(() => ({ coldRoot: undefined as string | undefined }));
// Simulate a compiled host with no optional Transformers dependency.
vi.mock('node:module', async original => {
  const actual = await original<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: (filename: Parameters<typeof actual.createRequire>[0]) => actual.createRequire(
      runtimeModuleBoundary.coldRoot && String(filename).replaceAll('\\', '/').endsWith('/apps/cli/package.json')
        ? join(runtimeModuleBoundary.coldRoot, 'package.json')
        : filename,
    ),
  };
});
// The Account update socket is the push boundary for currentness observations.
vi.mock('socket.io-client', async original => ({
  ...await original<typeof import('socket.io-client')>(),
  io: () => createApiSessionSocketStub({}),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pluginId = 'example.sessions-requester';
const reader = definePlugin({
  id: pluginId,
  version: '1.0.0',
  entrypoints: { daemon: './daemon.mjs' },
  hostAccess: {
    required: [
      {
        id: 'sessions',
        capability: 'sessions',
        reason: 'Read and write the selected Session',
        scope: { access: ['read', 'write'] },
      },
    ],
    optional: [],
  },
  actions: {
    read: {
      title: 'Read Session',
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      hostAccess: ['sessions'],
      inputSchema: defineProtocolObject(
        { sessionId: defineProtocolString() },
        { policy: 'closed' },
      ),
      async run(input, context) {
        try {
          const session = await context.services.sessions.get(input.sessionId);
          return { found: session !== null };
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
    send: {
      title: 'Send to Session',
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      hostAccess: ['sessions'],
      inputSchema: defineProtocolObject(
        { sessionId: defineProtocolString() },
        { policy: 'closed' },
      ),
      async run(input, context) {
        try {
          const session = await context.services.sessions.get(input.sessionId);
          if (!session) return { found: false };
          return await session.send({ kind: 'userText', text: 'hello', idempotencyKey: 'requester-send' });
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
    image: {
      title: 'Read a Session image',
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      hostAccess: ['sessions'],
      inputSchema: defineProtocolObject(
        { sessionId: defineProtocolString(), path: defineProtocolString(), sha256: defineProtocolString(), sizeBytes: defineProtocolString() },
        { policy: 'closed' },
      ),
      async run(input, context) {
        const current = context.services.sessions.current;
        if (!current?.media.readImagePixels) return { refused: 'no_image_reader' };
        try {
          const { width, height } = await current.media.readImagePixels({
            mediaId: 'capture', mediaKind: 'image', sizeBytes: Number(input.sizeBytes), width: 2, height: 1,
            file: { path: input.path, sha256: input.sha256, sessionId: input.sessionId, storage: 'session', mimeType: 'image/png' },
          });
          return { width, height };
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
    infer: {
      title: 'Run local background removal',
      execution: { target: 'daemon' },
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      inputSchema: defineProtocolObject({}, { policy: 'closed' }),
      async run(_input, context) {
        const inference = context.services.localInference;
        if (!inference) throw new Error('test_inference_service_missing');
        try {
          await inference.run({ task: 'background-removal', input: {
            image: { mimeType: 'image/png', bytes: new Uint8Array() },
          } });
          return { completed: true };
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
    materialize: {
      title: 'Stage a Session attachment',
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      hostAccess: ['sessions'],
      inputSchema: defineProtocolObject(
        { sessionId: defineProtocolString() },
        { policy: 'closed' },
      ),
      async run(input, context) {
        try {
          const session = await context.services.sessions.get(input.sessionId);
          if (!session) return { found: false };
          await session.materializeAttachment({ sourcePath: attachmentSource, name: 'note.txt', messageLocalId: 'local-1' });
          return { materialized: true };
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
  },
});

function rootFor(accountId: string, requester: Requester) {
  return ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: `root-${accountId}`,
    binding: {
      accountId,
      custodianAccountId: identities.installed.accountId,
      ...(requester === 'pat'
        ? { principalId: 'pat-principal', credentialId: 'pat-credential', grant: API_TOKEN_FULL_GRANT_V1 }
        : { authentication: { kind: 'account', tokenEpoch: 1 } }),
      accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_sessions_requester',
      machineId,
      installationId: 'installation-1',
      actionId: 'action.invoke',
      admittedMachineRole: 'use',
      requestId: `request-${accountId}`,
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
      ...(requester === 'agent'
        ? {
            sessionActionSource: { machineId, installationId: 'installation-1' },
            sessionActionOrigin: {
              v: 1,
              caller: { ...identities.agentSession, starterDepth: 0, turnDepth: 0 },
              sourceTurnId: 'turn-1',
              callerPermissionMode: null,
              requestId: `request-${accountId}`,
            },
          }
        : {}),
    },
  });
}

type Requester = 'none' | 'member' | 'agent' | 'foreign' | 'pat';
type MachineWrite = Readonly<{ sessionId: string; requesterAccountId: string | null }>;

async function setup(requester: Requester, options: Readonly<{
  sharedWithRequester?: boolean;
  localInference?: DaemonLocalInferenceService;
  sessionPath?: string;
  requesterAccountMode?: 'plain' | 'e2ee';
}> = {}) {
  const requesterHeld: StoredCredentials = options.requesterAccountMode === 'e2ee'
    ? { ...requesterCredentials, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } }
    : requesterCredentials;
  vi.stubEnv(CLI_API_TOKEN_ENV, undefined);
  vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
  const home = fastify();
  const sessionReads: string[] = [];
  const homeWrites: string[] = [];
  const machineWrites: MachineWrite[] = [];
  const localTransfers: string[] = [];
  const installedSession = sessionsByToken.get(installed.token)!;
  const homeAuthorizations: string[] = [];

  home.addHook('onRequest', async (request) => {
    homeAuthorizations.push(`${request.url} ${String(request.headers.authorization ?? request.headers['x-pat-effect'] ?? '')}`);
    if (request.method !== 'GET') {
      homeWrites.push(String(request.headers.authorization ?? '').replace(/^Bearer /u, ''));
    }
  });
  home.get('/v1/account/encryption/currentness', async (request) =>
    (await createAccountEncryptionCurrentnessRequestFixture(
      request.headers.authorization === `Bearer ${requesterHeld.token}` || request.headers['x-pat-signed'] ? requesterHeld : installed,
    )()).data,
  );
  home.get('/v2/sessions/:sessionId', async (request, reply) => {
    // A signed API-token child read is the token's own requester; it carries no bearer.
    const bearer = request.headers['x-pat-signed']
      ? requesterCredentials.token
      : String(request.headers.authorization ?? '').replace(/^Bearer /u, '');
    sessionReads.push(request.headers['x-pat-signed'] ? `signed:${String(request.headers['x-pat-effect'])}` : bearer);
    const sessionId = (request.params as { sessionId: string }).sessionId;
    // A view-only share lets the requester read the installed Account's Session.
    const readable = sessionsByToken.get(bearer) === sessionId
      || (options.sharedWithRequester === true && bearer === requesterCredentials.token && sessionId === installedSession);
    return readable
      ? {
          session: createSessionRecordFixture({
            id: sessionId,
            active: true,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId, permissionMode: 'yolo',
              ...(options.sessionPath ? { path: options.sessionPath } : {}) }),
          }),
        }
      : reply.status(404).send({ error: 'Session not found' });
  });
  // Which of these the person wants to be asked about is read from their own Home.
  home.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
  home.get('/v2/sessions/:sessionId/pending', async () => ({ pending: [] }));
  home.get('/v2/sessions/:sessionId/messages/by-local-id/:localId', async (_request, reply) =>
    reply.status(404).send({ error: 'Message not found' }));
  const restoreHttp = installAxiosFastifyAdapter({
    app: home,
    origin: homeUrl,
  });
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ features: {},
    capabilities: { session: { pendingInput: { protocolVersion: 5 } } } }), { status: 200 }));
  const runtime = await runWithServerHttpBaseUrl(homeUrl, () =>
    createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [
        {
          manifest: reader.manifest,
          files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: reader.activate }),
        },
      ],
      async resolveContributes(happyHomeDir) {
        return createResolvedContributionRegistry(projectLoadedPluginContributes({
          loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
        }));
      },
      runtimeOptions: {
        resolveCurrentMachineId: () => machineId,
        ...(options.localInference ? { localInference: options.localInference } : {}),
        // The daemon-local Session upload RPC is the attachment write boundary.
        resolveComposerMediaStageTransferRpcHandler: () => ({
          invokeLocal: async (method: string) => {
            localTransfers.push(method);
            throw new Error('transfer refused by test boundary');
          },
        }),
        // The daemon's Machine socket is the write boundary; the requester's
        // admitted root travels as `callerInputAuthorization`.
        machineAdmissionTransport: async (request, transportOptions) => {
          machineWrites.push({
            sessionId: request.sessionId,
            requesterAccountId: transportOptions?.callerInputAuthorization?.binding.accountId ?? null,
          });
          return { status: 'accepted', localId: request.localId };
        },
      },
    }),
  );
  const hopCredentials = { ...requesterHeld, token: identities.atHop.credentials.token };
  const requesterAccount =
    requester === 'member' || requester === 'agent'
      ? createInvocationSavedSecretOperationContextV1({
          credentials: hopCredentials,
          serverHttpBaseUrl: homeUrl,
          isCurrent: async () => true,
          snapshot: {
            source: 'network',
            settings: accountSettingsParse({
              installablesPolicyByMachineId: { [machineId]: { 'local-embeddings': { autoInstallWhenNeeded: false } } },
            }),
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(hopCredentials),
          },
        })
      : undefined;
  const actorAccountId =
    requester === 'foreign' ? identities.foreign.accountId : identities.requester.accountId;
  const authorization = rootFor(actorAccountId, requester);
  let requesterCurrent = true;
  let releasePatProjection: (() => void) | undefined;
  if (requester === 'pat') {
    // The real producer builds the token's projection from its signed HTTP projection; Home HTTP is the boundary.
    Object.defineProperty(authorization, 'requesterHttpProjection', {
      value: {
        accountId: actorAccountId,
        serverId: 'sessions-requester-home',
        serverIdentityId: 'srv_sessions_requester',
        serverHttpBaseUrl: homeUrl,
        accountEncryptionMode: 'plain',
        isCurrent: async () => requesterCurrent,
        createRequestHeaders: async (request: { effectActionId: string }) => requesterCurrent && request.effectActionId === 'action.invoke'
          ? { 'x-pat-signed': 'pat-credential', 'x-pat-effect': request.effectActionId }
          : null,
      },
    });
    const prepared = await prepareApiTokenDeploymentAccountProjection(authorization);
    expect(prepared).not.toBeNull();
    releasePatProjection = () => prepared?.dispose();
  }
  const approvalContext =
    requester === 'none'
      ? undefined
      : {
          surface: 'agent' as const,
          externalActionExecutionAuthorization: authorization,
          machineAdmission: {
            actorAccountId,
            machineId,
            installationId: 'installation-1',
          },
          verifyMachineAdmissionCurrent: async () => true,
        };
  return {
    retireRequester: () => { requesterCurrent = false; },
    sessionReads,
    homeAuthorizations,
    homeWrites,
    machineWrites,
    localTransfers,
    async invoke(localId: 'read' | 'send' | 'materialize' | 'infer', sessionId?: string) {
      return await this.run(localId, sessionId === undefined ? {} : { sessionId });
    },
    async run(localId: string, input: Readonly<Record<string, string>>, currentSessionId?: string) {
      const result = await runWithServerHttpBaseUrl(homeUrl, () =>
        runtime.registry.targetActionInvocations!.invoke({
          pluginId,
          localId,
          input,
          ...(currentSessionId ? { sessionId: currentSessionId } : {}),
          surface: 'cli',
          ...(approvalContext ? { approvalContext } : {}),
          ...(requesterAccount ? { requesterAccount } : {}),
        }),
      );
      expect(result.status, JSON.stringify(result)).toBe('executed');
      return 'value' in result ? result.value : undefined;
    },
    async dispose() {
      try {
        await runtime.dispose();
      } finally {
        releasePatProjection?.();
        restoreHttp();
        await home.close();
      }
    },
  };
}

it('uses the admitted Agent Session Account for the cold local-inference install decision', async () => {
  const coldRoot = await mkdtemp(join(tmpdir(), 'happier-cold-optional-runtime-'));
  runtimeModuleBoundary.coldRoot = coldRoot;
  const worker = createVoiceInferenceWorkerLifecycle();
  const localInference = createLocalInferenceService(() => worker);
  try {
    await expect(localInference.status({ task: 'background-removal', model: BIREFNET_LITE_MODEL_PACK_ID }))
      .resolves.toMatchObject({ state: 'needs_runtime' });
    for (const requester of ['agent', 'foreign'] as const) {
      const subject = await setup(requester, { localInference });
      try {
        expect(await subject.invoke('infer')).toEqual({ refused: 'local_inference_runtime_install_forbidden' });
      } finally { await subject.dispose(); }
    }
  } finally {
    runtimeModuleBoundary.coldRoot = undefined;
    try { await worker.stop(); } finally { await rm(coldRoot, { recursive: true, force: true }); }
  }
});

it('uses current admitted PAT requester custody for exact Session reads', async () => {
  const subject = await setup('pat');
  try {
    const requesterSession = sessionsByToken.get(requesterCredentials.token)!;
    const installedSession = sessionsByToken.get(installed.token)!;
    expect(await subject.invoke('read', requesterSession)).toEqual({ found: true });
    // The installed Account's Session is not the token's to read: Home answers the signed read with not found.
    expect(await subject.invoke('read', installedSession)).toEqual({ found: false });

    subject.retireRequester();
    expect(await subject.invoke('read', requesterSession)).toEqual({ refused: 'plugin_sessions_not_authenticated' });
    // Only the token's signed child read reached Home; neither the installed Account's bearer nor the execution token did.
    expect(subject.sessionReads).toEqual(['signed:action.invoke', 'signed:action.invoke']);
    // The runtime's own change feed (below) is the only installed-Account request; none is made for the token's read.
    expect(subject.homeAuthorizations.filter(value => value.includes(' Bearer ') && !value.startsWith('/v2/changes'))).toEqual([]);
  } finally {
    await subject.dispose();
  }
});

it('control: the runtime change feed carries the installed token with no token read', async () => {
  const subject = await setup('pat');
  try {
    await vi.waitFor(() => expect(subject.homeAuthorizations.some(value => value.startsWith('/v2/changes') && value.includes(' Bearer '))).toBe(true));
    expect(subject.sessionReads).toEqual([]);
  } finally {
    await subject.dispose();
  }
});

it.each([
  ['same Account', 'none'],
  ['member requester with admitted custody', 'member'],
  ['agent Session requester with admitted custody', 'agent'],
  ['another person without admitted custody', 'foreign'],
] as const)(
  'plugin Session reads for %s use only that Account',
  async (_label, requester) => {
    const subject = await setup(requester);
    try {
      const installedSession = sessionsByToken.get(installed.token)!;
      const requesterSession = sessionsByToken.get(requesterCredentials.token)!;
      if (requester === 'none') {
        expect(await subject.invoke('read', installedSession)).toEqual({ found: true });
        expect(subject.sessionReads).toEqual([installed.token]);
      } else if (requester === 'foreign') {
        expect(await subject.invoke('read', installedSession)).toEqual({ refused: 'plugin_sessions_not_authenticated' });
        expect(subject.sessionReads).toEqual([]);
      } else {
        // The installed Account's Session is not the requester's to read.
        expect(await subject.invoke('read', installedSession)).toEqual({ found: false });
        expect(await subject.invoke('read', requesterSession)).toEqual({ found: true });
        expect(subject.sessionReads).toEqual([
          requesterCredentials.token,
          requesterCredentials.token,
        ]);
      }
    } finally {
      await subject.dispose();
    }
  },
);

it.each([
  ['same Account', 'none'],
  ['member requester who can read the Session', 'member'],
  ['agent Session requester who can read the Session', 'agent'],
  ['another person without admitted custody', 'foreign'],
] as const)(
  'plugin Session send for %s never writes as the installed Account on the requester\'s behalf',
  async (_label, requester) => {
    const subject = await setup(requester, { sharedWithRequester: true });
    try {
      const installedSession = sessionsByToken.get(installed.token)!;
      const result = await subject.invoke('send', installedSession);
      expect(subject.homeWrites.filter(bearer => bearer === installed.token)).toEqual([]);
      if (requester === 'none') {
        expect(result).toMatchObject({ status: 'accepted' });
        expect(subject.machineWrites).toEqual([{ sessionId: installedSession, requesterAccountId: null }]);
      } else if (requester === 'foreign') {
        expect(result).toEqual({ refused: 'plugin_sessions_not_authenticated' });
        expect(subject.machineWrites).toEqual([]);
      } else {
        // Either refused, or written with the requester's admitted root; never
        // as the installed Account.
        expect(subject.sessionReads).toContain(requesterCredentials.token);
        expect(subject.sessionReads).not.toContain(installed.token);
        expect(subject.machineWrites.every(write => write.requesterAccountId === 'requester-account'),
          JSON.stringify({ result, writes: subject.machineWrites })).toBe(true);
      }
    } finally {
      await subject.dispose();
    }
  },
);

it.each([
  ['same Account', 'none'],
  ['member requester who can read the Session', 'member'],
  ['agent Session requester who can read the Session', 'agent'],
  ['another person without admitted custody', 'foreign'],
] as const)(
  'plugin Session attachment staging for %s reaches the local transfer only for this runtime\'s own Account',
  async (_label, requester) => {
    const subject = await setup(requester, { sharedWithRequester: true });
    try {
      const result = await subject.invoke('materialize', sessionsByToken.get(installed.token)!);
      if (requester === 'none') {
        // Reached the transfer owner, which the boundary refuses.
        expect(subject.localTransfers.length).toBeGreaterThan(0);
        expect(result).toEqual({ refused: 'plugin_session_attachment_unavailable' });
      } else {
        expect(result).toEqual({ refused: 'plugin_sessions_not_authenticated' });
        expect(subject.localTransfers).toEqual([]);
      }
    } finally {
      await subject.dispose();
    }
  },
);

it.each([
  ['same Account', 'none', true, 'plain'],
  ['member requester who can read the Session', 'member', true, 'plain'],
  ['encrypted member requester who can read the plain Session', 'member', true, 'e2ee'],
  ['agent Session requester who can read the Session', 'agent', true, 'plain'],
  ['member requester who cannot read the Session', 'member', false, 'plain'],
  ['another person without admitted custody', 'foreign', true, 'plain'],
] as const)(
  'plugin Session image reads for %s use only that Account',
  async (_label, requester, sharedWithRequester, requesterAccountMode) => {
    const sessionPath = await mkdtemp(join(tmpdir(), 'happier-session-image-'));
    const sessionId = sessionsByToken.get(installed.token)!;
    const subject = await setup(requester, { sharedWithRequester, sessionPath, requesterAccountMode });
    try {
      const sharp = (await import('sharp')).default;
      const bytes = await sharp({ create: { width: 2, height: 1, channels: 4, background: '#ee4411' } }).png().toBuffer();
      const directory = buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory('artifacts'), sessionId);
      await mkdir(join(sessionPath, directory), { recursive: true });
      await writeFile(join(sessionPath, directory, 'capture.png'), bytes);
      const result = await subject.run('image', {
        sessionId,
        path: `${directory}/capture.png`,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: String(bytes.length),
      }, sessionId);
      if (requester === 'foreign') {
        expect(result).toEqual({ refused: 'plugin_sessions_not_authenticated' });
        expect(subject.sessionReads).toEqual([]);
        return;
      }
      expect(result).toEqual(sharedWithRequester
        ? { width: 2, height: 1 }
        : { refused: 'plugin_session_not_found' });
      expect(new Set(subject.sessionReads)).toEqual(new Set([
        requester === 'none' ? installed.token : requesterCredentials.token,
      ]));
    } finally {
      await subject.dispose();
      await rm(sessionPath, { recursive: true, force: true });
    }
  },
);
