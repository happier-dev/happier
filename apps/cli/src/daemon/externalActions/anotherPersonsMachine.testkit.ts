import { randomBytes } from 'node:crypto';
import fastify, { type FastifyInstance } from 'fastify';
import nacl from 'tweetnacl';
import { vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext, RuntimeActionExecute } from '@happier-dev/protocol';
import type { ProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ActionIdSchema, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema, projectExternalActionContributedActionEnvelopeV1, type ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectCarriedAskV1 } from '@happier-dev/protocol/approvals/carriedAskV1';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1, type RequestedSecretAnswerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { encodeRequesterCredentials, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture, type AdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { OpenWorktreeCheckout } from '@/plugins/runtime/invocation/services/worktreeCheckout';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createSignedFileUploadReceiver } from '@/machines/transfer/receiveAcquiredFileUpload';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from './daemonExternalActionTargetResolver';
import { createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { executeExternalAction } from './executeExternalAction';
import { readOwnInstallationRecipient } from './openInstalledControllerCodec';
import { createDaemonExternalActionExecution, createRequesterAccountOperationContext } from './execution';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const endpoint = 'http://carried-ask.test';
export const homeId = 'srv_carried_ask';
export const machineId = 'custodians-machine';
export const requesterId = 'requester';
export const custodianId = 'custodian';
const artifactId = 'carried-ask-1';
const wrappedKey = 'wrapped-for-requester';
const requestId = 'decide-carried-ask';
const target = { kind: 'machine' as const, machineId };

type PluginFixtures = Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['plugins'];
type SealExtras = Readonly<{ approvedAsk?: NonNullable<ReturnType<typeof projectCarriedAskV1>>['approvedAsk'];
  secretAnswer?: RequestedSecretAnswerV1;
  restrictedTarget?: true;
  withoutRequesterContext?: true;
  confirmed?: true;
  /** The requester's own Projects on this Machine, as their App reads them. */
  projectRows?: ProjectRequestRowsV1;
  settingsWithheld?: true;
  /** The plugin code in their App that asks, instead of the App itself. */
  pluginInvocation?: NonNullable<ExternalActionRequestEnvelope['pluginInvocation']> }>;
type Decision = Readonly<{ openedAskDigest?: string; secretAnswer?: RequestedSecretAnswerV1 }>;

function unmounted<T>(name: string): T {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

type SealedDecision = Readonly<{ actionId: ActionId | QualifiedPluginActionId; role: MachineAccessRoleV1; authorization: ReturnType<typeof sealExternalActionRequesterAccountContextV1>;
  envelope: ExternalActionRequestEnvelope; material: Parameters<typeof openExternalActionResponseV2>[0]['material'] }>;

const tokenFor = (accountId: string, signature: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${signature}`;

/**
 * A requester decides their own Ask on another person's Machine. The Home HTTP and the installation files are the
 * boundaries; the requester's admission, the daemon entry, the Ask store, the decision and the owner that runs the
 * effect are the real ones. The Home serves the stored Ask to every signer, so a refusal is this Machine's own.
 */
export async function onAnotherPersonsMachine<T>(input: Readonly<{
  mode: 'plain' | 'e2ee';
  encryptedCustodian?: true;
  signerId?: string;
  mountInstalledExecutor?: true;
  plugins?: PluginFixtures;
  /** The bundled Plugins this Machine runs, under its owner's sign-in. */
  bundledPlugins?: Readonly<{
    pluginIds: readonly string[]; openWorktreeCheckout?: OpenWorktreeCheckout;
    publishDocumentListener?: import('@/api/api').ApiClient['publishDocumentListener'];
  }>;
  /** What else the Home serves. */
  homeRoutes?(app: FastifyInstance, artifacts: ReturnType<typeof registerAccountArtifactRoutes>): void;
  isInstallationCurrent?: () => boolean;
  /** The Home's answer at the signed execution and requester custody boundaries. */
  isExecutionAuthorizationCurrent?: () => boolean;
  uploadLifecycle?: import('@/machines/transfer/directTransferServerLifecycle').DirectTransferServerLifecycle;
  /** This Machine's own RPC receiver, which a running Action's child steps reach without Home. */
  invokeLocalMachineAction?: import('@/api/apiMachine').ApiMachineClient['invokeLocalMachineAction'];
  /** Other Actions the Home confirms as signed. */
  signedActionIds?: readonly ActionId[];
  /** The Machine's own Browser and desktop owner. */
  runtimeActionExecute?: RuntimeActionExecute;
  ask(serverId: string): Promise<Readonly<{ request: unknown; header: Readonly<Record<string, unknown>> }>>;
}>, run: (machine: Readonly<{
  artifactId: string;
  requests: readonly string[];
  pluginHome?: string;
  runtimeRegistry?: AdmittedPluginRuntimeFixture['registry'];
  prepareGuestSession(sessionId: string): Promise<{
    serverId: string;
    admission: NonNullable<ActionExecutorContext['machineAdmission']>;
    bootstrap: NonNullable<Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>>>['admitted'];
    cleanup(): Promise<void>;
  }>;
  /** The Ask's stored body, as the Home has it and opened. */
  row(): string;
  readStored(): unknown;
  /** What the requester's App sends once. */
  sealDecision(decision?: Decision): Promise<SealedDecision>;
  /** Any other Action the requester's App signs, with the role the Home admitted. */
  sealAction(actionId: ActionId | QualifiedPluginActionId, input: unknown, role: MachineAccessRoleV1, extras?: SealExtras): Promise<SealedDecision>;
  deliver(sealed: SealedDecision, signal?: AbortSignal): Promise<unknown>;
  operations?: ReturnType<typeof createHostActionOperationRuntime>;
}>) => Promise<T>): Promise<T> {
  const { mode } = input;
  const encrypted = mode === 'e2ee';
  const signerId = input.signerId ?? requesterId;
  return await withConfiguredDaemonTestHome({ prefix: 'carried-ask-', env: { HAPPIER_SERVER_URL: endpoint } }, async () => {
    resetServerFeaturesClientForTests();
    const serverId = configuration.activeServerId;
    const requests: string[] = [];
    const app = fastify();
    app.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url.split('?')[0]}`); });
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const requesterRoot = encrypted ? { type: 'legacy' as const, secret: nacl.randomBytes(32) } : null;
    const requester: StoredCredentials = { token: tokenFor(signerId, 'requester-signature'),
      encryption: requesterRoot };
    // The requester's settings are sealed to their own root, which Home stores opaquely.
    app.addHook('preSerialization', async (request, _reply, payload) => {
      if (requesterRoot && request.url === '/v2/account/settings') {
        return { content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: requesterRoot, payload: {}, randomBytes: nacl.randomBytes }) }, version: 1 };
      }
      if (request.url.split('?')[0] === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { ...AccountEncryptionCurrentnessResponseSchema.parse(payload), settingsVersion: 1 };
      }
      return payload;
    });
    const features = registerAccountHomeHttp(app, { accountId: signerId, serverId: homeId, encryptionMode: mode });
    app.get('/v1/features', async () => ({ ...features, capabilities: { ...features.capabilities,
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode } } }));
    app.get('/v1/features/authenticated', async () => features);
    // Home keeps only the requester's encrypted Ask row; this Machine's Account holds no key for it.
    const home = registerAccountArtifactRoutes(app, requesterId, { encryptionMode: mode });
    for (const actionId of ['approval.request.decide', ...input.signedActionIds ?? []] as const) {
      app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async (_, reply) =>
        input.isExecutionAuthorizationCurrent?.() === false
          ? reply.code(403).send({ error: 'forbidden', code: 'not_authenticated' }) : { ok: true });
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    input.homeRoutes?.(app, home);
    const installed: StoredCredentials = { token: tokenFor(custodianId, 'custodian-signature'),
      encryption: input.encryptedCustodian ? { type: 'legacy', secret: nacl.randomBytes(32) } : null };
    if (input.mountInstalledExecutor) await writeStoredCredentialsForServerId(serverId, installed);
    const runtime = input.bundledPlugins ? await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { ...input.bundledPlugins, resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
        scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() } } })
      : input.plugins && await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { resolveCurrentMachineId: () => machineId,
        ...(input.invokeLocalMachineAction ? { machineActionDirectTargetTransport: { machineId, invoke: input.invokeLocalMachineAction } } : {}),
        ...(input.mountInstalledExecutor ? { scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() } } : {}),
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }) },
      plugins: input.plugins });
    try {
      const installation = await readOrCreateInstallationIdentity();

      const prepareGuestSession = async (sessionId: string) => {
        const admission = { actorAccountId: signerId, custodianAccountId: custodianId, machineId,
          installationId: installation.installationId, role: 'use' as const, encryptionMode: mode };
        const prepared = await prepareRequesterSessionBootstrap({
          ownRequestEvidence: { kind: 'admitted' }, credentials: requester, homeServerIdentityId: homeId,
          readInstalledAccountCredentials: async () => installed,
          machineAdmission: admission, attribution: { serverId, accountId: signerId, machineId, installationId: installation.installationId },
          boundary: { serverId, serverHttpBaseUrl: endpoint, happyHomeDir: configuration.happyHomeDir },
          verifyMachineAdmissionCurrent: async () => true, preparedSessionId: sessionId, boundSessionId: sessionId,
        });
        if (!prepared) throw new Error('Expected requester Session custody');
        return { serverId, admission, bootstrap: prepared.admitted, cleanup: prepared.cleanupOnFailure };
      };

      const asked = await input.ask(serverId);
      // Sealed with the Ask's own content key, which only the requester's App holds.
      const dataKey = new Uint8Array(randomBytes(32));
      const seal = (value: unknown) => encrypted ? encodeBase64(encryptWithDataKey(value, dataKey), 'base64') : encodePlainArtifactStoredContent(value);
      home.seed(artifactId, seal(asked.header), seal({ body: JSON.stringify(asked.request) }), encrypted ? wrappedKey : ARTIFACT_PLAIN_DATA_KEY_MARKER);
      Object.assign(home.read(artifactId)!, { kindHint: null });
      const shownBody = String(home.read(artifactId)!.body);
      const row = () => String(home.read(artifactId)!.body);
      const readStored = (): unknown => JSON.parse(((encrypted ? decryptWithDataKey(decodeBase64(row(), 'base64'), dataKey)
        : decodePlainArtifactStoredContent(row())) as { body: string }).body);

      // The requester's own sign-in reaches this Machine sealed to its installation, without their Account root.
      const authentication = { kind: 'account' as const, tokenEpoch: 1 };
      const decisionInput = { artifactId, decision: 'approve' as const, serverIdentityId: homeId, originServerId: serverId };
      const signer = { serverIdentityId: homeId, accountId: signerId, requestId, target, authentication };
      const sealDecision = async (decision: Decision = {}): Promise<SealedDecision> => {
        // The App carries this one Ask's key, at the revision and ciphertext it showed, and what the person's Settings say of its Action.
        const carried = encrypted ? projectCarriedAskV1({ accountId: signerId, artifactId, decision: 'approve', opened: {
          header: asked.header, body: JSON.stringify(asked.request), dataKey, dataEncryptionKey: wrappedKey,
          headerVersion: 1, bodyVersion: 1, storedBody: shownBody } }) : null;
        if (encrypted && signerId === requesterId && !carried) throw new Error('The App carried nothing for its own Ask');
        const actionInput = { ...decisionInput, ...(carried ? { openedAsk: { ...carried.openedAsk,
          ...(decision.openedAskDigest ? { bodySha256: decision.openedAskDigest } : {}) } } : {}) };
        return await sealAction('approval.request.decide', actionInput, 'manage', { approvedAsk: carried?.approvedAsk, secretAnswer: decision.secretAnswer });
      };
      const sealAction = async (actionId: ActionId | QualifiedPluginActionId, actionInput: unknown, role: MachineAccessRoleV1, extras: SealExtras = {}): Promise<SealedDecision> => {
        const binding = { ...signer, actionId };
        const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
        const plugin = extras.pluginInvocation ? { pluginInvocation: extras.pluginInvocation } : {};
        const envelope = encrypted ? sealExternalActionRequestV2({ input: actionInput, writePolicy: 'invocation',
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, material, randomBytes: nacl.randomBytes, binding, ...plugin })
          : ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input: actionInput, ...plugin });
        const pluginBinding = extras.pluginInvocation?.kind === 'mountedPluginSurface' ? extras.pluginInvocation.mountedBinding : extras.pluginInvocation?.clientActionBinding;
        const pluginCaller: ActionExecutorContext['actionCaller'] = pluginBinding && { kind: 'plugin', pluginId: pluginBinding.pluginId,
          contributionLocalId: pluginBinding.contributionLocalId, occurrenceId: pluginBinding.occurrenceId, sourceCustody: pluginBinding.sourceCustody };
        const contributedAction = projectExternalActionContributedActionEnvelopeV1({ actionId, envelope });
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'decide-root', binding: {
          ...binding, custodianAccountId: custodianId, accountEncryptionMode: mode,
          machineId, installationId: installation.installationId,
          ...(extras.restrictedTarget ? { restrictedTarget: true } : {}),
          admittedMachineRole: role, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          ...(contributedAction ? { contributedActionId: formatQualifiedPluginActionId(contributedAction) } : {}),
          ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
          ...(envelope.v === 2 && envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}),
        } });
        // Restricted authorizations cannot carry Account sign-in. Own-Account commands use the installed sign-in, and
        // seal a context only for what the person confirmed.
        if (extras.restrictedTarget || extras.withoutRequesterContext || signerId === custodianId && !extras.confirmed) return { actionId, role, authorization: root, envelope, material };
        const hostContext = { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user',
          runtimeAccountId: signerId, actionRequestId: requestId, serverIdentityId: homeId, externalActionTarget: target } as const;
        const invocation = projectExternalActionRequesterInvocationV1({ actionId,
          account: { accountId: signerId, serverId: homeId }, target,
          context: pluginCaller ? { surface: 'ui', actionCaller: pluginCaller, authority: 'account_automation' }
            : extras.confirmed ? bindPresentUserActionConfirmationV1(ActionIdSchema.parse(actionId), actionInput, hostContext) : hostContext,
          requesterPolicy: { requestId, input: actionInput, settings: { v: 1, actions: {} }, settingsVersion: 1,
            ...(extras.approvedAsk ? { approvedAsk: extras.approvedAsk } : {}),
            ...(extras.settingsWithheld || extras.projectRows ? { settingsWithheld: true } : {}),
            ...(extras.projectRows ? { projectRows: extras.projectRows } : {}) } });
        if (!invocation || 'ok' in invocation) throw new Error('Requester policy was not admitted');
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
          credentials: await encodeRequesterCredentials(requester),
          ...(encrypted ? { accountProofKeys: resolveAccountProofKeys(requester),
            ...(signerId === custodianId ? {} : { transportMaterial: material }) } : {}),
          ...(extras.secretAnswer ? { secretAnswer: extras.secretAnswer } : {}),
          invocation, ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
        return { actionId, role, authorization, envelope, material };
      };

      const resolveCurrentMachineExecutionOriginContext = async () => ({ serverIdentityId: homeId, machineId });
      const isCallerCurrent = async () => true;
      const operations = runtime ? createHostActionOperationRuntime({
        machineId, serverId, resolveAccountId: async () => custodianId,
        custodyBinding: { serverId, installationId: installation.installationId },
      }) : undefined;
      const createExternal = createDaemonExternalActionExecution({
        params: { machineId, serverId, serverBaseUrl: endpoint, credentials: installed,
          ...(input.runtimeActionExecute ? { runtimeActionExecute: input.runtimeActionExecute } : {}),
          getApiMachineForSessions: () => new Proxy({ getMachineEncryptionMode: () => input.encryptedCustodian ? 'e2ee' as const : 'plain' as const,
            ...(operations ? { observeActionExecution: operations.observeExecution, runActionOperation: operations.runActionOperation } : {}),
            createSignedFileUploadReceiver: (_serverId: string, context: ActionExecutorContext) => input.uploadLifecycle
              && createSignedFileUploadReceiver({ lifecycle: input.uploadLifecycle, context, machineId,
                installationId: installation.installationId, isHomeCurrent: async () => input.isInstallationCurrent?.() ?? true }),
          },
            { get: (own, key) => key === 'then' ? undefined : key in own ? Reflect.get(own, key) : vi.fn() }) as never,
          resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: homeId } } }) }),
          resolveCurrentMachineExecutionOriginContext },
        requiresPortableSessionSpawnServerIdentity: () => false,
        requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId, custodianAccountId: custodianId, installationIdentity: installation }),
        acquireDaemonPluginRuntimeRegistryLease: () => acquireAuthoritativePluginRuntimeRegistryLease({
          happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController }),
        shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
        isSessionCallerCurrent: isCallerCurrent,
        externalActionApprovalExecutionOriginCurrentness: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
          credentials: installed, serverId, serverApiUrl: endpoint, machineId, isSessionCallerCurrent: isCallerCurrent }),
        externalActionIngressOwner: undefined,
        externalActionContributedApprovalReplay: null,
        observeContributedPluginExecution: operations?.observePluginExecution ?? unmounted('pluginExecution'),
        relayDiscussionAgentPublication: unmounted('discussion'),
        externalActionInstallationIdentity: installation,
        ownerRemainder: unmounted('processRemainder'),
        isRuntimePublicationQuiescing: () => false,
        pluginRuntimeController: pluginReloadController,
        connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
        requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
        localServicesActionFeatureGate: unmounted('localServicesGate'),
        localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
        localServicesRuntime: unmounted('localServices'),
        externalActionContributedInvoker: operations
          ? createDaemonExternalActionContributedInvoker({ observePluginExecution: operations.observePluginExecution }) : null,
        externalActionContributedDefinitionLister: runtime ? createDaemonExternalActionContributedDefinitionLister() : null,
        externalActionTranscriptFollowLeaseRegistry: null,
      });
      /** The signed request enters where the Home hands it to this daemon. */
      const deliver = async ({ actionId, role, authorization, envelope, material }: SealedDecision, signal?: AbortSignal): Promise<unknown> => {
        const received = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization: authorization, signal,
          principal: { accountId: signerId, authority: 'present_user', authentication },
          currentMachineId: machineId, currentServerId: serverId, currentServerHttpBaseUrl: endpoint, currentAccountId: custodianId,
          ...(runtime ? { machineAdmission: { actorAccountId: signerId, custodianAccountId: custodianId, machineId,
            installationId: installation.installationId, role, encryptionMode: mode },
            resolvePluginExecutionOriginContext: resolveCurrentMachineExecutionOriginContext,
            acquirePluginRuntimeRegistryLease: () => acquireAuthoritativePluginRuntimeRegistryLease({
              happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController }) } : {}),
          isInstallationCurrent: input.isInstallationCurrent,
          currentInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
          verifyExecutionAuthorization: async () => input.isExecutionAuthorizationCurrent?.() ?? true, resolveTarget: async request => request.target ?? null, executor: signerId === custodianId || input.mountInstalledExecutor ? createExternal(installed) : unmounted('installedExecutor'),
          prepareRequesterAccountContext: request => runWithServerHttpBaseUrl(endpoint, () => prepareInstalledRequesterAccountActionContext({
            ...request, purpose: request.purpose ?? { kind: 'external_action' }, isRetainedCustodyCurrent: async () => input.isInstallationCurrent?.() ?? true,
            machineId, serverId, serverHttpBaseUrl: endpoint, ownCredentials: installed,
            resolveAuthenticatedOwnAccountId: async () => custodianId, resolveCurrentMachineExecutionOriginContext,
            createExecutor: admitted => createExternal(admitted.credentials, undefined, undefined, undefined, undefined, undefined, admitted),
          })),
        });
        if (received.kind !== 'response') return { ok: false, errorCode: received.errorCode,
          ...('failureCause' in received ? { failureCause: received.failureCause } : {}) };
        return envelope.v === 2 ? openExternalActionResponseV2({ envelope: received.response, binding: { ...signer, actionId }, material, request: envelope })
          : ExternalActionResponseEnvelopeV1Schema.parse(received.response).execution;
      };
      return await run({ artifactId, requests, pluginHome: runtime?.happyHomeDir, runtimeRegistry: runtime?.registry, prepareGuestSession, row, readStored, sealDecision, sealAction, deliver, operations });
    } finally {
      await runtime?.dispose();
      await channel.close();
      restoreAxios();
      await app.close();
    }
  });
}
