import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';

import type { SystemTaskJsonObject, SystemTaskResult, SystemTaskSpec } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const boundaries = vi.hoisted(() => ({
  prepareArtifact: vi.fn(),
  fetchFeatures: vi.fn(),
  getRunner: vi.fn(),
}));

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
  return {
    ...actual,
    prepareFirstPartyComponentPayloadFromGitHubRelease: boundaries.prepareArtifact,
  };
});

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: boundaries.fetchFeatures,
  observeServerFeaturesSnapshot: boundaries.fetchFeatures,
}));

vi.mock('@/capabilities/systemTasks/liveSystemTasksRunner', () => ({
  getLiveSystemTasksRunnerAdapter: boundaries.getRunner,
}));

type RuntimeState = {
  installed: boolean;
  healthy: boolean;
  dataPresent: boolean;
  anonymousSignupEnabled: boolean | null;
};

const canonicalServerUrl = 'http://127.0.0.1:43123';
const serverIdentityId = 'srv_personal_home_boundary';
const descriptor = {
  v: 1 as const,
  homeServerIdentityId: serverIdentityId,
  canonicalServerUrl,
  revision: 1,
  endpoints: [{
    kind: 'iroh' as const,
    endpointId: 'c'.repeat(64),
    relayUrls: ['https://relay.example.test/'],
  }],
};

function success(taskId: string, data: unknown): SystemTaskResult {
  return {
    protocolVersion: 1,
    taskId,
    ok: true,
    data: data as never,
  };
}

function statusResult(taskId: string, state: RuntimeState): SystemTaskResult {
  return success(taskId, {
    channel: 'dev',
    mode: 'user',
    installed: state.installed,
    dataPresent: state.dataPresent,
    version: state.installed ? '0.3.0-dev' : null,
    relayUrl: canonicalServerUrl,
    healthy: state.healthy,
    purpose: state.installed ? { kind: 'personal-home', canonicalServerUrl } : null,
    anonymousSignupEnabled: state.anonymousSignupEnabled,
    service: { active: state.healthy, enabled: state.installed },
  });
}

function installRunner(params: Readonly<{
  homeDir: string;
  state: RuntimeState;
  mutations: string[];
  rejectPersonalHomeArtifact?: boolean;
}>) {
  let taskSequence = 0;
  const results = new Map<string, SystemTaskResult>();
  const start = vi.fn(async ({ spec }: Readonly<{ spec: SystemTaskSpec }>) => {
    const taskId = `task-${++taskSequence}`;
    if (spec.kind === 'relay.runtime.status.v1') {
      results.set(taskId, statusResult(taskId, params.state));
    } else if (spec.kind === 'relay.runtime.installOrUpdate.v1') {
      if (params.rejectPersonalHomeArtifact) {
        results.set(taskId, {
          protocolVersion: 1,
          taskId,
          ok: false,
          error: {
            code: 'personal_home_artifact_update_required',
            message: 'The selected Happier server artifact does not support local Personal Home creation. Update Happier and try again.',
          },
        });
        return { taskId };
      }
      const taskParams = spec.params;
      if (!taskParams || typeof taskParams !== 'object' || Array.isArray(taskParams)) {
        throw new Error('Personal Home install task must carry object parameters.');
      }
      const taskParamsObject = taskParams as SystemTaskJsonObject;
      const env = taskParamsObject.env;
      const signup = env && typeof env === 'object' && 'AUTH_ANONYMOUS_SIGNUP_ENABLED' in env ? env.AUTH_ANONYMOUS_SIGNUP_ENABLED : undefined;
      if (signup !== '0' && signup !== '1') {
        throw new Error('Personal Home install task must carry its signup policy.');
      }
      const anonymousSignupEnabled = signup === '1';
      if (!params.state.installed) {
        const custodyDir = join(params.homeDir, 'personal-home-bootstrap');
        const custodyFiles = await readdir(custodyDir);
        expect(custodyFiles).toHaveLength(1);
        expect(custodyFiles[0]).toMatch(/\.seed$/u);
        if (process.platform !== 'win32') {
          expect((await stat(join(custodyDir, String(custodyFiles[0])))).mode & 0o777).toBe(0o600);
        }
      }
      params.mutations.push(`install:${String(anonymousSignupEnabled)}`);
      params.state.installed = true;
      params.state.healthy = true;
      params.state.dataPresent = anonymousSignupEnabled === false;
      params.state.anonymousSignupEnabled = anonymousSignupEnabled;
      results.set(taskId, success(taskId, null));
    } else {
      throw new Error(`Unexpected Personal Home task: ${spec.kind}`);
    }
    return { taskId };
  });
  boundaries.getRunner.mockReturnValue({
    start,
    poll: async ({ taskId }: Readonly<{ taskId: string; cursor: number }>) => ({
      events: [],
      nextCursor: 0,
      result: results.get(taskId) ?? null,
      pendingPrompt: null,
    }),
    respond: async () => undefined,
  });
  return start;
}

