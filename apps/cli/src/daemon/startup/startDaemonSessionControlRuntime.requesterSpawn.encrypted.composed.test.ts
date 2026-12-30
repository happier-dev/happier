import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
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
  openPersonSessionStartV1,
  prepareSessionStartActionInvocationV1,
} from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import {
  projectExternalActionRequesterInvocationV1,
  sealExternalActionRequesterAccountContextV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { createPrepareSessionSpawnInput } from '@/session/creation/prepareSessionSpawnInput';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { SESSION_PREPARATION_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import { createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import {
  encodeRequesterCredentials,
  type StoredCredentials,
} from '@/persistence';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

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
  /** No Session defaults travel with the request; the receiver resolves them without the guest's Settings. */
  emptyDefaults?: true;
  /** The guest's CLI authors the request from the guest's own Preset and Settings. */
  cliDefaults?: true;
  /** The request arrives while this daemon is handing over to a fresh one, which then takes over or never comes up. */
  replacement?: 'takes over' | 'fails';
  expectRefusal?: Readonly<{ errorCode: string; reason: string | RegExp; phase?: string }>;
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
    name: "starts from the guest's saved Preset version and applies their defaults for this Machine",
    settingsVersion: 1, cliDefaults: true,
  },
  {
    name: 'waits for a daemon that is being replaced and then leaves the start to the fresh one',
    settingsVersion: 1, replacement: 'takes over',
  },
  {
    name: 'waits for a daemon that is being replaced and starts here when no fresh one comes up',
    settingsVersion: 1, replacement: 'fails',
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
  async ({ settingsVersion, tamper, emptyDefaults, cliDefaults, replacement, expectRefusal }) => {
    const handoff = { begun: replacement !== undefined };
    const admissionDrain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => handoff.begun });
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
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      if (new URL(String(url)).pathname === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
      throw new Error(`Unexpected Home request: ${new URL(String(url)).pathname}`);
    });
    // The launch is the physical boundary: the child it starts creates the Session on the Home
    // with the bootstrap received here, so this records whose custody that bootstrap holds.
    const launches: Array<Readonly<{ bootstrap: AdmittedRequesterSessionBootstrap; options: SpawnSessionOptions }>> = [];
    const lifecycle = createSpawnNewSessionLifecycleActionHandler({
      serverId: homeId,
      // No case here gets as far as a running Agent.
      awaitAgentSessionOpen: async () => { throw new Error('Unexpected Agent start'); },
      stopSession: async () => { throw new Error('Unexpected Session stop'); },
      spawnSession: async options => {
        if (!options.requesterSessionBootstrap) throw new Error('Guest launch without the guest bootstrap');
        expect(await options.requesterSessionBootstrap.isCurrent()).toBe(true);
        launches.push({ bootstrap: options.requesterSessionBootstrap, options });
        if (replacement) return await fixture.runtime.spawnSession(options);
        return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Physical child intentionally unavailable' };
      },
    });
    // The Home socket is routed back to the real folder receiver on this Machine.
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
    registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager });
    // What is installed on this Machine is its own fact, answered at the transport boundary.
    const invokeNative = async (request: Parameters<typeof machineRpc.callExactMachineRpc>[0]) => {
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
      }
      if (request.method === RPC_METHODS.CAPABILITIES_DETECT) {
        return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: 1, data: {
          installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
          signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
      }
      return await rpcHandlerManager.invokeLocal(request.method, request.prepareRequest ? request.prepareRequest() : request.request,
        { signal: request.signal });
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeNative);
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeNative);
    const transport = createMachineSessionDirectTargetTransport({ machineId: 'machine', spawnLifecycleHandler: lifecycle,
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }) });
    let machine: ApiMachineClient | null = null;
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'daemon'),
      activeServerDir: join(directory, 'daemon', 'servers', homeId),
      serverId: homeId, serverHttpBaseUrl: endpoint, machineId: 'machine', custodianAccountId: 'alice',
      credentials: { token: aliceToken, encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'connected-services'),
      registry: new ConnectedServiceRuntimeRegistry(),
      getApiMachineForSessions: () => machine,
      trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      startup: {
        admissionDrain,
        resolveSessionSpawnDirectTargetTransport: () => transport,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }),
      },
    });
    if (replacement) {
      // The computer's own client owns the running Action, as it does in an installed daemon.
      machine = new ApiMachineClient(aliceToken, { id: 'machine', encryptionMode: 'plain',
        metadata: { host: 'worker', platform: 'linux', happyCliVersion: 'dev', homeDir: directory, happyHomeDir: directory },
        metadataVersion: 1, daemonState: null, daemonStateVersion: 0 });
      vi.spyOn(machine, 'invokeLocalMachineAction').mockImplementation(async (method, request, options) =>
        await invokeNative({ method, request, signal: options?.signal } as Parameters<typeof invokeNative>[0]));
    }
    let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    try {
      currentnessChannel = await createRequesterCurrentnessSocketHarness();
      const installation = fixture.installation;
      const ingress = fixture.runtime.externalActionIngressOwner;
      if (!installation || !ingress?.prepareRequesterAccountContext) throw new Error('Missing actual daemon ingress');
      const requestId = 'row4-guest-start';
      const target = { kind: 'machine' as const, machineId: 'machine' };
      const authored = SessionSpawnNewInputV2Schema.parse({
        executionTarget: { serverId: homeId, machineId: 'machine' },
        directory: { kind: 'path', path: directory },
        creationKey: SessionCreationKeyV1Schema.parse('manual:row4-guest-start'),
        connectedServices: { v: 1, bindingsByServiceId: {} },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      });
      // The guest's own CLI prepares the request on the guest's device, from the guest's Settings.
      const guestSettings = accountSettingsParse({
        sessionDefaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
        actionsSettingsV1: { v: 1, actions: {}, machineApprovalProfiles: { machine: 'guest-strict' } },
      });
      const guestLogin = { ...bobCredentials, credentialProvenance: 'stored_session' as const };
      const guestOperation = createInvocationSavedSecretOperationContextV1({
        credentials: guestLogin, serverHttpBaseUrl: endpoint, isCurrent: async () => true,
        snapshot: { settings: guestSettings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
          scopeKey: resolveAccountSettingsScopeKeyForToken(bobToken) },
      });
      const guestPresetId = 'bob-review-preset';
      const guestPresetRevision = 7;
      const guestCli = cliDefaults ? await (async () => {
        const preset = ProfileRecordV1Schema.parse({
          v: 1, id: guestPresetId, enabled: true, promptStack: [], secretBindings: {}, skillSeeds: [],
          definition: { kind: 'inline', profile: {
            v: SESSION_PRESET_BODY_VERSION, id: guestPresetId, name: 'Bob review', createdAt: 1, updatedAt: 2,
          } },
        });
        const profileActionExecute = createProfileActionExecuteV1({ operations: createProfileOperations({
          readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
            controlRevision: 'absent', records: [{ record: preset, revision: guestPresetRevision }],
            diagnostics: [], referenceGuardRevision: 1 }),
          writeRecord: async () => { throw new Error('Start must not edit the Preset'); },
          deleteRecord: async () => { throw new Error('Start must not delete the Preset'); },
        }) });
        const input = { ...authored, profileId: guestPresetId };
        const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
        const deps = { profileActionExecute };
        const opened = await openPersonSessionStartV1(input, deps, context);
        if (!opened.ok) throw new Error(`The guest's Preset did not open: ${opened.errorCode}`);
        const prepare = createPrepareSessionSpawnInput({
          token: bobToken, mode: 'plain', sessionId: '', ctx: null, serverId: homeId, serverHttpBaseUrl: endpoint,
          savedSecretOperationContext: guestOperation, credentials: guestLogin,
        }, { serverId: homeId, serverHttpBaseUrl: endpoint },
        { spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); } });
        return prepareSessionStartActionInvocationV1(prepare, input, opened.context, deps, opened.documents);
      })() : null;
      const input = guestCli?.input ?? authored;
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
        context: guestCli?.context ?? (emptyDefaults ? { surface: 'cli', actionCaller: { kind: 'host' }, authority: 'present_user' } : {
          surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user',
          // The app captures the Account's Session defaults on its own device and carries them.
          sessionCreationDefaults: {
            context: buildManagedSessionDefaultsContext({}),
            defaultPermissionMode: input.permissionMode,
            authoredChoices: { executionTarget: input.executionTarget, agentTarget: input.agentTarget },
          },
        }),
        requesterPolicy: { requestId, input, settings: { v: 1, actions: {} }, ...(settingsVersion === undefined ? {} : { settingsVersion }) },
      });
      if (!invocation || 'ok' in invocation) throw new Error(`Requester policy was not admitted: ${JSON.stringify(invocation)}`);
      const boxed = sealExternalActionRequesterAccountContextV1({
        authorization, purpose: { kind: 'external_action' },
        credentials: await encodeRequesterCredentials(bobCredentials), accountProofKeys: resolveAccountProofKeys(bobCredentials),
        transportMaterial, invocation, ...await readOwnInstallationRecipient(installation),
        randomBytes: nacl.randomBytes,
      });
      const execution = executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId: 'session.spawn_new', envelope,
        principal: ExternalActionAccountServerPrincipalV1Schema.parse({ accountId: 'bob', authentication, authority: 'present_user' }),
        currentMachineId: 'machine', currentServerId: homeId, currentServerHttpBaseUrl: endpoint,
        currentInstallationId: installation.installationId, executionAuthorization: boxed,
        externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
        verifyExecutionAuthorization: async () => true,
        prepareRequesterAccountContext: ingress.prepareRequesterAccountContext,
        resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption, executor: ingress.executor,
      });
      if (replacement) {
        await Promise.race([execution, vi.waitFor(() => expect(launches).toHaveLength(1), { timeout: 30_000 })]);
        if (replacement === 'takes over') admissionDrain.beginRetainedDrain();
        else { handoff.begun = false; admissionDrain.notifyPluginHandoffChanged(); }
      }
      const outcome = await execution;
      const refusedPhases = phaseDiagnostics.mock.calls
        .filter(([message]) => message === '[external-action-phase]').map(([, diagnostic]) => diagnostic);
      if (!expectRefusal) {
        // Admission passed and the executor answered with a sealed result.
        expect(outcome, JSON.stringify({ outcome, refusedPhases })).toMatchObject({ kind: 'response' });
        const answered = outcome.kind === 'response'
          ? openExternalActionResponseV2({ envelope: outcome.response, binding, request: envelope, material: transportMaterial }) : null;
        // Both origins reach the launch once, as the guest, and open nobody's Settings.
        expect(launches.length, JSON.stringify({ answered })).toBe(1);
        expect(launches[0]?.bootstrap.attribution).toEqual({
          serverId: homeId, accountId: 'bob', machineId: 'machine', installationId: installation.installationId });
        expect(launches[0]?.bootstrap.credentials.token).toBe(bobToken);
        if (replacement) {
          const said = JSON.stringify(answered);
          if (replacement === 'takes over') {
            expect(said).toContain('daemon_draining');
            expect(said).toContain(SESSION_PREPARATION_FAILURE_PREVIEWS.daemon_draining);
          }
          // This fixture has no Agent program: the start was tried here.
          else expect(said).not.toContain('daemon_draining');
          expect(said).not.toContain('requester_account_context');
        }
        for (const read of machineReads) {
          expect(read).toContain('"x-happier-action-execution-authorization":"home-root"');
          expect(read).not.toContain(aliceToken);
        }
        expect(settingsReads).toEqual([]);
        if (cliDefaults) {
          expect(launches[0]?.options).toMatchObject({
            approvalProfileId: 'guest-strict',
            permissionMode: 'read-only',
            startProvenance: { profileId: guestPresetId, profileRevision: { record: guestPresetRevision } },
          });
        }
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
        expect(cause).toMatchObject({ phase: expectRefusal.phase ?? 'external_action.envelope_admission', errorCode: expectRefusal.errorCode });
      } else expect(reason).toMatch(expectRefusal.reason);
      // The reason is a closed name: no key, token or digest travels with it.
      const text = JSON.stringify(outcome);
      expect(text).not.toContain(bobToken);
      expect(text).not.toContain(signedDigest);
    } finally {
      try {
        await machine?.shutdown();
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
