import { createHash } from 'node:crypto';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';

import {
  assertPersonalHomeServerArtifactCapability,
  getFirstPartyComponentCatalogEntry,
  prepareFirstPartyComponentPayloadFromGitHubRelease,
} from '@happier-dev/cli-common/firstPartyRuntime';
import {
  type PersonalHomeCreateProgressReporter,
  type PersonalHomeRuntimeTarget,
} from '@happier-dev/cli-common/systemTasks';
import { DATABASE_UPGRADE_STEP_ID } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';
import { runPersonalHomeBootstrapFromSystemTasks } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/bootstrapSystemTasks';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { SYSTEM_TASK_PROTOCOL_VERSION } from '@happier-dev/protocol/system/tasks/spec';
import type { HomeConnectionDescriptorV1, SystemTaskSpec } from '@happier-dev/protocol';
import { resolvePublicReleaseRingIdForLabel } from '@happier-dev/release-runtime/releaseRings';

import { encodeBase64, getRandomBytes } from '@/api/encryption';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readKeyChallengeRefusal } from '@/auth/readKeyChallengeRefusal';
import { configuration, reloadConfiguration } from '@/configuration';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
  readStoredCredentialCustodyForServerId,
  removeStoredCredentialsForServerId,
  writeCredentialsTokenOnlyForServerId,
} from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, useServerProfile } from '@/server/serverProfiles';
import {
  readProtectedLocalStateFile,
  removeProtectedLocalStateFile,
  writeProtectedLocalStateFileAtomic,
} from '@/utils/fs/protectedLocalState';

import { runSystemTaskToCompletion } from '../systemTaskCliRunner';
import type { handleSetupCommand } from '../setup';


function custodyPath(serverUrl: string, serverIdentityId?: string): string {
  const key = createHash('sha256').update(`${serverUrl}\0${serverIdentityId ?? ''}`).digest('hex');
  return join(configuration.happyHomeDir, 'personal-home-bootstrap', `${key}.seed`);
}

async function readSeed(serverUrl: string, serverIdentityId?: string): Promise<Uint8Array | null> {
  try {
    const raw = (await readProtectedLocalStateFile(custodyPath(serverUrl, serverIdentityId))).trim();
    const bytes = new Uint8Array(Buffer.from(raw, 'base64'));
    return bytes.length === 32 ? bytes : null;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeSeed(serverUrl: string, seed: Uint8Array, serverIdentityId?: string): Promise<boolean> {
  const path = custodyPath(serverUrl, serverIdentityId);
  await writeProtectedLocalStateFileAtomic(path, Buffer.from(seed).toString('base64'), { authority: 'owned' });
  const readback = await readSeed(serverUrl, serverIdentityId);
  return readback != null && Buffer.from(readback).equals(Buffer.from(seed));
}

async function requestToken(endpoint: string, secret: Uint8Array, home: {
  canonicalServerUrl: string;
  serverIdentityId: string;
}): Promise<string> {
  const baseUrl = endpoint.replace(/\/+$/u, '');
  const post = (path: string, body: unknown) => fetchWithCredentialRedirectRefusal(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
    },
    body: JSON.stringify(body),
  });
  const issued = await post('/v1/auth/challenge', {});
  if (!issued.ok) throw new Error(`Personal Home proof challenge returned HTTP ${issued.status}`);
  const challenge = KeyChallengeV2IssueResponseSchema.parse(await issued.json());
  if (await readKeyChallengeRefusal({
    challenge, serverIdentityId: home.serverIdentityId, serverUrl: home.canonicalServerUrl, endpointUrl: baseUrl,
  })) {
    throw new Error('Personal Home proof challenge did not match the admitted Home');
  }
  const pair = tweetnacl.sign.keyPair.fromSeed(secret);
  let response: Response;
  try {
    const proofSuite = 'ed25519';
    const input = createKeyChallengeProofSigningInputV3({
      proofSuite, purpose: 'account', credentialKind: 'account', locator: pair.publicKey, challenge,
    });
    response = await post('/v1/auth', {
      challengeId: challenge.challengeId,
      proofSuite,
      publicKey: encodeBase64(pair.publicKey),
      signature: encodeBase64(tweetnacl.sign.detached(input, pair.secretKey)),
    });
  } finally {
    pair.secretKey.fill(0);
  }
  const body = await response.json().catch(() => null) as { token?: unknown; error?: unknown } | null;
  if (!response.ok) throw Object.assign(new Error(String(body?.error ?? `Authentication failed (${response.status})`)), { code: body?.error });
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!token) throw new Error('Authentication returned no token.');
  return token;
}