function readyFeatures(state: RuntimeState) {
  return {
    status: 'ready' as const,
    features: {
      features: {},
      capabilities: {
        serverIdentity: { serverIdentityId },
        server: {},
        auth: { signup: { methods: [{ id: 'anonymous', enabled: state.anonymousSignupEnabled !== false }] } },
        encryption: { storagePolicy: 'plaintext_only' as const },
      },
      homeConnectionDescriptor: descriptor,
    },
  };
}

// Settle the release boundary's partial mock and the startup graph during
// collection, before starting the first case's bootstrap clock.
const { writePersonalHomeServerArtifactCapability: writeInitialArtifactCapability } =
  await import('@happier-dev/cli-common/firstPartyRuntime');
await import('./createLocalPersonalHome');

describe('createLocalPersonalHome production adapter', () => {
  const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL'] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.unstubAllGlobals();
    vi.resetModules();
    boundaries.prepareArtifact.mockReset();
    boundaries.fetchFeatures.mockReset();
    boundaries.getRunner.mockReset();
  });

  it.each([canonicalServerUrl, null])('admits the artifact and preserves seed custody throughout bootstrap (configured address %s)', async configuredAddress => {
    await withTempDir('happier-local-home-adapter-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });
      const payloadRoot = join(homeDir, 'artifact');
      await mkdir(payloadRoot, { recursive: true });
      const cleanup = vi.fn(async () => undefined)
        .mockRejectedValueOnce(Object.assign(new Error('scratch folder is busy'), { code: 'EBUSY' }));
      boundaries.prepareArtifact.mockResolvedValue({
        componentId: 'happier-server',
        channel: 'publicdev',
        versionId: 'server-v0.3.0-dev',
        payloadRoot,
        source: 'https://release.example.test/server.tar.gz',
        cleanup,
      });
      const [
        { adoptServerProfileHomeConnectionDescriptor },
        { readStoredCredentialCustodyForServerId, readStoredCredentialsForServerId },
      ] = await Promise.all([
        import('@/server/serverProfiles'),
        import('@/persistence'),
      ]);
      (await import('@/configuration')).reloadConfiguration();
      const { createLocalPersonalHome: createInitialPersonalHome, reconcileCreatedPersonalHome } =
        await import('./createLocalPersonalHome');
      await writeInitialArtifactCapability(payloadRoot);

      const preexisting = await adoptServerProfileHomeConnectionDescriptor({
        descriptor,
        suggestedName: 'My Personal Home',
        observation: 'exact',
        use: false,
      });
      expect(preexisting.profile.id).not.toBe(serverIdentityId);

      const state: RuntimeState = { installed: false, healthy: false, dataPresent: false, anonymousSignupEnabled: null };
      const mutations: string[] = [];
      const start = installRunner({ homeDir, state, mutations });
      boundaries.fetchFeatures.mockImplementation(async ({ token }: Readonly<{ token?: string }>) => {
        const snapshot = readyFeatures(state);
        // A Home without relays shows its connection descriptor only to a signed-in reader.
        const { homeConnectionDescriptor, ...publicFeatures } = snapshot.features;
        return {
          ...snapshot,
          features: {
            ...publicFeatures,
            ...(token === legacyAccountToken ? { homeConnectionDescriptor } : {}),
            capabilities: {
              ...snapshot.features.capabilities,
              auth: { ...snapshot.features.capabilities.auth, keyChallenge: { v2: true } },
            },
          },
        };
      });
      const payload = Buffer.from(JSON.stringify({ sub: 'personal-home-account', provenance: {
        v: 1, kind: 'account', authority: 'present_user',
      } })).toString('base64url');
      const legacyAccountToken = `hdr.${payload}.sig`;
      let authRequests = 0;
      const challenge = {
        challengeId: 'local-home-bootstrap-challenge', nonce: 'random-nonce',
        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        audience: { origin: configuredAddress, serverIdentityId },
      };
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/challenge')) return Response.json(challenge);
        if (url.endsWith('/v1/auth/ping')) return new Response(null, { status: 200 });
        if (url.endsWith('/v1/auth')) {
          const body = JSON.parse(String(init?.body));
          if (body.challengeId !== challenge.challengeId || body.proofSuite !== 'ed25519') {
            return Response.json({ error: 'invalid-proof' }, { status: 400 });
          }
          const locator = new Uint8Array(Buffer.from(body.publicKey, 'base64'));
          const signature = new Uint8Array(Buffer.from(body.signature, 'base64'));
          const valid = tweetnacl.sign.detached.verify(createKeyChallengeProofSigningInputV3({
            proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator, challenge,
          }), signature, locator);
          expect(valid).toBe(true);
          authRequests += 1;
          return authRequests === 1
            ? new Response(JSON.stringify({ token: legacyAccountToken }), { status: 200 })
            : new Response(JSON.stringify({ error: 'signup-disabled' }), { status: 403 });
        }
        throw new Error(`Unexpected network request: ${url}`);
      }));

      const result = await createInitialPersonalHome({ channel: 'dev', mode: 'user' });
      await reconcileCreatedPersonalHome(result.profileId, { runSetup: vi.fn(async () => {}) });
      const { configuration } = await import('@/configuration');
      expect(configuration.activeServerId).toBe(result.profileId);

      expect(result).toEqual({
        profileId: preexisting.profile.id,
        homeServerIdentityId: serverIdentityId,
        canonicalServerUrl,
        accountCreated: true,
        descriptor,
      });
      expect(mutations).toEqual(['install:true', 'install:false']);
      expect(start).toHaveBeenCalled();
      await expect(readStoredCredentialCustodyForServerId(preexisting.profile.id))
        .resolves.toMatchObject({ token: legacyAccountToken, encryption: null });
      await expect(readStoredCredentialCustodyForServerId(serverIdentityId)).resolves.toBeNull();
      // The person who creates the Home on this computer is signed in on it.
      await expect(readStoredCredentialsForServerId(preexisting.profile.id))
        .resolves.toMatchObject({ token: legacyAccountToken });
      await expect(readdir(join(homeDir, 'personal-home-bootstrap'))).resolves.toEqual([]);

      const repeated = await createInitialPersonalHome({ channel: 'dev', mode: 'user' });
      expect(repeated).toEqual({
        profileId: preexisting.profile.id,
        homeServerIdentityId: serverIdentityId,
        canonicalServerUrl,
        accountCreated: false,
        descriptor,
      });
      expect(authRequests).toBe(3);
      await expect(readStoredCredentialCustodyForServerId(preexisting.profile.id))
        .resolves.toMatchObject({ token: legacyAccountToken, encryption: null });
      await expect(readStoredCredentialCustodyForServerId(serverIdentityId)).resolves.toBeNull();
      expect(cleanup).toHaveBeenCalledTimes(2);
    });
  }, 90_000);

  it('surfaces shared runtime artifact admission before runtime, network, credential, or profile mutation', async () => {
    await withTempDir('happier-local-home-admission-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      const payloadRoot = join(homeDir, 'incompatible-artifact');
      await mkdir(payloadRoot, { recursive: true });
      const cleanup = vi.fn(async () => undefined);
      boundaries.prepareArtifact.mockResolvedValue({
        componentId: 'happier-server', channel: 'stable', versionId: 'server-v0.2.11', payloadRoot, source: null, cleanup,
      });
      const start = installRunner({
        homeDir,
        state: { installed: false, healthy: false, dataPresent: false, anonymousSignupEnabled: null },
        mutations: [],
        rejectPersonalHomeArtifact: true,
      });
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const { listServerProfiles } = await import('@/server/serverProfiles');
      const { readStoredCredentialsForServerId } = await import('@/persistence');
      const { createLocalPersonalHome } = await import('./createLocalPersonalHome');
      const previousProfiles = await listServerProfiles();
      await expect(createLocalPersonalHome({ channel: 'stable', mode: 'user' })).rejects.toMatchObject({
        code: 'personal_home_artifact_update_required',
      });

      expect(start).not.toHaveBeenCalled();
      expect(boundaries.fetchFeatures).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await listServerProfiles()).toEqual(previousProfiles);
      await expect(readStoredCredentialsForServerId(serverIdentityId)).resolves.toBeNull();
      await expect(readdir(join(homeDir, 'personal-home-bootstrap'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(cleanup).toHaveBeenCalledOnce();
    });
  }, 90_000);

  it('passes cancellation into the local system-task bootstrap before starting runtime mutation', async () => {
    await withTempDir('happier-local-home-cancel-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      const payloadRoot = join(homeDir, 'artifact');
      await mkdir(payloadRoot, { recursive: true });
      const cleanup = vi.fn(async () => {
        throw Object.assign(new Error('scratch folder is busy'), { code: 'EBUSY' });
      });
      boundaries.prepareArtifact.mockResolvedValue({
        componentId: 'happier-server', channel: 'publicdev', versionId: 'server-v0.3.0-dev', payloadRoot, source: null, cleanup,
      });
      const [{ writePersonalHomeServerArtifactCapability }, { createLocalPersonalHome }] = await Promise.all([
        import('@happier-dev/cli-common/firstPartyRuntime'),
        import('./createLocalPersonalHome'),
      ]);
      await writePersonalHomeServerArtifactCapability(payloadRoot);
      const start = installRunner({
        homeDir,
        state: { installed: false, healthy: false, dataPresent: false, anonymousSignupEnabled: null },
        mutations: [],
      });
      const controller = new AbortController();
      controller.abort();

      await expect(createLocalPersonalHome(
        { channel: 'dev', mode: 'user' },
        { allowErasedRuntimeRecreate: true, signal: controller.signal },
      )).rejects.toMatchObject({ code: 'cancelled' });

      expect(start).not.toHaveBeenCalled();
      expect(cleanup).toHaveBeenCalledOnce();
    });
  }, 90_000);

  it('asks for an update when the local Home answers without the features setup needs', async () => {
    await withTempDir('happier-local-home-unsupported-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      const payloadRoot = join(homeDir, 'artifact');
      await mkdir(payloadRoot, { recursive: true });
      boundaries.prepareArtifact.mockResolvedValue({
        componentId: 'happier-server', channel: 'publicdev', versionId: 'server-v0.3.0-dev', payloadRoot, source: null, cleanup: vi.fn(async () => undefined),
      });
      const [{ writePersonalHomeServerArtifactCapability }, { createLocalPersonalHome }] = await Promise.all([
        import('@happier-dev/cli-common/firstPartyRuntime'),
        import('./createLocalPersonalHome'),
      ]);
      await writePersonalHomeServerArtifactCapability(payloadRoot);
      installRunner({
        homeDir, mutations: [],
        state: { installed: false, healthy: false, dataPresent: false, anonymousSignupEnabled: null },
      });
      boundaries.fetchFeatures.mockResolvedValue({ status: 'unsupported', reason: 'endpoint_missing' });

      await expect(createLocalPersonalHome({ channel: 'dev', mode: 'user' }))
        .rejects.toMatchObject({ code: 'personal_home_endpoint_update_required' });
    });
  });

  it('keeps credential and profile authority unchanged when account creation fails after runtime admission', async () => {
    await withTempDir('happier-local-home-account-failure-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      const payloadRoot = join(homeDir, 'artifact');
      await mkdir(payloadRoot, { recursive: true });
      const cleanup = vi.fn(async () => undefined);
      boundaries.prepareArtifact.mockResolvedValue({
        componentId: 'happier-server', channel: 'publicdev', versionId: 'server-v0.3.0-dev', payloadRoot, source: null, cleanup,
      });
      const [
        { writePersonalHomeServerArtifactCapability },
        { createLocalPersonalHome },
        { listServerProfiles },
        { readStoredCredentialsForServerId },
      ] = await Promise.all([
        import('@happier-dev/cli-common/firstPartyRuntime'),
        import('./createLocalPersonalHome'),
        import('@/server/serverProfiles'),
        import('@/persistence'),
      ]);
      await writePersonalHomeServerArtifactCapability(payloadRoot);

      const state: RuntimeState = { installed: false, healthy: false, dataPresent: false, anonymousSignupEnabled: null };
      const mutations: string[] = [];
      const start = installRunner({ homeDir, state, mutations });
      boundaries.fetchFeatures.mockImplementation(async () => readyFeatures(state));
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/challenge')) return Response.json({
          challengeId: 'account-failure-challenge', nonce: 'random-nonce',
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
          audience: { origin: canonicalServerUrl, serverIdentityId },
        });
        if (url.endsWith('/v1/auth')) {
          return new Response(JSON.stringify({ error: 'account-creation-failed' }), { status: 500 });
        }
        throw new Error(`Unexpected network request: ${url}`);
      }));

      const previousProfiles = await listServerProfiles();
      await expect(createLocalPersonalHome({ channel: 'dev', mode: 'user' })).rejects.toThrow('account-creation-failed');

      expect(start).toHaveBeenCalled();
      expect(mutations).toEqual(['install:true']);
      expect(await listServerProfiles()).toEqual(previousProfiles);
      await expect(readStoredCredentialsForServerId(serverIdentityId)).resolves.toBeNull();
      // Pending seed custody intentionally remains retryable; it is not profile or credential authority.
      expect((await readdir(join(homeDir, 'personal-home-bootstrap'))).length).toBeGreaterThan(0);
      expect(cleanup).toHaveBeenCalledOnce();
    });
  });
});
