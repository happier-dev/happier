import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { expect, vi } from 'vitest';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionServerPrincipalV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectSourcesListOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionRequesterInvocationV1Schema, isManagedControllerCodecActionV1, projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MachineInstallationProofPayloadV1Schema, MachineInstallationProofV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV1ResponseSchema, ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ApiMachineClient } from '@/api/apiMachine';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { DaemonPluginStructuredMessageActionExecuteRequestSchema, DaemonPluginStructuredMessageActionExecuteResponseSchema } from '@happier-dev/protocol';
import { prepareWorkspaceFileExport } from './prepareWorkspaceFileExport';
import type { ActionOperationRpcContext } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { defineProtocolObject, FileDownloadDestinationV1ProtocolSchema, FileDownloadResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { logger } from '@/ui/logger';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const confirmationSource = new URL('../../../../ui/sources/sync/ops/actions/presentUserConfirmation.ts', import.meta.url).href;
const { bindPresentUserActionConfirmation }: {
  bindPresentUserActionConfirmation(actionId: 'daemon.filesystem.download', input: unknown, context: ActionExecutorContext,
    reviewDigest?: string): ActionExecutorContext;
} = await import(confirmationSource);

const boundary = vi.hoisted(() => ({ home: '' }));
vi.mock('@/configuration', async importOriginal => {
  const original = await importOriginal<typeof import('@/configuration')>();
  return { ...original, configuration: { ...original.configuration,
    get happyHomeDir() { return boundary.home; }, set happyHomeDir(value: string) { boundary.home = value; },
    get logsDir() { return join(boundary.home, 'logs'); },
  } };
});
// The daemon's physical listener is replaced; installed Action admission/replay stays real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));

export const DOWNLOAD_PLUGIN_ID = 'external.deferred-download';
export const transferRootToken = (accountId: string, actionId: string, requestId: string) => `transfer-root:${accountId}:${actionId}:${requestId}`;

export async function setup(approvalRequired: boolean, providerDownload = false, postDownloadRead = false,
  providerPlugin?: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['plugins'][number],
  resolveContributes?: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['resolveContributes'],
  readRequesterHome?: (url: URL) => Readonly<{ status: number; data: unknown }> | undefined) {
  boundary.home = await mkdtemp(join(tmpdir(), 'happier-approved-transfer-'));
  const directory = boundary.home;
  // Observe the real file-log boundary; preserve its implementation and the
  // phase owner's closed diagnostics instead of exposing the thrown value.
  const localFileWarnings = vi.spyOn(logger, 'warnLocalFile');
  const env = createEnvKeyScope(['HAPPIER_MACHINE_RPC_WORKING_DIRECTORY']);
  env.patch({ HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: directory });
  const homeId = 'srv_transfer_custody';
  const endpoint = 'https://transfer-custody.test';
  const token = (accountId: string, terminal = false) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
    provenance: { v: 1, kind: terminal ? 'terminal' : 'account', authority: terminal ? 'account_automation' : 'present_user' } })).toString('base64url')}.signature`;
  const credentials = { token: token('alice', true), encryption: null };
  // Bob's work on Alice's Machine: his own sign-in, or the one the Home made from it for that Machine.
  const bobSignInForMachine = createOtherComputerSignInToken('bob', 'machine');
  const bobSignIns = [token('bob'), token('bob', true), bobSignInForMachine];
  const currentness = await createRequesterCurrentnessSocketHarness();
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const settings = { actionsSettingsV1: { v: 1, ...(approvalRequired
    ? { actions: { 'daemon.filesystem.download': { approvalRequiredSurfaces: ['ui'] } } }
    : { approvalWaivedSurfaces: { 'daemon.filesystem.download': ['ui'] } }) } };
  let artifact: Record<string, unknown> | undefined;
  let requesterRevoked = false;
  let originalRootVerifications = 0;
  const postDownloadReadCredentials: Array<'account' | 'terminal' | 'other-computer'> = [];
  let notifyApproval!: () => void;
  const approvalCreated = new Promise<void>(resolve => { notifyApproval = resolve; });
  const cancellation = new AbortController();
  const nativeFetch = globalThis.fetch;
  // Home HTTP is the external boundary. Artifact mode parsing, CAS transitions,
  // requester rehydration, approval execution and operation ownership remain real.
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
    const target = new URL(String(url));
    if (target.origin !== endpoint) return nativeFetch(url, options);
    if (target.pathname === '/v1/account/profile') return Response.json({ id: [credentials.token, token('alice')]
      .some(value => new Headers(options?.headers).get('authorization')?.includes(value)) ? 'alice' : 'bob' });
    if (target.pathname === '/v1/features' || target.pathname === '/v1/features/authenticated') return Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    throw new Error(`Unexpected Home fetch: ${target.pathname}`);
  }));
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') {
      const accountId = [credentials.token, token('alice')].some(value => String(options?.headers?.Authorization).includes(value)) ? 'alice' : 'bob';
      return { status: 200, data: { id: accountId } };
    }
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
    const requesterResponse = readRequesterHome?.(new URL(String(url)));
    if (requesterResponse) {
      // A foreign Machine's installed Account cannot lend its catalog or credentials.
      if (!bobSignIns.some(value => options?.headers?.Authorization === `Bearer ${value}`)) {
        return { status: 403, data: { error: 'access_denied' } };
      }
      return requesterResponse;
    }
    if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), artifact ? [artifact] : []) };
    if (artifact && path === `/v1/artifacts/${artifact.id}`) return { status: 200, data: artifact };
    if (/^\/v1\/artifacts\/[^/]+$/u.test(path)) return { status: 404, data: {} };
    throw new Error(`Unexpected Home read: ${path}`);
  });
  vi.spyOn(axios, 'request').mockImplementation(async options => {
    const path = new URL(String(options.url)).pathname;
    if (path !== '/v1/projects/sources' || options.method !== 'GET') throw new Error(`Unexpected Home request: ${path}`);
    // The containing Action proof does not authorize arbitrary child HTTP.
    // The canonical requester port spends Bob's retained Account credential;
    // Alice's custodian/approval credential must never satisfy this boundary.
    const authorization = options.headers?.Authorization;
    if (!bobSignIns.some(value => authorization === `Bearer ${value}`))
      return { status: 403, data: { error: 'access_denied' } };
    expect(options.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
    expect(options.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBeUndefined();
    expect(options.headers?.[AUTHORITY_CEILING_HEADER_V1]).toBe('account_automation');
    {
      postDownloadReadCredentials.push(authorization === `Bearer ${bobSignInForMachine}` ? 'other-computer'
        : authorization === `Bearer ${token('bob', true)}` ? 'terminal' : 'account');
      // Observe the real payload disposal (including its requester release),
      // not merely the receiver ACK, before the handler's next service call.
      if (postDownloadReadCredentials.length === 1) await new Promise<void>((resolve, reject) => {
        let unsubscribe = () => {};
        const check = async () => {
          try {
            if ((await lifecycle.activity.read()).items.length !== 0) return;
            unsubscribe();
            resolve();
          } catch (error) {
            unsubscribe();
            reject(error);
          }
        };
        unsubscribe = lifecycle.activity.subscribe(() => { void check(); });
        void check();
      });
    }
    return { status: 200, data: ProjectSourcesListOutputV1Schema.parse({ ok: true, sources: [], coverage: { complete: true, nextCursor: null } }) };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, options);
    if (otherComputerSignIn) return otherComputerSignIn;
    const availability = readBundledPluginAvailabilityHttpFixture(path, body);
    if (availability) return { status: 200, data: availability };
    if (path === '/v1/artifacts/read') return artifactReadResponse(body,
      id => artifact?.id === id ? { ...artifact, id } : null);
    if (path === '/v1/machines/machine/admission/verify') {
      // Substitute authenticated Home HTTP, retaining the real installed
      // receiver's complete signed admission payload and requester identity.
      if (!body || typeof body !== 'object' || !('v' in body) || body.v !== 1
        || !('context' in body) || !('proof' in body) || !('method' in body))
        throw new Error('Machine admission requires its canonical signed request');
      const { v: _version, proof: proofInput, ...rpcAdmission } = body;
      const admission = SocketRpcMachineAdmissionContextV1Schema.parse(rpcAdmission.context);
      const proof = MachineInstallationProofV1Schema.parse(proofInput);
      const ok = admission.actorAccountId === 'bob' && admission.custodianAccountId === 'alice'
        && verifyMachineInstallationProof({ publicKey: readInstallationMlDsa65PublicKey(installation), proof, payload: MachineInstallationProofPayloadV1Schema.parse({
          version: 1, accountId: 'alice', machineId: 'machine', installationId: installation.installationId, rpcAdmission,
        }) });
      return { status: ok ? 200 : 403, data: ok ? { v: 1, ok: true } : { error: 'access_denied' } };
    }
    if (path.endsWith('/execution-authorization/verify')) {
      if (path === '/v1/actions/action.invoke/execution-authorization/verify') {
        originalRootVerifications += 1;
        if (requesterRevoked) return { status: 403, data: {} };
      }
      return { status: 200, data: { ok: true } };
    }
    if (path === '/v1/artifacts') {
      const value = readCarrierMutation(body);
      const ownerAccountId = [credentials.token, token('alice')].some(value => String(options?.headers?.Authorization).includes(value)) ? 'alice' : 'bob';
      artifact = { ...value, ownerAccountId, access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      notifyApproval();
      return { status: 200, data: { id: value.id, headerVersion: 1, bodyVersion: 1 } };
    }
    if (artifact && path === `/v1/artifacts/${artifact.id}`) {
      const value = readCarrierMutation(body);
      expect(value.expectedHeaderVersion).toBe(artifact.headerVersion);
      expect(value.expectedBodyVersion).toBe(artifact.bodyVersion);
      artifact = { ...artifact, ...value, headerVersion: Number(artifact.headerVersion) + 1, bodyVersion: Number(artifact.bodyVersion) + 1 };
      return { status: 200, data: { success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
    }
    throw new Error(`Unexpected Home write: ${path}`);
  });
  const createProvider = async () => providerDownload || providerPlugin ? await createAuthoredAdmittedPluginRuntimeFixture({
    happyHomeDir: directory,
    controller: pluginReloadController,
    ...(resolveContributes ? { resolveContributes } : {}),
    plugins: providerPlugin ? [providerPlugin] : [{ manifest: createPluginManifestV2Fixture({ id: DOWNLOAD_PLUGIN_ID, contributes: { actions: [{
      id: 'download', title: 'Download provider bytes', scopes: ['global'], surfaces: ['ui', 'agent', 'mcp'],
      dangerLevel: 'writesLocal', execution: { target: 'daemon' }, placementBindings: [],
      confirmation: { title: 'Download provider bytes?' }, confirmationWhen: { presentUserUi: false },
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
      inputSchema: defineProtocolObject({ destination: FileDownloadDestinationV1ProtocolSchema }, { policy: 'closed' }).jsonSchema,
      resultSchema: FileDownloadResultV1ProtocolSchema.jsonSchema,
    }] } }), files: { 'daemon.mjs': `export function activate(api) {
      api.actions.register('download', async (input, context) => {
        const completed = await context.services.fs.prepareDownload({
          name: 'provider.bin', bytes: new Uint8Array([0, 255, 137, 80]), destination: input.destination,
        }, { signal: new AbortController().signal });
        ${postDownloadRead ? `if (completed.success) { await context.services.actions.execute('projects.sources.list', { serverId: ${JSON.stringify(homeId)} }, { signal: context.signal }); await context.services.actions.execute('projects.sources.list', { serverId: ${JSON.stringify(homeId)} }, { signal: context.signal }); }` : ''}
        return completed;
      });
    }` } }],
    runtimeOptions: { ...(postDownloadRead ? { scopedActionRuntime: { credentials,
      actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => accountSettingsParse(settings) }) } } : {}),
      resolveCurrentMachineId: () => 'machine',
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }) },
  }) : null;
  let provider: Awaited<ReturnType<typeof createProvider>> = null;
  let machine!: ApiMachineClient;
  const installed = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory,
    activeServerDir: join(directory, 'servers', homeId), serverId: homeId, serverHttpBaseUrl: endpoint,
    machineId: 'machine', custodianAccountId: 'alice', credentials,
    connectedServicesMaterializationBaseDir: join(directory, 'connected-services'), registry: new ConnectedServiceRuntimeRegistry(),
    trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    getApiMachineForSessions: () => machine,
    beforeStartup: async () => {
      // The registry captures this real Home configuration at construction.
      provider = await createProvider();
      await writeStoredCredentialsForServerId(homeId, credentials);
      await readOrCreateInstallationIdentity();
      machine = new ApiMachineClient(credentials.token, { id: 'machine', encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
      { directPeerServerLifecycle: lifecycle });
    },
    startup: { ...(providerDownload || providerPlugin ? { pluginRuntimeController: pluginReloadController } : {}),
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }) },
  });
  const installation = installed.installation!;
  const ingress = installed.runtime.externalActionIngressOwner!;
  machine.setRPCHandlers({ spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Unexpected launch' }),
    stopSession: async () => false, requestShutdown: () => {}, directTransferExport: {
      prepareExportSession: async request => {
        if (request.t !== 'workspace_file_download_v1') throw new Error('Unexpected non-file export');
        return prepareWorkspaceFileExport({ lifecycle, request, accessPolicy: { kind: 'restrictedRoots', roots: [directory] } });
      },
      releaseExportSession: transferId => { lifecycle.clearPublishedTransfer(transferId); },
    },
  }, { externalActionIngressOwner: ingress });
  const context: ActionOperationRpcContext = { machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine',
    installationId: installation.installationId, role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
  const invokeRawDownloadRpc = async (input: unknown) => {
    // Home admitted the Machine actor, with no private requester policy.
    return await machine.invokeLocalMachineAction(RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD,
      createTargetedActionRpcRequestV1(input, { kind: 'machine', machineId: 'machine' }), {
        signal: cancellation.signal,
        rpcContext: { ...context, callerAuthority: 'present_user' },
      });
  };
  const invoke = async (actionId: 'daemon.filesystem.download' | 'approval.request.decide' | 'action.invoke', input: unknown, requestId: string,
    actorAccountId = 'bob', surface: 'ui' | 'agent' = 'ui', presentUserConfirmation?: ActionExecutorContext['presentUserConfirmation']) => {
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input });
    const authority = surface === 'agent' ? 'account_automation' as const : 'present_user' as const;
    const authentication = { kind: surface === 'agent' ? 'terminal' as const : 'account' as const, tokenEpoch: 0 };
    // Home signs the admitted role. These contributed Actions use the wrapper's Manage policy.
    const admittedMachineRole = actorAccountId === 'alice' || actionId === 'action.invoke' ? 'manage' : 'use';
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: transferRootToken(actorAccountId, actionId, requestId), binding: {
      accountId: actorAccountId, custodianAccountId: 'alice', authentication, accountEncryptionMode: 'plain', machineId: 'machine',
      installationId: installation.installationId, admittedMachineRole, serverIdentityId: homeId, actionId, requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target } });
    const recipient = { ...await readOwnInstallationRecipient(installation), randomBytes };
    const confirmation = presentUserConfirmation ? { presentUserConfirmation } : {};
    const boxed = actorAccountId !== 'alice' && isManagedControllerCodecActionV1(authorization.binding)
      ? (() => {
        const invocation = projectExternalActionRequesterInvocationV1({ actionId, target, authentication,
          account: { accountId: actorAccountId, serverId: homeId },
          context: { actionCaller: { kind: 'host' }, surface, authority, ...confirmation },
          requesterPolicy: { requestId, input, settings: normalizeActionsSettingsV1(settings.actionsSettingsV1), settingsVersion: 1 },
        });
        if (!invocation || 'ok' in invocation) throw new Error('Requester download policy was not admitted');
        return sealManagedControllerActionCodecV1({ authorization, invocation,
          material: { type: 'dataKey', machineKey: randomBytes(32) }, ...recipient });
      })()
      : sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
        invocation: ExternalActionRequesterInvocationV1Schema.parse({ caller: { kind: 'host' }, surface, authority, ...confirmation }),
        credentials: { token: token(actorAccountId, surface === 'agent') }, ...recipient });
    // Terminal (agent) requests arrive through CLI ingress; the sealed invocation keeps its own surface.
    const outcome = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, surface: surface === 'agent' ? 'cli' : 'ui', signal: cancellation.signal,
      principal: ExternalActionServerPrincipalV1Schema.parse({ accountId: actorAccountId, authentication, authority }),
      currentMachineId: 'machine', currentServerId: homeId, currentServerHttpBaseUrl: endpoint, currentInstallationId: installation.installationId,
      currentAccountId: 'alice',
      executionAuthorization: boxed, externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
      verifyExecutionAuthorization: async () => true, prepareRequesterAccountContext: ingress.prepareRequesterAccountContext,
      resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption, executor: ingress.executor });
    if (outcome.kind !== 'response') throw new Error(`Unexpected ingress result: ${JSON.stringify(outcome)}`);
    if (outcome.response.v !== 1) throw new Error('Unexpected encrypted ingress response');
    return outcome.response.execution;
  };
  let uiConfirmations = 0;
  const invokeUiConfirmed = async (actionId: 'daemon.filesystem.download', input: unknown, requestId: string) => {
    const review = await invoke(actionId, input, requestId);
    expect(review).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    if (review.ok || !review.details || typeof review.details !== 'object'
      || !('reviewDigest' in review.details) || typeof review.details.reviewDigest !== 'string') {
      throw new Error('Native confirmation must carry its canonical review digest');
    }
    expect(artifact).toBeUndefined();
    expect(lifecycle.getState().publishedTransferCount).toBe(0);
    // Only the person's Confirm press is substituted. The canonical binding,
    // sealed invocation and receiving review comparison remain real.
    const confirmed = bindPresentUserActionConfirmation(actionId, input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, runtimeAccountId: 'bob', serverIdentityId: homeId,
      actionRequestId: requestId, externalActionTarget: { kind: 'machine', machineId: 'machine' },
    }, review.details.reviewDigest);
    uiConfirmations++;
    return invoke(actionId, input, requestId, 'bob', 'ui', confirmed.presentUserConfirmation);
  };
  const list = async (requester: boolean | string = true) => ActionOperationListV1ResponseSchema.parse(await machine.invokeLocalMachineAction(
    ACTION_OPERATION_RPC_METHODS_V2.list, {}, requester ? { rpcContext: typeof requester === 'string'
      ? { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: requester } } : context } : undefined));
  const invokeMountedDownload = async (pluginId: string, localId: string, viewId: string, input: unknown, fileUploadSourceId?: string) => {
    const occurrenceId = provider?.registry.readPluginOccurrenceId?.(pluginId);
    if (!occurrenceId) throw new Error('Expected the mounted download occurrence');
    const sourceCustody = provider?.registry.readPluginSourceCustody?.(pluginId);
    const materializationRef = provider?.registry.resolveCurrentPluginMaterializationRef?.(pluginId);
    return DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(await machine.invokeLocalMachineAction(
      RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
      DaemonPluginStructuredMessageActionExecuteRequestSchema.parse({
        machineId: 'machine', requestId: 'mounted-csv-download', executionSurface: 'ui',
        qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId, localId }),
        expectedContributorOccurrenceId: occurrenceId, input, presentUserIntent: 'confirmed',
        ...(fileUploadSourceId ? { fileUploadSourceId } : {}),
        invocation: { kind: 'mountedPluginSurface', mountedBinding: {
          pluginId, contributionLocalId: viewId, occurrenceId, sourceCustody, materializationRef,
        } },
      }), { signal: cancellation.signal, rpcContext: { ...context, callerAuthority: 'present_user' },
        localActionContext: { surface: 'ui', authority: 'present_user' } }));
  };
  return { directory, lifecycle, invoke, invokeRawDownloadRpc, invokeUiConfirmed, invokeMountedDownload, readUiConfirmations: () => uiConfirmations, approvalCreated, list,
    readActionPhaseDiagnostics: () => localFileWarnings.mock.calls
      .filter(([message]) => message === '[external-action-phase]').map(([, diagnostic]) => diagnostic),
    readProviderActivationFacts: () => provider?.registry.targetActivationFacts ?? [],
    approvalOwnerAccountId: () => artifact?.ownerAccountId,
    revokeRequester: () => { requesterRevoked = true; },
    originalRootVerifications: () => originalRootVerifications,
    postDownloadReadCredentials: () => [...postDownloadReadCredentials],
    publishWithoutRequester: (runtimeAccountId = 'caller-authored-account') => machine.createFileDownloadPublisher(homeId, {
      serverId: homeId, runtimeAccountId, externalActionTarget: { kind: 'machine', machineId: 'machine' },
    })({ name: 'asset.bin', bytes: new Uint8Array([0, 255]), destination: { destinationId: 'caller-authored-destination' } }, {
      retirementSignal: new AbortController().signal, isOccurrenceCurrent: () => true,
    }),
    approve: async (actorAccountId = 'bob') => invoke('approval.request.decide', { artifactId: artifact?.id, decision: 'approve' }, 'approve-download', actorAccountId),
    read: async (operationId: string, waitForTerminal = true) => ActionOperationGetV1ResponseSchema.parse(await machine.invokeLocalMachineAction(
      ACTION_OPERATION_RPC_METHODS_V2.get, { operationId, ...(waitForTerminal ? { waitForTerminal: true } : {}) }, { rpcContext: context })),
    cancel: (operationId: string) => machine.invokeLocalMachineAction(
      ACTION_OPERATION_RPC_METHODS_V1.cancel, { operationId }, { rpcContext: context }),
    close: async () => { cancellation.abort(); try { await lifecycle.stop(); await installed.dispose(); await machine.shutdown(); await currentness.close(); await provider?.dispose(); }
      finally { env.restore(); await rm(directory, { recursive: true, force: true }); } },
  };
}