async function probeEndpoint(endpoint: string, token?: string) {
  const snapshot = await observeServerFeaturesSnapshot({ serverUrl: endpoint, ...(token ? { token } : {}) });
  if (snapshot.status !== 'ready') return { status: snapshot.status === 'error' ? 'unreachable' as const : 'unsupported' as const };
  const serverIdentityId = String(snapshot.features.capabilities.serverIdentity.serverIdentityId ?? '').trim();
  if (!serverIdentityId) return { status: 'unsupported' as const };
  const anonymous = snapshot.features.capabilities.auth.signup.methods.find((method) => method.id === 'anonymous');
  const descriptor = snapshot.features.homeConnectionDescriptor;
  return {
    status: 'ready' as const,
    serverIdentityId,
    storagePolicy: snapshot.features.capabilities.encryption.storagePolicy,
    anonymousSignup: anonymous ? (anonymous.enabled ? 'enabled' as const : 'disabled' as const) : 'unknown' as const,
    ...(descriptor?.homeServerIdentityId === serverIdentityId ? { homeConnectionDescriptor: descriptor } : {}),
  };
}

export async function createLocalPersonalHome(
  runtime: PersonalHomeRuntimeTarget,
  options: Readonly<{
    allowErasedRuntimeRecreate?: boolean;
    signal?: AbortSignal;
    onEvent?: PersonalHomeCreateProgressReporter;
  }> = {},
) {
  let lastStep: string | undefined;
  const report: PersonalHomeCreateProgressReporter = event => {
    if (event.stepId === lastStep) return;
    lastStep = event.stepId;
    options.onEvent?.(event);
  };
  const reportStart = (stepId: string) => report({ type: 'progress', stepId, tsMs: Date.now() });
  const prepared = await prepareFirstPartyComponentPayloadFromGitHubRelease({
    componentId: 'happier-server',
    channel: resolvePublicReleaseRingIdForLabel(runtime.channel),
    ...(options.onEvent ? {
      onProgress: ({ phase }) => {
        if (phase === 'resolvingRelease' || phase === 'downloading') reportStart('personal_home.acquire');
        if (phase === 'verifying') reportStart('personal_home.verify_payload');
        if (phase === 'unpacking') reportStart('personal_home.unpack_payload');
      },
    } : {}),
  });
  try {
    // Seed custody is the first durable bootstrap write, so purpose admission
    // must happen here as well as at the lower-level install mutation boundary.
    // Both checks use the same artifact-contract owner.
    await assertPersonalHomeServerArtifactCapability({
      payloadRoot: prepared.payloadRoot,
      provenance: { channel: runtime.channel, versionId: prepared.versionId },
    });
    const executable = join(
      prepared.payloadRoot,
      `${getFirstPartyComponentCatalogEntry('happier-server').binaryRelativePath}${process.platform === 'win32' ? '.exe' : ''}`,
    );
    const { getLiveSystemTasksRunnerAdapter } = await import('@/capabilities/systemTasks/liveSystemTasksRunner');
    const runner = getLiveSystemTasksRunnerAdapter({
      personalHomeRuntime: { ...runtime, preparedServer: { binaryPath: executable, versionId: prepared.versionId } },
    });
    let completedDescriptor: HomeConnectionDescriptorV1 | undefined;
    let observedServerIdentityId = '';
    let proofTarget: Parameters<typeof requestToken>[2] | undefined;
    const readBootstrapCredentials = async (serverIdentityId: string) => {
      const profile = await getServerProfile(serverIdentityId).catch((error: unknown) => {
        if (error instanceof Error && error.message === `Server profile not found: ${serverIdentityId}`) return null;
        throw error;
      });
      if (profile?.homeConnectionDescriptor?.homeServerIdentityId === serverIdentityId) {
        const credentials = await readStoredCredentialCustodyForServerId(profile.id);
        if (credentials) return credentials;
      }
      return await readStoredCredentialCustodyForServerId(serverIdentityId);
    };
    const result = await runPersonalHomeBootstrapFromSystemTasks({
      ...(options.onEvent ? { onClosingSignup: () => reportStart('personal_home.close_signup') } : {}),
      deps: {
        runRelayTask: async (kind, { anonymousSignupEnabled, ...taskOptions }) => await runSystemTaskToCompletion({
          runner: runner as never,
          spec: {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            kind,
            params: {
              target: { kind: 'local' },
              ...runtime,
              ...taskOptions,
              ...(anonymousSignupEnabled === undefined ? {} : {
                env: { AUTH_ANONYMOUS_SIGNUP_ENABLED: anonymousSignupEnabled ? '1' : '0' },
              }),
            },
          } as SystemTaskSpec,
          signal: options.signal,
          ...(options.onEvent ? {
            onEvent: event => {
              if (lastStep === 'personal_home.close_signup' || event.type !== 'progress') return;
              if (event.stepId === 'relay.install' || event.stepId === DATABASE_UPGRADE_STEP_ID || event.stepId === 'relay.start') report(event);
            },
          } : {}),
        }),
        probeEndpoint: async (endpoint, token) => {
          const snapshot = await probeEndpoint(endpoint, token);
          if (snapshot.status === 'ready') {
            observedServerIdentityId = snapshot.serverIdentityId;
            proofTarget = {
              serverIdentityId: snapshot.serverIdentityId,
              canonicalServerUrl: snapshot.homeConnectionDescriptor?.canonicalServerUrl ?? endpoint,
            };
            if (snapshot.homeConnectionDescriptor) completedDescriptor = snapshot.homeConnectionDescriptor;
          }
          return snapshot;
        },
        readCredentials: async ({ serverIdentityId }) => await readBootstrapCredentials(serverIdentityId),
        preparePendingBootstrapSeed: async ({ serverUrl, serverIdentityId, allowCreate }) => {
          let seed = await readSeed(serverUrl, serverIdentityId) ?? await readSeed(serverUrl);
          if (!seed && allowCreate) {
            seed = getRandomBytes(32);
            if (!(await writeSeed(serverUrl, seed))) return false;
          }
          if (!seed) return false;
          return serverIdentityId ? await writeSeed(serverUrl, seed, serverIdentityId) : true;
        },
        createLocalAccount: async ({ endpoint, canonicalServerUrl, serverIdentityId }) => {
          const seed = await readSeed(canonicalServerUrl, serverIdentityId);
          if (!seed) throw new Error('Personal Home seed custody is unavailable.');
          if (!proofTarget || proofTarget.serverIdentityId !== serverIdentityId) throw new Error('Personal Home proof target is unavailable');
          try {
            return { token: await requestToken(endpoint, seed, { ...proofTarget, canonicalServerUrl }) };
          } finally {
            seed.fill(0);
          }
        },
        persistCredentials: async ({ serverIdentityId, credentials }) => {
          await writeCredentialsTokenOnlyForServerId(serverIdentityId, credentials);
          const readback = await readStoredCredentialCustodyForServerId(serverIdentityId);
          return readback?.token === credentials.token && readback?.encryption === null;
        },
        verifyAuthenticatedAccess: async ({ endpoint, token }) => {
          const response = await fetchWithCredentialRedirectRefusal(`${endpoint.replace(/\/+$/u, '')}/v1/auth/ping`, { headers: { Authorization: `Bearer ${token}` } }).catch((error: unknown) => {
            if (error instanceof CredentialRequestRedirectError) throw error;
            return null;
          });
          return response?.status === 200;
        },
        probeAnonymousSignupRefused: async ({ endpoint }) => {
          if (!proofTarget) throw new Error('Personal Home proof target is unavailable');
          const randomSeed = getRandomBytes(32);
          try {
            await requestToken(endpoint, randomSeed, proofTarget);
            return false;
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'signup-disabled') return true;
            throw error;
          } finally {
            randomSeed.fill(0);
          }
        },
        clearPendingBootstrapSeed: async ({ serverUrl, serverIdentityId }) => {
          await Promise.all([
            removeProtectedLocalStateFile(custodyPath(serverUrl), { authority: 'owned' }).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
            }),
            removeProtectedLocalStateFile(custodyPath(serverUrl, serverIdentityId), { authority: 'owned' }).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
            }),
          ]);
          return (await readSeed(serverUrl)) === null && (await readSeed(serverUrl, serverIdentityId)) === null;
        },
        preflightCompletedProfile: () => undefined,
        adoptCompletedProfile: async ({ connectionDescriptor, serverIdentityId }) => {
          const descriptor = connectionDescriptor ?? completedDescriptor;
          if (!descriptor) throw new Error('Personal Home descriptor is unavailable.');
          const adopted = await adoptServerProfileHomeConnectionDescriptor({
            descriptor,
            suggestedName: serverIdentityId,
            observation: 'exact',
            use: false,
          });
          if (adopted.profile.id !== serverIdentityId) {
            const provisionalCredentials = await readStoredCredentialCustodyForServerId(serverIdentityId);
            const credentials = provisionalCredentials ?? await readStoredCredentialCustodyForServerId(adopted.profile.id);
            if (!credentials?.token || credentials.encryption !== null) throw new Error('Verified Personal Home credentials are unavailable.');
            if (provisionalCredentials) {
              await writeCredentialsTokenOnlyForServerId(adopted.profile.id, { token: credentials.token });
              const copied = await readStoredCredentialCustodyForServerId(adopted.profile.id);
              if (copied?.token !== credentials.token || copied.encryption !== null) {
                throw new Error('Personal Home profile credential move could not be verified.');
              }
              await removeStoredCredentialsForServerId(serverIdentityId);
            }
          }
          return { id: adopted.profile.id };
        },
      },
      allowErasedRuntimeRecreate: options.allowErasedRuntimeRecreate === true,
    });
    if (!completedDescriptor) {
      throw new Error('Personal Home bootstrap completed without a verified Home connection descriptor.');
    }
    return {
      profileId: result.profileId,
      homeServerIdentityId: observedServerIdentityId,
      canonicalServerUrl: result.receipt.canonicalServerUrl,
      accountCreated: result.accountCreated,
      descriptor: completedDescriptor,
    };
  } finally {
    try {
      await prepared.cleanup();
    } catch (error) {
      console.warn('Could not remove the Personal Home setup files.', error);
    }
  }
}

export async function reconcileCreatedPersonalHome(
  profileId: string,
  deps: Readonly<{
    useProfile?: typeof useServerProfile;
    reload?: typeof reloadConfiguration;
    runSetup?: typeof handleSetupCommand;
    onEvent?: PersonalHomeCreateProgressReporter;
    quiet?: boolean;
    signal?: AbortSignal;
    replaceServices?: boolean;
    switchChannel?: boolean;
  }> = {},
): Promise<void> {
  await (deps.useProfile ?? useServerProfile)(profileId);
  (deps.reload ?? reloadConfiguration)();
  const runSetup = deps.runSetup ?? (await import('../setup')).handleSetupCommand;
  await runSetup(
    [
      '--server', profileId, '--skip-providers', '--yes',
      ...(deps.replaceServices === true ? ['--replace-services'] : []),
      ...(deps.switchChannel === true ? ['--switch-channel'] : []),
    ],
    {
      quiet: deps.quiet === true,
      invocation: 'authenticated-home-create-continuation',
      ...(deps.onEvent ? { onHomeCreateProgress: deps.onEvent } : {}),
    },
    deps.signal,
  );
}
