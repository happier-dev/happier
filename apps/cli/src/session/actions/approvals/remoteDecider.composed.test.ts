import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { AccountSettingsSchema, ApprovalRequestV2Schema, FeaturesResponseSchema,
  buildApprovalRequestArtifactHeaderV1, createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent,
  encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactCreateInputV1Schema, ArtifactUpdateInputV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { createTargetActionCurrentIntentAdapter } from './targetActionCurrentIntent';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ACTION_API_SERVER_ORIGIN, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema, parseExternalActionDaemonDispatchResult,
  projectExternalActionApprovalDecisionAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, verifyExternalActionMachineRequestV1, signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonApprovalExecutionOriginCurrentnessFromCredentials, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import type { VerifyExternalActionExecutionAuthorization } from '@/daemon/externalActions/executeExternalAction';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createClientActionReverseDispatcher } from '../clientActionReverseDispatch';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import { UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createCliActionExecutorFromCredentials } from '../createCliActionExecutorFromCredentials';
import { createCliActionExecutor } from '../createCliActionExecutor';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliArtifactActions } from '../artifactActions';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Replace network transport only. The credentialed deciding factory, Artifact
// codecs/CAS, registered daemon replay and Session Action executor stay real.
const transport = vi.hoisted(() => vi.fn());
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(), callExactMachineRpc: transport,
  callMachineRpc: transport,
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); transport.mockReset(); resetActiveAccountSettingsSnapshotForTests(); });

const managerSessionId = 'c123456789012345678901234';

