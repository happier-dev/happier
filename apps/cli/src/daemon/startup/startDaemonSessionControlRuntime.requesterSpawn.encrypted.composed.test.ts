import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import {
  ExternalActionSignedAuthenticationV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionAccountServerPrincipalV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
  projectExternalActionRequesterInvocationV1,
  sealExternalActionRequesterAccountContextV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { createPrepareSessionSpawnInput } from '@/session/creation/prepareSessionSpawnInput';
import { logger } from '@/ui/logger';
import { createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import {
  encodeRequesterCredentials,
  type StoredCredentials,
} from '@/persistence';

// A second Account (an e2ee Account on a Machine it can use) starts a Session on the owner's
// Machine with the request the app sends: the one-request installation-sealed frame, the
// sealed requester context and the requester invocation policy. The Home HTTP and the physical
// launch are the only boundaries; the installed ingress and requester admission stay real.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Scenario = Readonly<{
  name: string;
  settingsVersion?: number;
  tamper?: 'digest' | 'profile' | 'key';
  /** The CLI authors no Session defaults; the receiver resolves them without the guest's Settings. */
  emptyDefaults?: true;
  expectRefusal?: Readonly<{ errorCode: string; reason: string | RegExp }>;
}>;

// Each refusal family carries its closed reason beside the public code, so a refused
// Start can be diagnosed without the daemon's private log.
const scenarios: readonly Scenario[] = [
  { name: 'admits a request that sends the Settings version its approval decision came from', settingsVersion: 1 },
  {
    name: 'authors a CLI request with empty defaults without the guest Saved Secret Settings',
    settingsVersion: 1, emptyDefaults: true,
  },
  {
    name: 'names the requester Settings refusal for a client older than the receiver, never an envelope refusal',
    expectRefusal: { errorCode: 'requester_account_material_unavailable', reason: /^$/u },
  },
  {
    name: 'names the authorization phase when the signed root does not bind this envelope',
    settingsVersion: 1, tamper: 'digest',
    expectRefusal: { errorCode: 'invalid_encrypted_envelope', reason: 'authorization_envelope_digest' },
  },
  {
    name: 'names the requester preparation when the requester custody is refused',
    settingsVersion: 1, tamper: 'profile',
    expectRefusal: { errorCode: 'invalid_encrypted_envelope', reason: 'requester_prepare_refused' },
  },
  {
    name: 'names the strict open when the sealed request does not open under the admitted key',
    settingsVersion: 1, tamper: 'key',
    expectRefusal: { errorCode: 'invalid_encrypted_envelope', reason: /^strict_open_/u },
  },
];

it.each(scenarios)(
  "an e2ee guest Session start on the owner's Machine through the real daemon ingress $name",
  async ({ settingsVersion, tamper, emptyDefaults, expectRefusal }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-row4-guest-start-'));
    const homeId = 'srv_row4_guest_start';
    const endpoint = 'https://row4-guest-start.test';
    const requesterAccountId = tamper === 'profile' ? 'mallory' : 'bob';
    const bobToken = `e30.${Buffer.from(
      JSON.stringify({ sub: 'bob', tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } }),
    ).toString('base64url')}.signature`;
    const aliceToken = `e30.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    const bobCredentials: StoredCredentials = { token: bobToken, encryption: { type: 'legacy', secret: nacl.randomBytes(32) } };
    const phaseDiagnostics = vi.spyOn(logger, 'warnLocalFile');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return Response.json({ id: requesterAccountId });
      throw new Error(`Unexpected Home fetch: ${path}`);
    }));
    const settingsReads: string[] = [];
    const machineReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, config?: { headers?: Record<string, unknown> }) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: requesterAccountId } };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
          updatedAt: 1, settingsVersion: 1, accountScopedWriteV2At: 1 } };
      }
      if (url.endsWith('/v2/account/settings')) settingsReads.push(String(config?.headers?.Authorization));
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.includes('/v2/session-organization')) {
        return { status: 200, data: { snapshot: { schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [],
          tags: [], tagAssignments: [], orderEntries: [], labels: [] } } };
      }
      if (url.includes('/v2/sessions')) return { status: 200, data: { sessions: [], hasNext: false } };
      if (url.endsWith('/v1/machines/machine')) {
        machineReads.push(JSON.stringify(config));
        return { status: 200, data: { machine: { ...createAvailableSessionSpawnMachineSnapshot('machine'),
          access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } } };
      }
      throw new Error(`Unexpected Home read: ${new URL(url).pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
      if (url.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
      if (url.endsWith('/v2/sessions/query')) return { status: 200, data: { sessions: [], hasNext: false } };
      if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      throw new Error(`Unexpected Home write: ${new URL(url).pathname}`);
    });
    // The launch is the physical boundary; this test decides admission, not the launch.
    const lifecycle = createSpawnNewSessionLifecycleActionHandler({
      serverId: homeId,
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Physical child intentionally unavailable' }),
    });
    const transport = createMachineSessionDirectTargetTransport({ machineId: 'machine', spawnLifecycleHandler: lifecycle });
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'daemon'),
      activeServerDir: join(directory, 'daemon', 'servers', homeId),
      serverId: homeId, serverHttpBaseUrl: endpoint, machineId: 'machine', custodianAccountId: 'alice',
      credentials: { token: aliceToken, encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'connected-services'),
      registry: new ConnectedServiceRuntimeRegistry(),
      trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      startup: {
        resolveSessionSpawnDirectTargetTransport: () => transport,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }),
      },
    });
    let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    try {
      currentnessChannel = await createRequesterCurrentnessSocketHarness();
      const installation = fixture.installation;
      const ingress = fixture.runtime.externalActionIngressOwner;
      if (!installation || !ingress?.prepareRequesterAccountContext) throw new Error('Missing actual daemon ingress');
      const requestId = 'row4-guest-start';
      const target = { kind: 'machine' as const, machineId: 'machine' };
      const input = SessionSpawnNewInputV2Schema.parse({
        executionTarget: { serverId: homeId, machineId: 'machine' },
        directory: { kind: 'path', path: directory },
        creationKey: SessionCreationKeyV1Schema.parse('manual:row4-guest-start'),
        connectedServices: { v: 1, bindingsByServiceId: {} },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      });
      const authentication = ExternalActionSignedAuthenticationV1Schema.parse({ kind: 'account', tokenEpoch: 0 });
      const transportMaterial = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
      const sealedWith = tamper === 'key' ? { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) } : transportMaterial;
      const binding = { serverIdentityId: homeId, accountId: 'bob', actionId: 'session.spawn_new' as const, requestId, target, authentication };
      const envelope = sealExternalActionRequestV2({
        input, writePolicy: 'invocation', projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        material: sealedWith, randomBytes: nacl.randomBytes, binding,
      });
      const signedDigest = computeExternalActionRequestEnvelopeDigestV1(
        tamper === 'digest' ? { ...envelope, requestId: 'another-request' } : envelope,
      );
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'home-root',
        binding: {
          accountId: 'bob', custodianAccountId: 'alice', authentication, accountEncryptionMode: 'e2ee',
          machineId: 'machine', installationId: installation.installationId, serverIdentityId: homeId,
          actionId: 'session.spawn_new', requestId, requestEnvelopeDigest: signedDigest, target, admittedMachineRole: 'use',
          ...('machineRuntimeDemand' in envelope && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        },
      });
      const invocation = projectExternalActionRequesterInvocationV1({
        actionId: 'session.spawn_new', account: { accountId: 'bob', serverId: homeId }, target, authentication,
        context: emptyDefaults ? { surface: 'cli', actionCaller: { kind: 'host' }, authority: 'present_user' } : {
          surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user',
          // The app captures the Account's Session defaults on its own device and carries them.
          sessionCreationDefaults: {
            context: buildManagedSessionDefaultsContext({}),
            defaultPermissionMode: input.permissionMode,
            authoredChoices: { executionTarget: input.executionTarget, agentTarget: input.agentTarget },
          },
        },
        requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, ...(settingsVersion === undefined ? {} : { settingsVersion }) },
      });
      if (!invocation || 'ok' in invocation) throw new Error(`Requester policy was not admitted: ${JSON.stringify(invocation)}`);
      const boxed = sealExternalActionRequesterAccountContextV1({
        authorization, purpose: { kind: 'external_action' },
        credentials: encodeRequesterCredentials(bobCredentials, { requesterAccountId: 'bob', targetOwnerAccountId: 'alice' }),
        transportMaterial, invocation, installationPublicKey: decodeBase64(installation.publicKey, 'base64url'),
        randomBytes: nacl.randomBytes,
      });
      const outcome = await executeExternalAction({
        actionId: 'session.spawn_new', envelope,
        principal: ExternalActionAccountServerPrincipalV1Schema.parse({ accountId: 'bob', authentication, authority: 'present_user' }),
        currentMachineId: 'machine', currentServerId: homeId, currentServerHttpBaseUrl: endpoint,
        currentInstallationId: installation.installationId, executionAuthorization: boxed,
        externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
        verifyExecutionAuthorization: async () => true,
        prepareRequesterAccountContext: ingress.prepareRequesterAccountContext,
        resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption, executor: ingress.executor,
      });
      const refusedPhases = phaseDiagnostics.mock.calls
        .filter(([message]) => message === '[external-action-phase]').map(([, diagnostic]) => diagnostic);
      if (!expectRefusal) {
        // Admission passed and the executor answered with a sealed result.
        expect(outcome, JSON.stringify({ outcome, refusedPhases })).toMatchObject({ kind: 'response' });
        expect(refusedPhases).toEqual([]);
        const answered = outcome.kind === 'response'
          ? openExternalActionResponseV2({ envelope: outcome.response, binding, request: envelope, material: transportMaterial }) : null;
        // Authoring is complete for both origins: the Start reached the target step, read the
        // Machine under the guest's signed authorization, and opened nobody's Settings. This fixture connects no Machine socket.
        expect(answered).toMatchObject({ ok: false, errorCode: 'spawn_failed', effectAttempted: false,
          failureCause: { phase: 'session.target_preparation' } });
        expect(machineReads.length).toBeGreaterThan(0);
        for (const read of machineReads) {
          expect(read).toContain('"x-happier-action-execution-authorization":"home-root"');
          expect(read).not.toContain(aliceToken);
        }
        expect(settingsReads).toEqual([]);
        if (!emptyDefaults) return;
        const requester = await ingress.prepareRequesterAccountContext({ authorization: boxed });
        if (!requester) throw new Error('Missing admitted guest context');
        try {
          const prepared = await createPrepareSessionSpawnInput({ token: aliceToken, mode: 'plain', sessionId: '', ctx: null,
            serverId: homeId, serverHttpBaseUrl: endpoint, credentials: { token: aliceToken, encryption: null } }, { serverId: homeId, serverHttpBaseUrl: endpoint },
          { spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); } })(input, {
            surface: 'cli', authority: 'present_user', externalActionTarget: target,
            externalActionExecutionAuthorization: requester.authorization });
          // The guest's unread defaults are reported, never replaced by the custodian's.
          expect(prepared.defaults.unavailableDefaults).toContainEqual(expect.objectContaining({
            errorCode: 'requester_account_material_unavailable', details: { requirement: 'requester_account_settings' } }));
          expect(settingsReads).toEqual([]);
        } finally { await requester.dispose(); }
        return;
      }
      expect(outcome).toMatchObject({ kind: 'invalid_request', errorCode: expectRefusal.errorCode, requestId });
      const cause = outcome.kind === 'invalid_request' ? outcome.failureCause : undefined;
      const reason = cause && !('kind' in cause) ? cause.nativeErrorReason ?? '' : '';
      if (typeof expectRefusal.reason === 'string') {
        expect(reason).toBe(expectRefusal.reason);
        expect(cause).toMatchObject({ phase: 'external_action.envelope_admission', errorCode: expectRefusal.errorCode });
      } else expect(reason).toMatch(expectRefusal.reason);
      // The reason is a closed name: no key, token or digest travels with it.
      const text = JSON.stringify(outcome);
      expect(text).not.toContain(bobToken);
      expect(text).not.toContain(signedDigest);
    } finally {
      try {
        await fixture.dispose();
      } finally {
        try {
          await currentnessChannel?.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  },
);