describe('signed SDK Design upload approval', () => {
  it.each(['approve', 'approve PAT', 'approve create', 'approve unsigned', 'save unsigned without a daemon', 'approve in the originating App', 'approve without waiter or forwarding port', 'reject', 'reject unsigned', 'invocation expiry', 'different Account', 'changed caller digest'] as const)(
    'keeps one reviewed upload with its requesting Account through %s', async decision => {
      await withConfiguredDaemonTestHome({ prefix: 'happier-design-upload-review-' }, async () => {
        const signal = new AbortController();
        const coordinator = createBlockingApprovalCoordinator();
        onTestFinished(() => { signal.abort(); coordinator.dispose(); });
        const installation = await readOrCreateInstallationIdentity();
        const privateKey = decodeBase64(installation.privateKey, 'base64url');
        const requester = 'requester';
        // An Agent Session's save reaches the Artifact through an unsigned parent; the installed Account is the requester.
        const unsigned = decision.endsWith('unsigned') || decision === 'save unsigned without a daemon';
        // Only the daemon can receive an Approve for an Agent's save; a Session in its own process has no route for it.
        const daemonHolds = decision !== 'save unsigned without a daemon';
        const processRole = configuration as { isDaemonProcess: boolean };
        const previousRole = processRole.isDaemonProcess;
        processRole.isDaemonProcess = daemonHolds;
        onTestFinished(() => { processRole.isDaemonProcess = previousRole; });
        const custodian = decision === 'approve PAT' ? requester : 'machine-owner';
        const patIds = { principalId: 'design-principal', credentialId: '11111111-1111-4111-8111-111111111111' } as const;
        const home = 'srv_design';
        const machineId = 'origin-machine';
        const target = { kind: 'machine', machineId } as const;
        const action = { pluginId: 'acme.design', localId: 'cutout' };
        const qualifiedId = formatQualifiedPluginActionId(action);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-action', binding: {
          serverIdentityId: home, accountId: requester, custodianAccountId: custodian,
          installationId: installation.installationId, machineId, target, requestId: 'design-cutout',
          actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: qualifiedId, requestEnvelopeDigest: 'A'.repeat(43),
          accountEncryptionMode: 'plain',
          ...(decision === 'approve PAT' ? { ...patIds, grant: API_TOKEN_FULL_GRANT_V1 }
            : { authentication: { kind: 'account', tokenEpoch: 1 } }),
        } });
        const artifactId = '74ee3473-bb57-4662-973a-6c47b70e50a1';
        const approvalId = '3de8dd38-2f4d-40bc-84d5-a5c28df07055';
        // A mounted image's new Work is the same signed upload, written as a create.
        const creates = decision === 'approve create';
        const effectActionId = creates ? ARTIFACT_CREATE_ACTION_ID_V1 : ARTIFACT_UPDATE_ACTION_ID_V1;
        const work = creates ? ArtifactCreateInputV1Schema.parse({ artifactId, uploadHandle: '33decf63-90be-458c-95e3-e4eef125b4d9',
          header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Reviewed cutout' } }) : ArtifactUpdateInputV1Schema.parse({
          artifactId, uploadHandle: '33decf63-90be-458c-95e3-e4eef125b4d9',
          expectedRevision: { headerVersion: 1, bodyVersion: 1 },
          header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Reviewed cutout' },
        });
        const binary = { mime: 'application/octet-stream', bytes: Uint8Array.of(10, 20, 30) };
        let reader: typeof binary | undefined = binary;
        const releaseReader = () => { reader = undefined; };
        let stored: ApprovalRequest | null = null;
        const waiting = Promise.withResolvers<void>();
        // Only the Home's Artifact HTTP is replaced. The Work's stored revision, its
        // CAS and the Artifact Action host that reads it before the write stay real.
        const boundary = createPlainAccountArtifactHttpBoundary(requester);
        const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
        if (!creates) await store.create({ artifactId, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Saved cutout' }, body: 'work' });
        const updateAuthorizations: unknown[] = [];
        const artifactAction = createCliArtifactActions({ store, signedPluginArtifact: decision === 'approve PAT',
          beforeDelete: async () => {}, resolvePublishCaller: async () => null,
          authorizationHeaders: (context, effectActionId) => {
            if (effectActionId === ARTIFACT_UPDATE_ACTION_ID_V1 || effectActionId === ARTIFACT_CREATE_ACTION_ID_V1) {
              updateAuthorizations.push({ authorization: context.externalActionExecutionAuthorization,
                caller: context.actionCaller, requester: context.runtimeAccountId });
            }
            // The requester projection admits the signed binding's Account mode beside its headers.
            return async () => ({ 'x-fixture-effect-action': effectActionId,
              [requesterAccountEncryptionMode]: context.externalActionExecutionAuthorization?.binding.accountEncryptionMode });
          } });
        const deps = {
          actionAutomations: createEmptyActionAutomationPort(requester),
          readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
            actions: { [effectActionId]: { approvalRequiredSurfaces: ['plugin'] } } }),
          approvalsCreate: async ({ request }: { request: ApprovalRequest }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { artifactId: approvalId };
          },
          approvalsGet: async () => stored,
          approvalsUpdate: async ({ request }: { request: ApprovalRequest }) => {
            if (!stored) throw new Error('Review was never saved');
            const result = decideApprovalRequestTransition(stored, request);
            if (result.ok) stored = ApprovalRequestV2Schema.parse(request);
            return result;
          },
          artifactAction,
          approvalsWaitForDecision: async (args: Parameters<typeof coordinator.waitForDecision>[0]) => {
            const result = coordinator.waitForDecision(args);
            waiting.resolve();
            const settled = await result;
            return { ...settled, request: ApprovalRequestV2Schema.parse(settled.request) };
          },
          approvalsResolveBlockingDecision: coordinator.resolveBlockingDecision,
          prepareApprovalExecutionAuthorization: async () => { throw new Error('Already admitted'); },
        } satisfies import('@happier-dev/protocol/actions').ActionExecutorDeps;
        const service = createPluginInvocationActionsService({
          seed: {
            plugin: { id: action.pluginId, version: '1.0.0' },
            contribution: { id: action.localId, qualifiedId }, occurrenceId: 'active-design',
            sourceCustody: { kind: 'account_release', pluginId: action.pluginId, version: '1.0.0',
              archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            surface: 'cli', signal: signal.signal, isOccurrenceCurrent: () => !signal.signal.aborted,
            // An Agent turn identifies its request by its turn correlation; only a signed parent carries its own.
            ...(unsigned ? { correlationId: 'design-agent-turn' } : {}),
            approvalContext: { serverId: home, serverIdentityId: home, runtimeAccountId: requester,
              actionRequestId: authorization.binding.requestId, externalActionTarget: target,
              ...(unsigned ? {} : { externalActionExecutionAuthorization: authorization }),
              // Real ingress carries the admitted token credential beside its signed authorization.
              ...(decision === 'approve PAT' ? { externalActionCredential: { accountId: requester, ...patIds,
                grant: API_TOKEN_FULL_GRANT_V1 } } : {}),
              ...(unsigned ? {} : { signExternalActionApprovalInput: ({ actionId, input, target }: Parameters<NonNullable<import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutorContext['signExternalActionApprovalInput']>>[0]) =>
                signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId, input, target, privateKey }) }),
            },
          },
          actionExecutor: { ...createActionExecutor(deps),
            bindInvocation: (_signal, hostActionApprovalLifetime) => createActionExecutor({ ...deps, hostActionApprovalLifetime }) },
          invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        });
        const invocation = service.execute(effectActionId, work, {
          artifactBinaryTransfer: { expectedHomeServerId: home, consume: input => {
            if (!('uploadHandle' in work) || input.artifactId !== work.artifactId || input.uploadHandle !== work.uploadHandle
              || input.expectedRevision?.bodyVersion !== ('expectedRevision' in work ? work.expectedRevision.bodyVersion : undefined)) return undefined;
            const value = reader;
            releaseReader();
            return value;
          } },
        }).finally(releaseReader);
        const outcome = invocation.then(result => ({ result }), failure => ({ failure }));
        const first = await Promise.race([waiting.promise.then(() => 'waiting' as const), outcome]);
        if (decision === 'save unsigned without a daemon') {
          // No process here can receive the Approve, so the call ends at once with a deferred Ask and writes nothing.
          expect(first).not.toBe('waiting');
          // Design's own wrapper turns this created-approval result into design_artifact_approval_required.
          expect(await outcome).toMatchObject({ result: { kind: 'approval_request_created', actionId: effectActionId } });
          expect(stored).toMatchObject({ status: 'open', approval: { flow: 'deferred' } });
          expect((await store.read(artifactId))?.revision).toEqual({ headerVersion: 1, bodyVersion: 1 });
          return;
        }
        expect(first).toBe('waiting');
        expect(stored).toMatchObject({ status: 'open', executionOriginV1: {
          accountId: requester, ...(unsigned ? {} : { target }), caller: { kind: 'plugin', pluginId: action.pluginId, contributionLocalId: action.localId },
        } });
        if (!unsigned) expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(stored))).toEqual({ kind: 'live_invocation', daemonMachineId: machineId });
        expect(updateAuthorizations).toEqual([]);
        // A person decides from an Inbox tab that has no access to the daemon's waiter: the
        // Inbox forwards an Approve to the daemon holding the live upload, never writing it itself.
        const decide = (accountId: string, choice: 'approve' | 'reject', read = deps.approvalsGet) => {
          const visible = accountId === requester ? read : async () => null;
          if (decision === 'approve without waiter or forwarding port') {
            // A process with neither the waiter nor a port to reach another daemon cannot resume the save.
            return createActionExecutor({ ...deps, approvalsGet: visible, approvalsResolveBlockingDecision: createBlockingApprovalCoordinator().resolveBlockingDecision,
            }).execute('approval.request.decide', { artifactId: approvalId, decision: choice }, {
              surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
              serverId: home, serverIdentityId: home, runtimeAccountId: accountId,
            });
          }
          if (decision === 'approve in the originating App') {
            // The App that holds the original waiter decides in place, though the Ask names the daemon's Machine.
            return createActionExecutor({ ...deps, approvalsGet: visible,
              admitOpenApprovalDecision: ({ artifactId }) => coordinator.getLiveWaiterCount(artifactId) > 0 ? { kind: 'local' } : null,
              // The App's real adapter answers null while it holds the waiter, and refuses to forward otherwise.
              approvalRequestApprovedReplay: async ({ artifactId }) => {
                if (coordinator.getLiveWaiterCount(artifactId) > 0) return null;
                throw new Error('Only the App holding the waiter may decide here');
              },
            }).execute('approval.request.decide', { artifactId: approvalId, decision: choice }, {
              surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
              serverId: home, serverIdentityId: home, runtimeAccountId: accountId,
            });
          }
          const daemon = createActionExecutor({ ...deps, approvalsGet: visible });
          return createActionExecutor({
            actionAutomations: deps.actionAutomations, readActionsSettings: deps.readActionsSettings,
            approvalsGet: visible,
            approvalsUpdate: async args => {
              if (args.request.status !== 'rejected') throw new Error('Inbox must forward an Approve to the live daemon');
              return await deps.approvalsUpdate(args);
            },
            // The deciding Inbox has no waiter of its own; only the daemon's coordinator can resume the save.
            approvalsResolveBlockingDecision: choice === 'approve' ? createBlockingApprovalCoordinator().resolveBlockingDecision
              : deps.approvalsResolveBlockingDecision,
            approvalRequestApprovedReplay: async ({ artifactId, decision: replayed }) =>
              daemon.execute('approval.request.decide', { artifactId, decision: replayed }, {
                surface: 'rpc', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: home, serverIdentityId: home, runtimeAccountId: accountId,
              }),
          }).execute('approval.request.decide', { artifactId: approvalId, decision: choice }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: home, serverIdentityId: home, runtimeAccountId: accountId,
          });
        };
        if (decision === 'approve without waiter or forwarding port') {
          // Nothing here can resume the save: it refuses before it records consent, so the Ask stays open for the holder.
          const refused = await decide(requester, 'approve');
          expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
          expect(stored).toMatchObject({ status: 'open' });
          expect(updateAuthorizations).toEqual([]);
          signal.abort('original invocation ended');
          await outcome;
          expect((await store.read(artifactId))?.revision).toEqual({ headerVersion: 1, bodyVersion: 1 });
        } else if (decision === 'approve' || decision === 'approve PAT' || decision === 'approve unsigned' || decision === 'approve in the originating App' || creates) {
          const decided = await decide(requester, 'approve');
          expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
          const written = creates ? 1 : 2;
          expect(await outcome).toEqual({ result: { artifactId, revision: { headerVersion: written, bodyVersion: written } } });
          expect(await decide(requester, 'approve')).toMatchObject({ ok: true });
          // The signed original invocation, not the deciding person, wrote the reviewed upload.
          // An unsigned Agent parent writes with the installed Account; only a signed one records its requester headers.
          if (!unsigned) {
            expect(updateAuthorizations).toEqual([{ authorization, requester,
              caller: expect.objectContaining({ kind: 'plugin', pluginId: action.pluginId, occurrenceId: 'active-design' }) }]);
            expect((updateAuthorizations[0] as { authorization: unknown }).authorization).toBe(authorization);
          }
          const saved = await store.readRevisionContent(artifactId, {});
          expect(saved?.artifact.revision).toEqual({ headerVersion: written, bodyVersion: written });
          expect([...saved?.bytes ?? []]).toEqual([...binary.bytes]);
        } else {
          if (decision === 'different Account') {
            expect(await decide(custodian, 'approve')).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
          }
          if (decision === 'changed caller digest') {
            const opened = ApprovalRequestV2Schema.parse(stored);
            const signed = opened.executionOriginV1.externalActionExecutionAuthorization!;
            const mismatched = ApprovalRequestV2Schema.parse({ ...opened, executionOriginV1: { ...opened.executionOriginV1,
              externalActionExecutionAuthorization: { ...signed, binding: { ...signed.binding, requestEnvelopeDigest: 'B'.repeat(43) } },
            } });
            expect(await decide(requester, 'approve', async () => mismatched)).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
          }
          if (decision === 'invocation expiry') signal.abort('original signed invocation ended');
          else expect(await decide(requester, 'reject')).toMatchObject({ ok: true });
          expect(await outcome).toMatchObject({ failure: { code: decision === 'invocation expiry'
            ? expect.stringMatching(/^(approval_canceled|plugin_action_generation_retired)$/) : 'approval_rejected' } });
          expect(stored).toMatchObject({ status: decision === 'invocation expiry' ? 'canceled' : 'rejected' });
          expect(updateAuthorizations).toEqual([]);
          expect((await store.read(artifactId))?.revision).toEqual(creates ? undefined : { headerVersion: 1, bodyVersion: 1 });
        }
        expect(reader).toBeUndefined();
        expect(coordinator.getLiveWaiterCount(approvalId)).toBe(0);
      });
    });
});

describe('remote person approval through credentialed CLI and registered daemon replay', () => {
  async function approveGoal(externalActionClient: boolean, scenario: 'goal' | 'missing_client' | 'missing_app_live' | 'missing_app_plugin_live' | 'sdk_deferred_post' | 'sdk_origin_revoked' | 'background_plugin_post' | 'background_plugin_refusal' | 'target_live' | 'mcp_client' | 'failed_before_override' | 'terminal_failed_before_override' | 'terminal_host_failed_before_override' = 'goal', decision: 'approve' | 'reject' = 'approve') {
    const hostOverride = scenario === 'terminal_host_failed_before_override';
    const terminalOwnOverride = scenario === 'terminal_failed_before_override' || hostOverride;
    const failedBeforeOverride = scenario === 'failed_before_override' || terminalOwnOverride;
    const missingClientPort = scenario === 'missing_client';
    const mcpClient = scenario === 'mcp_client';
    const missingAppWaiter = scenario === 'missing_app_live' || scenario === 'missing_app_plugin_live';
    const backgroundPluginPost = scenario === 'background_plugin_post' || scenario === 'background_plugin_refusal';
    const sdkOriginRevoked = scenario === 'sdk_origin_revoked';
    const sdkDeferredPost = scenario === 'sdk_deferred_post' || sdkOriginRevoked;
    const refusedOriginDelivery = scenario === 'background_plugin_refusal';
    return await withConfiguredDaemonTestHome({ prefix: 'happier-remote-decider-', env: {
      HAPPIER_SERVER_URL: 'https://approval.test', HAPPIER_WEBAPP_URL: 'https://approval.test',
      HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined,
      HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto', HAPPIER_ACTIONS_SETTINGS_V1: undefined,
    } }, async () => {
      const serverId = configuration.activeServerId;
      const requesterAccountId = scenario === 'target_live' && !externalActionClient ? 'guest' : 'owner';
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: requesterAccountId, tokenEpoch: 1, provenance: {
        v: 1, kind: terminalOwnOverride ? 'terminal' : 'account', authority: terminalOwnOverride ? 'account_automation' : 'present_user',
      } })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
      const installation = await readOrCreateInstallationIdentity();
      const privateKey = decodeBase64(installation.privateKey, 'base64url');
      const publicKey = decodeBase64(installation.publicKey, 'base64url');
      const currentnessChannel = await createRequesterCurrentnessSocketHarness();
      onTestFinished(() => currentnessChannel.close());
      const settings = AccountSettingsSchema.parse({});
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKeyForToken(token)!,
        loadedAtMs: 1, settingsVersion: 1, settingsSecretsReadKeys: [], settings });
      const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } });
      const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
      let stored: ApprovalRequest | null = null;
      let approvalCreates = 0;
      let waiterAdmissions = 0;
      let signedAdmissions = 0;
      let signedDeliveries = 0;
      const dispatchCount = () => transport.mock.calls.filter(([request]) => request.method !== RPC_METHODS.BASH).length + signedDeliveries;
      const executionCounts = () => ({ rpc: transport.mock.calls.length, admissions: signedAdmissions,
        deliveries: signedDeliveries, effects: effects.length });
      const issuedAuthorizations = new Map<string, ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>>();
      const targetLifetime = new AbortController();
      onTestFinished(() => targetLifetime.abort());
      let target: ReturnType<typeof TargetActionApprovalRequestV1Schema.parse> | null = null;
      const updateTarget = async ({ request }: { request: NonNullable<typeof target> }) => {
        if (!target) throw new Error('Missing target approval');
        const transition = admitTargetActionApprovalTransition(target, request);
        if (transition.ok) target = request;
        return transition;
      };
      let targetReady!: () => void;
      const targetWaiting = new Promise<void>(resolve => { targetReady = resolve; });
      const targetAdapter = createTargetActionCurrentIntentAdapter({
        read: async () => target,
        update: updateTarget,
        create: async request => { target = request; return { artifactId: 'approval', request }; },
        subscribeChanges: () => { targetReady(); return { dispose() {} }; },
      });
      const targetInvocation = scenario === 'target_live' ? targetAdapter({
        action: { qualifiedId: 'acme.alpha/actions/run', pluginId: 'acme.alpha', localId: 'run', occurrenceId: 'alpha',
          sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' }, dangerLevel: 'writesRemote',
          scopes: ['global'], surfaces: ['cli'], hostAccess: [], input: {},
          policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Review private operation' } },
        fingerprint: 'b'.repeat(64), surface: 'cli', approvalInputCustody: 'live_only', signal: targetLifetime.signal,
        replayPlacement: { serverId, machineId: 'origin-machine' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
          caller: { kind: 'session', sessionId: managerSessionId, starterDepth: 0, turnDepth: 0 },
          serverId, serverIdentityId: 'srv_home', accountId: requesterAccountId, machineId: 'origin-machine',
          actionId: 'action.invoke', requestId: 'target-live' },
      }) : null;
      if (targetInvocation) await targetWaiting;
      const effects: unknown[] = [];
      const publications = new Map<string, string>();
      const publicationRequests: string[] = [];
      const managerSession = createSessionRecordFixture({ id: managerSessionId, active: true,
        encryptionMode: 'plain', share: null, metadata: JSON.stringify({ machineId: 'origin-machine' }) });
      const http: string[] = [];
      const coordinator = createBlockingApprovalCoordinator();
      onTestFinished(() => coordinator.dispose());
      const lifetime = new AbortController();
      onTestFinished(() => lifetime.abort());
      let waiterReady!: () => void;
      const waiting = new Promise<void>(resolve => { waiterReady = resolve; });
      const daemon = createActionExecutor({
        ...(sdkDeferredPost ? {
          readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
            actions: { 'discussion.post': { approvalRequiredSurfaces: ['plugin'] } } }),
          actionAutomations: {
            select: async () => ({ status: 'ready' as const, subjects: [], before: [], after: [] }),
            settle: async () => {},
          },
        } : {}),
        ...(scenario === 'target_live' ? { targetActionApprovalReplay: createTargetActionApprovalDecision({
          read: async () => target, update: updateTarget,
        }) } : {}),
        ...(backgroundPluginPost ? { hostActionApprovalLifetime: { actionId: 'discussion.post' as const,
          signal: lifetime.signal, surface: 'plugin' as const, isCurrent: () => !lifetime.signal.aborted } } : {}),
        resolveSessionReference: async ({ sessionId, context }) => ({ kind: 'unique', address: { serverId: context.serverId!, sessionId: sessionId! } }),
        approvalsCreate: async ({ request }) => { approvalCreates++; stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'approval' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => {
          if (!stored) throw new Error('missing approval');
          const transition = decideApprovalRequestTransition(stored, request);
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request); return { ok: true };
        },
        isApprovalExecutionOriginCurrent: sdkDeferredPost ? createDaemonApprovalExecutionOriginCurrentness({
          accountId: 'owner', machineId: 'origin-machine', serverId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'origin-machine' }),
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
          isAccountCurrent: async () => true,
          listAccountApiTokens: async () => { throw new Error('Unexpected API token read'); },
          externalActionMachinePublicKey: publicKey,
          verifyExternalExecutionAuthorization: async ({ authorization, effectActionId }) =>
            authorization.token === 'sdk-root' && effectActionId === 'action.invoke',
          isPluginInstalled: async pluginId => !sdkOriginRevoked && pluginId === 'acme.channels',
        }) : async ({ origin }) => origin.machineId === 'origin-machine',
        ...(mcpClient ? { clientActionExecute: createClientActionReverseDispatcher(() => ({
          hasConnectedClientRpcHandler: () => true,
          callConnectedClientRpc: async (method, raw, options) => {
            // The person approves elsewhere, without viewing the Agent's Session.
            // The App advertises its Account handler, not that Session's room.
            if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
            effects.push(UiActionDispatchRequestV1Schema.parse(raw));
            options.onIssued();
            return { ok: true, result: { v: 1, execution: { ok: true, result: { ok: true } } } };
          },
        })) } : {}),
        sessionGoalSet: async input => { effects.push(input); return { updated: true }; },
        machineCommandRun: async input => { effects.push(input); return { exitCode: 0, stdout: 'effect', stderr: '' }; },
        discussionAction: async ({ actionId, input, context }) => {
          if (actionId !== 'discussion.post') throw new Error(`Unexpected Discussion operation: ${actionId}`);
          effects.push({ input, context });
          return { v: 1, serverId, messageSeq: 1, message: {
            id: 'published', discussionId: 'discussion', localId: 'plugin-post', seq: 1,
            authorAccountId: 'owner', accountActor: null, producerV1: null,
            content: { v: 1, parts: [{ t: 'text', text: 'Background publication' }] },
            mentionedAccountIds: [], createdAt: 1,
            messageRef: { kind: 'discussion', discussion: { serverId, discussionId: 'discussion' }, messageId: 'published' },
          } };
        },
        approvalsWaitForDecision: async args => {
          waiterAdmissions++;
          const pending = coordinator.waitForDecision(args); waiterReady();
          const result = await pending;
          return { ...result, request: ApprovalRequestV2Schema.parse(result.request) };
        },
        approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      });
      const originContext = { surface: hostOverride ? 'cli' as const : 'agent' as const, authority: 'account_automation' as const, serverId, serverIdentityId: 'srv_home', runtimeAccountId: 'owner',
        ...(!hostOverride ? { defaultSessionId: managerSessionId } : {}), defaultSessionMachineId: 'origin-machine', actionRequestId: 'goal-request',
        ...(failedBeforeOverride ? { externalActionTarget: { kind: 'machine' as const, machineId: 'origin-machine',
          project: { machineId: 'origin-machine', directory: '/workspace' } } } : {}),
        actionCaller: hostOverride ? { kind: 'host' as const }
          : { kind: 'session' as const, sessionId: managerSessionId, starterDepth: 0, turnDepth: 0 } };
      const pluginCaller = { kind: 'plugin' as const, pluginId: 'acme.channels', contributionLocalId: 'ingress',
        occurrenceId: 'channels-occurrence', originSurface: 'background' as const,
        sourceCustody: { kind: 'development' as const, registeredRootId: 'channels-root' },
        materialization: { machineId: 'origin-machine', materializationId: 'channels-materialization', pluginId: 'acme.channels' } };
      const originalInvocation = backgroundPluginPost ? daemon.execute('discussion.post', {
        discussionId: 'discussion', localId: 'plugin-post',
        content: { v: 1, parts: [{ t: 'text', text: 'Background publication' }] },
      }, { surface: 'plugin', authority: 'account_automation', serverId, serverIdentityId: 'srv_home',
        runtimeAccountId: 'owner', actionRequestId: 'background-post', signal: lifetime.signal, actionCaller: pluginCaller })
        : null;
      if (originalInvocation) onTestFinished(async () => { lifetime.abort(); coordinator.dispose(); await originalInvocation; });
      if (backgroundPluginPost) await waiting;
      else if (sdkDeferredPost) {
        const target = { kind: 'machine' as const, machineId: 'origin-machine' };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'sdk-root', binding: {
          serverIdentityId: 'srv_home', accountId: 'owner', custodianAccountId: 'owner',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
          machineId: target.machineId, installationId: installation.installationId,
          actionId: 'action.invoke', requestId: 'sdk-root', requestEnvelopeDigest: 'a'.repeat(43), target,
        } });
        const service = createPluginInvocationActionsService({
          seed: {
            plugin: { id: pluginCaller.pluginId, version: '1.0.0' },
            contribution: { id: 'ingress', qualifiedId: 'acme.channels/actions/ingress' },
            occurrenceId: pluginCaller.occurrenceId, sourceCustody: pluginCaller.sourceCustody,
            surface: 'cli', signal: lifetime.signal, isOccurrenceCurrent: () => true,
            approvalContext: { serverId, serverIdentityId: 'srv_home', runtimeAccountId: 'owner',
              actionRequestId: 'sdk-root', externalActionTarget: target, externalActionExecutionAuthorization: authorization,
              signExternalActionApprovalInput: ({ actionId, input, target }) => signExternalActionApprovalInputV1({
                authorizationToken: authorization.token, actionId, input, target, privateKey,
              }),
            },
          },
          actionExecutor: daemon,
          invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        });
        expect(await service.execute('discussion.post', {
          discussionId: 'discussion', localId: 'plugin-post',
          content: { v: 1, parts: [{ t: 'text', text: 'Deferred publication' }] },
        })).toMatchObject({ kind: 'approval_request_created', artifactId: 'approval' });
        expect(stored).toMatchObject({ status: 'open', approval: { flow: 'deferred' },
          executionOriginV1: { surface: 'plugin', machineId: 'origin-machine', caller: { kind: 'plugin' } } });
        lifetime.abort();
      }
      // A prior app process is gone. Supply its schema-valid stored record at
      // the HTTP boundary; a contextual Machine never owned its private result.
      else if (missingAppWaiter) stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        actionId: 'account.apiTokens.create', actionArgs: { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', label: 'Fixture' },
        summary: 'Create API token', createdBy: { surface: 'system' }, approval: { flow: 'blocking', result: 'required' },
        executionOriginV1: { v: 1, authority: 'account_automation',
          surface: scenario === 'missing_app_plugin_live' ? 'plugin' : 'ui',
          caller: scenario === 'missing_app_plugin_live' ? { kind: 'plugin', pluginId: pluginCaller.pluginId,
            contributionLocalId: pluginCaller.contributionLocalId, sourceCustody: pluginCaller.sourceCustody } : { kind: 'host' },
          serverId, serverIdentityId: 'srv_home', accountId: 'owner', machineId: 'origin-machine',
          actionId: 'account.apiTokens.create', requestId: 'app-token' } });
      else if (mcpClient) expect(await daemon.execute(SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1, {
        serverId, sessionId: managerSessionId,
      }, { ...originContext, surface: 'mcp', actionCaller: { kind: 'host' },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
          [SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1]: { approvalRequiredSurfaces: ['mcp'] },
        } }),
        externalActionTarget: { kind: 'session', sessionId: managerSessionId } }))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      else if (!target) expect(await daemon.execute('approval.request.create', {
        ...(failedBeforeOverride ? { actionId: 'machines.command.run', actionArgs: { command: 'printf effect' } }
          : missingClientPort ? { actionId: 'file.editor.save', actionArgs: {} }
          : { actionId: 'session.goal.set', actionArgs: { sessionId: managerSessionId, objective: 'Ship goal controls', resumeInactiveWithInitialGoal: false } }),
        summary: failedBeforeOverride ? 'Run command after check' : 'Set manager goal',
        createdBy: { surface: hostOverride ? 'cli' : 'agent' },
      }, originContext)).toMatchObject({ ok: true, result: { artifactId: 'approval' } });
      if (failedBeforeOverride) {
        // Persisted Artifact boundary: the original human approval already ran
        // its selected Before check, whose recorded Run failed with Ask policy.
        stored = ApprovalRequestV2Schema.parse({ ...ApprovalRequestV2Schema.parse(stored),
          approval: { flow: 'deferred', result: 'required' }, automaticChecks: {
          phase: 'override', humanApprovalRequired: true,
          humanDecision: { kind: 'approve', authority: 'present_user', decidingAccountId: 'owner', decidedAtMs: 1 },
          selectionStatus: 'ready', subjects: [], consents: [], notices: [],
          selected: [{ automationId: 'automation', triggerId: 'before', triggerRevision: 1,
            workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'owner', actionIds: ['machines.command.run'],
            phase: 'before', mode: 'wait', onFailure: 'ask' }],
          runs: [{ automationId: 'automation', triggerId: 'before', runId: 'failed-run' }],
          results: [{ automationId: 'automation', triggerId: 'before', runId: 'failed-run', outcome: 'failed' }],
        } });
      }
      if (mcpClient) {
        const request = ApprovalRequestV2Schema.parse(stored);
        expect(request.executionOriginV1).toMatchObject({ machineId: 'origin-machine',
          target: { kind: 'session', sessionId: managerSessionId } });
        expect(request.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
      }
      let artifact = { id: 'approval', ownerAccountId: requesterAccountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(target ? buildTargetActionApprovalArtifactHeaderV1(target)
          : buildApprovalRequestArtifactHeaderV1(ApprovalRequestV2Schema.parse(stored))),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(target ?? stored) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      const rpc = new RpcHandlerManager({ scopePrefix: 'origin-machine', encryptionMode: 'plain', logger: () => {} });
      const originPublisher = createCliActionExecutor({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
        serverId, serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://approval.test',
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
          credentials, machineId: 'origin-machine', serverId, serverApiUrl: 'https://approval.test',
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'origin-machine' }),
          isSessionCallerCurrent: async ({ caller }) => managerSession.active && caller.sessionId === managerSession.id,
        }),
        externalActionMachineInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: privateKey });
      registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: sdkDeferredPost ? daemon : {
        ...daemon, replayApprovedApprovalRequest: originPublisher.replayApprovedApprovalRequest,
      } });
      const verifyExecutionAuthorization: VerifyExternalActionExecutionAuthorization = input =>
        verifyExternalActionExecutionAuthorizationCurrent({ ...input, privateKey, installationId: installation.installationId,
          serverHttpBaseUrl: 'https://approval.test' });
      registerExternalActionRpcHandler(rpc, {
        receivingCustody: testAccountActionCustody,
        machineId: 'origin-machine', currentServerId: serverId, currentServerHttpBaseUrl: 'https://approval.test',
        resolveAccountId: async () => 'owner', resolveInstallationId: () => installation.installationId,
        externalActionMachineRequestPrivateKey: privateKey,
        verifyExecutionAuthorization,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: 'https://approval.test' }),
        executor: daemon,
        prepareRequesterAccountContext: input => prepareRequesterAccountActionContext({ ...input,
          purpose: input.purpose ?? { kind: 'external_action' }, machineId: 'origin-machine',
          installationId: installation.installationId, installationPrivateKey: privateKey,
          serverId, serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://approval.test',
          isCurrent: () => verifyExecutionAuthorization({ authorization: input.authorization,
            effectActionId: input.authorization.binding.actionId, target: input.authorization.binding.target,
            ...(input.signal ? { signal: input.signal } : {}) }),
          isCustodyCurrent: async () => !lifetime.signal.aborted,
          // The same daemon executor retains the original waiter and client port.
          createExecutor: () => daemon,
        }),
      });
      let originRefusalPending = refusedOriginDelivery;
      transport.mockImplementation(async (input: { machineId: string; method: string; request: unknown }) => {
        expect(input.machineId).toBe('origin-machine');
        if (input.method === RPC_METHODS.BASH) {
          effects.push(input.request);
          return { success: true, exitCode: 0, stdout: 'effect', stderr: '' };
        }
        expect(input.method).toBe(backgroundPluginPost || target ? RPC_METHODS.APPROVAL_REQUEST_DECIDE : RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED);
        if (originRefusalPending) {
          originRefusalPending = false;
          expect(stored).toMatchObject({ status: 'approved', decision: { kind: 'approve', authority: 'present_user' } });
          return { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable', effectAttempted: false };
        }
        if (target) return { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'custodian_only' };
        const result = await rpc.handleRequest({ method: `origin-machine:${input.method}`, params: input.request,
          callerAuthority: terminalOwnOverride ? 'account_automation' : 'present_user' });
        return result;
      });
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        http.push(`GET ${path}`);
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
        throw new Error(`Unexpected fetch: ${path}`);
      });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        http.push(`GET ${path}`);
        if (path === '/v1/machines/origin-machine') return { status: 200, data: { machine: {
          id: 'origin-machine', kind: 'persistent', active: true, installationId: installation.installationId,
          installationPublicKey: encodeBase64(publicKey, 'base64'),
          revokedAt: null, replacedByMachineId: null, storageMode: 'plain',
          access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage',
            resourceMode: 'plain', accessState: 'ready' },
        } } };
        if (path === `/v2/sessions/${managerSessionId}`) return { status: 200, data: { session: managerSession } };
        if (path.startsWith(`/v2/sessions/${managerSessionId}/messages/by-local-id/`)) {
          throw Object.assign(new axios.AxiosError('Message not found'), { response: { status: 404, data: { error: 'Message not found' } } });
        }
        if (path === '/v1/account/profile') return { status: 200, data: { id: requesterAccountId } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v1/account/settings' || path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: settings } } };
        if (path === '/v1/artifacts/approval') {
          if (target) return { status: 200, data: { ...artifact,
            header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(target)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(target) }) } };
          const request = ApprovalRequestV2Schema.parse(stored);
          return { status: 200, data: { ...artifact, header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }) } };
        }
        throw new Error(`Unexpected HTTP read: ${path}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, input, config) => {
        const path = new URL(String(url)).pathname;
        http.push(`POST ${path}`);
        const otherComputer = answerOtherComputerSignIn(String(url), input, config);
        if (otherComputer) return otherComputer;
        if (path === `/v2/sessions/${managerSessionId}/pending`) {
          // Plain host result publication uses authenticated Account Pending
          // ingress. reply:none observes no socket; the server retains localId.
          expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
          expect(input).toMatchObject({ localId: 'approval-result:approval', messageRole: 'user',
            requestedAction: { v: 1, kind: 'enqueue' } });
          const content = SessionMessageContentSchema.parse(input.content);
          if (content.t !== 'plain') throw new Error('Expected plain result publication');
          const authored = UserMessageSchema.parse(content.v);
          const localId = String(input.localId);
          publicationRequests.push(localId);
          const existing = publications.get(localId);
          if (existing !== undefined) expect(authored.content.text).toBe(existing);
          else publications.set(localId, authored.content.text);
          return { status: 200, data: { didWrite: existing === undefined, terminal: false, message: { localId } } };
        }
        if (path === '/v1/actions/approval.request.decide/execution-authorization') {
          expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
          const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
          expect(request.machineId).toBe('origin-machine');
          if (request.envelope.v !== 1 || !request.envelope.target) throw new Error('Expected plain decision envelope');
          const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
            token: `approval-admission-${++signedAdmissions}`,
            installationRecipient: installationRecipientAnswerFixture({ publicKey, secretKey: privateKey }, installation.installationId), binding: {
              serverIdentityId: 'srv_home', accountId: requesterAccountId, custodianAccountId: 'owner',
              authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
              machineId: 'origin-machine', installationId: installation.installationId,
              actionId: 'approval.request.decide', requestId: request.envelope.requestId,
              target: request.envelope.target,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
              approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(request.envelope.input),
            } });
          issuedAuthorizations.set(authorization.token, authorization);
          return { status: 200, data: JSON.parse(JSON.stringify(authorization)) };
        }
        if (path === '/v1/actions/approval.request.decide/execution-authorization/verify') {
          const authorization = issuedAuthorizations.get(String(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]));
          if (!authorization) throw new Error('Unknown decision admission');
          expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
            effectActionId: authorization.binding.actionId, target: authorization.binding.target,
            installationId: installation.installationId, requestId: authorization.binding.requestId,
            method: 'POST', path, body: input, publicKey,
            signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]),
          })).toBe(true);
          return { status: 200, data: { ok: true } };
        }
        if (path === '/v1/actions/approval.request.decide') {
          const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
          const authorization = request.executionAuthorization;
          if (!authorization) throw new Error('Missing decision admission');
          expect(issuedAuthorizations.get(authorization.token)?.binding).toEqual(authorization.binding);
          signedDeliveries++;
          let execution;
          if (originRefusalPending) {
            originRefusalPending = false;
            expect(stored).toMatchObject({ status: 'open' });
            execution = { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable', effectAttempted: false };
          } else {
            const relayed = parseExternalActionDaemonDispatchResult(await rpc.handleRequest({
              method: `origin-machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
              authorization: ACTION_API_SERVER_ORIGIN,
              params: { actionId: 'approval.request.decide', envelope: request.envelope,
                executionAuthorization: authorization,
                principal: { accountId: requesterAccountId, authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 1 } },
                placement: { machineId: 'origin-machine', target: { kind: 'machine', machineId: 'origin-machine' } } },
            }, undefined, 'authenticated_home_socket'));
            if (!relayed || relayed.kind !== 'response') throw new Error(`Invalid daemon response: ${JSON.stringify(relayed)}`);
            return { status: 200, data: relayed.prepared.response };
          }
          return { status: 200, data: { v: 1, actionId: 'approval.request.decide',
            requestId: request.envelope.requestId, execution } };
        }
        expect(path).toBe('/v1/artifacts/approval');
        expect(input.expectedHeaderVersion).toBe(artifact.headerVersion);
        const body = decodePlainArtifactStoredContent(input.body);
        if (!body || typeof body !== 'object' || !('body' in body) || typeof body.body !== 'string') throw new Error('invalid approval body');
        const next = ApprovalRequestV2Schema.parse(JSON.parse(body.body));
        if (!stored) throw new Error('missing approval');
        expect(decideApprovalRequestTransition(stored, next)).toMatchObject({ ok: true });
        stored = next;
        // The remote Artifact write is pushed back to the original host.
        // Rejection is durable settlement; only approval needs live ingress.
        if (backgroundPluginPost) {
          coordinator.notifyApprovalUpdated({ artifactId: 'approval', request: next });
        }
        artifact = { ...artifact, header: input.header, body: input.body,
          headerVersion: artifact.headerVersion + 1, bodyVersion: artifact.bodyVersion + 1 };
        return { status: 200, data: { success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
      });
      const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId, serverIdentityId: 'srv_home', serverApiUrl: 'https://approval.test',
        machineId: 'controller-machine', ...(externalActionClient ? { externalActionClient: true } : {}),
      });
      const decide = () => executor.execute('approval.request.decide', { artifactId: 'approval', decision }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      });
      const result = await decide();
      if (sdkOriginRevoked) {
        expect(result).toMatchObject({ ok: true, result: { status: 'failed', execution: {
          ok: false, errorCode: 'approval_stale', effectAttempted: false,
          details: { reason: 'plugin_source_changed' },
        } } });
        expect(stored).toMatchObject({ status: 'failed', execution: {
          ok: false, errorCode: 'approval_stale', effectAttempted: false,
        } });
        expect(effects).toEqual([]);
        return { first: { http: {}, ...executionCounts() }, replay: { http: {}, ...executionCounts() } };
      }
      if (sdkDeferredPost) {
        const diagnostic = result.ok ? undefined
          : JSON.stringify({ code: result.errorCode, phase: result.failureCause?.phase,
            nativeReason: result.failureCause?.nativeErrorReason, approvalStatus: stored?.status, effects: effects.length });
        expect(result, diagnostic).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
        expect(effects).toEqual([expect.objectContaining({ input: expect.objectContaining({
          discussionId: 'discussion', localId: 'plugin-post',
        }), context: expect.objectContaining({ actionCaller: expect.objectContaining({ kind: 'plugin' }) }) })]);
        return { first: { http: {}, ...executionCounts() }, replay: { http: {}, ...executionCounts() } };
      }
      if (refusedOriginDelivery) {
        // The origin refused before anything ran: the Ask stays open and its invocation keeps waiting for an answer.
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable', effectAttempted: false });
        expect(stored).toMatchObject({ status: 'open' });
        expect(effects).toEqual([]);
        expect(coordinator.getLiveWaiterCount('approval')).toBe(1);
        expect(await decide()).toMatchObject({ ok: true });
        expect(await originalInvocation).toMatchObject({ ok: true, result: { messageSeq: 1 } });
        expect(effects).toHaveLength(1);
        expect(coordinator.getLiveWaiterCount('approval')).toBe(0);
        expect(approvalCreates).toBe(1);
        expect(waiterAdmissions).toBe(1);
        expect(signedAdmissions).toBe(2);
        expect(signedDeliveries).toBe(2);
        expect(transport).not.toHaveBeenCalled();
        const counts: Record<string, number> = {};
        return { first: { http: counts, ...executionCounts() }, replay: { http: counts, ...executionCounts() } };
      }
      if (backgroundPluginPost) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        if (decision === 'reject') {
          expect(result).toMatchObject({ result: { status: 'rejected' } });
          expect(await originalInvocation).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
          expect(stored).toMatchObject({ status: 'rejected', decision: { kind: 'reject', authority: 'present_user' } });
          expect(await decide()).toMatchObject({ ok: true, result: { status: 'rejected' } });
          expect(transport).not.toHaveBeenCalled();
          expect(signedDeliveries).toBe(0);
          expect(effects).toEqual([]);
          const http: Record<string, number> = {};
          return { first: { http, ...executionCounts() }, replay: { http, ...executionCounts() } };
        }
        expect(await originalInvocation).toMatchObject({ ok: true, result: { messageSeq: 1 } });
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(dispatchCount()).toBe(1);
        expect(approvalCreates).toBe(1);
        expect(waiterAdmissions).toBe(1);
        expect(coordinator.getLiveWaiterCount('approval')).toBe(0);
        expect(effects).toEqual([expect.objectContaining({ context: expect.objectContaining({
          signal: lifetime.signal, actionCaller: pluginCaller, authority: 'account_automation',
          presentUserApproval: expect.objectContaining({ artifactId: 'approval', actionId: 'discussion.post',
            requestId: 'background-post', decidingAccountId: 'owner' }),
        }) })]);
        expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
        const http: Record<string, number> = {};
        return { first: { http, ...executionCounts() }, replay: { http, ...executionCounts() } };
      }
      if (target) {
        expect(dispatchCount(), JSON.stringify(result)).toBe(1);
        expect(result).toMatchObject({ ok: true, result: { status: 'approved' } });
        const admitted = await targetInvocation;
        expect(admitted).toMatchObject({ status: 'approved' });
        if (admitted?.status !== 'approved' || !admitted.settleExecution) throw new Error('Missing target receipt');
        effects.push('nested effect on origin-machine');
        await admitted.settleExecution({ artifactId: 'approval', execution: { ok: true, effectAttempted: true } });
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(effects).toHaveLength(1);
        expect(transport).not.toHaveBeenCalled();
        const http: Record<string, number> = {};
        return { first: { http, ...executionCounts() }, replay: { http, ...executionCounts() } };
      }
      if (mcpClient) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(effects).toHaveLength(1);
        expect(effects[0]).toMatchObject({ input: { sessionId: managerSessionId },
          actionId: SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1 });
        expect(transport).not.toHaveBeenCalled();
        expect(signedAdmissions).toBe(1);
        expect(signedDeliveries).toBe(1);
        expect(approvalCreates).toBe(1);
        const counts: Record<string, number> = {};
        return { first: { http: counts, ...executionCounts() }, replay: { http: counts, ...executionCounts() } };
      }
      if (missingClientPort) {
        expect(result).toMatchObject({ ok: true, result: { status: 'failed', execution: {
          ok: false, errorCode: 'unsupported_action',
        } } });
        expect(stored).toMatchObject({ status: 'failed', execution: {
          ok: false, errorCode: 'unsupported_action',
        } });
        expect(transport.mock.calls.map(([request]) => request.method))
          .toEqual([RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED]);
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'failed', execution: {
          ok: false, errorCode: 'unsupported_action',
        } } });
        expect(transport.mock.calls.map(([request]) => ({ method: request.method, request: request.request })))
          .toEqual([{ method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, request: { artifactId: 'approval' } }]);
        expect(signedAdmissions).toBe(1);
        expect(signedDeliveries).toBe(1);
        expect(effects).toEqual([]);
        expect(publications.size).toBe(1);
        expect(publicationRequests).toEqual(['approval-result:approval']);
        expect(JSON.parse(publications.get('approval-result:approval')!)).toMatchObject({
          artifactId: 'approval', actionId: 'file.editor.save', status: 'failed',
          execution: { ok: false, errorCode: 'unsupported_action' },
        });
        const http: Record<string, number> = {};
        return { first: { http, ...executionCounts() }, replay: { http, ...executionCounts() } };
      }
      if (missingAppWaiter) {
        expect(transport).not.toHaveBeenCalled();
        expect(signedDeliveries).toBe(0);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
        expect(effects).toEqual([]);
        const http: Record<string, number> = {};
        return { first: { http, ...executionCounts() }, replay: { http, ...executionCounts() } };
      }
      if (failedBeforeOverride) {
        expect(result, JSON.stringify({ result, stored, effects, http, dispatch: executionCounts() }))
          .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(stored).toMatchObject({ status: 'executed', automaticChecks: { phase: 'passed',
          results: [{ runId: 'failed-run', outcome: 'failed' }] }, execution: { ok: true } });
        // Terminal replay publishes its Session result in the same origin call;
        // signed requester decisions join that publisher after effect dispatch.
        expect(dispatchCount()).toBe(terminalOwnOverride ? 1 : 2);
        expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(effects).toEqual([terminalOwnOverride
          ? expect.objectContaining({ command: 'printf effect', cwd: '/workspace', cwdMode: 'explicit' })
          : { command: 'printf effect' }]);
        expect(publications.size, JSON.stringify({ result, stored, http })).toBe(hostOverride ? 0 : 1);
        if (!hostOverride) expect(JSON.parse(publications.get('approval-result:approval')!)).toMatchObject({
          artifactId: 'approval', actionId: 'machines.command.run', status: 'executed', execution: { ok: true },
        });
        const counts: Record<string, number> = {};
        return { first: { http: counts, ...executionCounts() }, replay: { http: counts, ...executionCounts() } };
      }
      const first = {
        http: Object.fromEntries([...new Set(http)].map(route => [route, http.filter(value => value === route).length])),
        rpc: transport.mock.calls.length, admissions: signedAdmissions, deliveries: signedDeliveries, effects: effects.length };
      console.info('FLOWBUDGET_APPROVE', JSON.stringify({ externalActionClient, ...first }));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      // Execution admission and result publication use the origin separately.
      expect(first.rpc + first.deliveries).toBe(2);
      http.length = 0;
      expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
      const replay = {
        http: Object.fromEntries([...new Set(http)].map(route => [route, http.filter(value => value === route).length])),
        rpc: transport.mock.calls.length, admissions: signedAdmissions, deliveries: signedDeliveries, effects: effects.length };
      console.info('FLOWBUDGET_APPROVE_REPLAY', JSON.stringify({ externalActionClient, ...replay }));
      expect(effects).toEqual([expect.objectContaining({ sessionId: managerSessionId, objective: 'Ship goal controls' })]);
      // A repeated decision consumes the retained delivery without another
      // publication, execution admission or effect dispatch.
      expect(replay).toMatchObject({ rpc: first.rpc, admissions: first.admissions,
        deliveries: first.deliveries, effects: first.effects });
      expect(publications.size).toBe(1);
      expect(publicationRequests).toEqual(['approval-result:approval']);
      expect(JSON.parse(publications.get('approval-result:approval')!)).toMatchObject({
        artifactId: 'approval', actionId: 'session.goal.set', status: 'executed', execution: { ok: true },
      });
      return { first, replay };
    });
  }

  it.each([true, false])('settles an overridden failed Before check through credentialed replay (externalActionClient=%s)', async externalActionClient => {
    await approveGoal(externalActionClient, 'failed_before_override');
  });

  it('settles an overridden failed Before check through retained own-Account terminal replay', async () => {
    await approveGoal(false, 'terminal_failed_before_override');
  });

  it('settles an overridden failed Before check from a deferred CLI host invocation', async () => {
    await approveGoal(false, 'terminal_host_failed_before_override');
  });

  it.each([true, false])('FLOWBUDGET executes the original Goal once (externalActionClient=%s)', async externalActionClient => {
    await approveGoal(externalActionClient);
  });

  it('replays a deferred MCP primary Session selection once through the original executor', async () => {
    await approveGoal(false, 'mcp_client');
  });

  it('records a failed client effect when the originating daemon lacks a client port', async () => {
    await approveGoal(false, 'missing_client');
  });

  it('refuses human-only token creation before an Agent approval or secret effect', async () => {
    let approvalCreates = 0;
    let tokenCreates = 0;
    const executor = createActionExecutor({
      approvalsCreate: async () => { approvalCreates++; return { artifactId: 'approval' }; },
      accountApiTokensCreateAction: async () => { tokenCreates++; throw new Error('Unexpected token creation'); },
    });
    // The canonical Action excludes Agent/MCP bearer creation. Retained live
    // approvals remain covered by background plugin and target invocations.
    expect(await executor.execute('account.apiTokens.create', {
      tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', label: 'Fixture',
    }, { surface: 'agent', authority: 'account_automation', serverId: 'home',
      serverIdentityId: 'srv_home', runtimeAccountId: 'owner',
      defaultSessionId: managerSessionId, defaultSessionMachineId: 'origin-machine',
      actionCaller: { kind: 'session', sessionId: managerSessionId, starterDepth: 0, turnDepth: 0 },
    })).toMatchObject({ ok: false, errorCode: 'action_disabled', details: { reason: 'unsupported_surface' } });
    expect(approvalCreates).toBe(0);
    expect(tokenCreates).toBe(0);
  });

  it('does not infer a daemon destination from a contextual Machine on a missing app live invocation', async () => {
    await approveGoal(false, 'missing_app_live');
  });

  it('does not infer a daemon destination from a contextual Machine on a missing app plugin invocation', async () => {
    await approveGoal(false, 'missing_app_plugin_live');
  });

  it.each(['approve', 'reject'] as const)('settles a retained background plugin Discussion publication from a real person %s', async decision => {
    await approveGoal(false, 'background_plugin_post', decision);
  });

  it('executes a signed deferred SDK Discussion post after the contributed caller closes', async () => {
    await approveGoal(false, 'sdk_deferred_post');
  });

  it('settles a signed deferred SDK Discussion approval when its admitting plugin was uninstalled', async () => {
    await approveGoal(false, 'sdk_origin_revoked');
  });

  it('keeps a background plugin’s Ask open when its origin refuses before the effect, and runs it once on the next approval', async () => {
    await approveGoal(false, 'background_plugin_refusal');
  });

  it.each([false, true])('forwards a live target approval through signed requester custody (owner=%s)', async owner => {
    await approveGoal(owner, 'target_live');
  });

  // An already-executed decision needs one current resource read in this request;
  // the next request still acquires fresh authority. No cross-request cache.
  it.each([true, false])('FLOWBUDGET reads a settled approval once per repeated decision (externalActionClient=%s)', async externalActionClient => {
    const { replay } = await approveGoal(externalActionClient);
    expect(replay.http['GET /v1/artifacts/approval']).toBe(1);
    expect(replay.http['GET /v1/account/encryption']).toBe(1);
  });
});
