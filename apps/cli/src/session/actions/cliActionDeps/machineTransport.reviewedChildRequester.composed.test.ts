import { rm } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import {
  createActionExecutor,
  invokeHostReviewedChildV1,
  type ActionExecutorContext,
} from '@happier-dev/protocol/actions/actionExecutor';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import {
  readContextRetainedVerifiedExternalActionRequester,
  retainVerifiedExternalActionRequester,
} from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { runWithRealGitScmRuntime } from '../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createCliMachineActionTransport } from './machineTransport';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { createAccountEncryptionCurrentnessRequestFixture, createCurrentSessionProjectionRecordFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { createSessionBoundScmAction } from '@/scm/actions/sessionBoundAction';

const token = `e30.${Buffer.from(
  JSON.stringify({
    sub: 'owner',
    tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' },
  }),
).toString('base64url')}.fixture`;
const sessionId = 'c222222222222222222222222';

const mountedNativeReviewCases = [
  'mounted-capture', 'mounted-status', 'mounted-foreign-requester', 'mounted-can-use-guest',
  'mounted-withdrawn-share', 'mounted-wrong-method',
] as const;
type MountedNativeReviewCase = typeof mountedNativeReviewCases[number];

function isMountedNativeReviewCase(source: string): source is MountedNativeReviewCase {
  return mountedNativeReviewCases.some(value => value === source);
}

async function expectMountedNativeReviewScm(
  source: MountedNativeReviewCase,
  rpc: RpcHandlerManager,
  repository: ReturnType<typeof createLocalScmRepositoryFixture>,
  logger: ReturnType<typeof vi.fn>,
) {
  const { projectExternalActionRequesterHttpAuthorization } = await import('@/api/externalActionExecutionAuthorization');
  const { default: nacl } = await import('tweetnacl');
  const machineId = 'machine';
  const installationId = 'installation';
  const serverIdentityId = 'home';
  const serverHttpBaseUrl = 'https://home.test';
  const canUseGuest = source === 'mounted-can-use-guest' || source === 'mounted-withdrawn-share';
  const accountId = source === 'mounted-foreign-requester' ? 'non-member' : canUseGuest ? 'guest' : 'owner';
  const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`;
  // The hosted UI signs Start on the selected Machine. The daemon keeps the
  // resolved Session when that Review prepares its comparison.
  const target = { kind: 'machine', machineId } as const;
  const sessionTarget = { kind: 'session', sessionId } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'home-admitted-mounted-review',
    binding: { accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId, machineId, installationId,
      ...(source === 'mounted-foreign-requester' ? {} : { admittedMachineRole: 'use' }),
      actionId: 'review.start', requestId: 'mounted-review', requestEnvelopeDigest: 'a'.repeat(43), target },
  });
  let shareCurrent = true;
  const isCurrent = async () => shareCurrent;
  const admitted = await projectRequesterAccountActionAuthorization({
    authorization, serverIdentityId,
    bootstrap: { credentials: { token: requesterToken, encryption: null },
      attribution: { accountId, serverId: serverIdentityId, machineId, installationId }, serverHttpBaseUrl, isCurrent },
  });
  if (!admitted) throw new Error('Mounted Review requester custody was unavailable');
  const privateKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17)).secretKey;
  const projected = await projectExternalActionRequesterHttpAuthorization({
    authorization: admitted, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
    target: sessionTarget, installationId, privateKey, isCurrent, rootAdmitted: true, resolvedTargetAdmitted: true,
  });
  if (!projected) throw new Error('Mounted Review requester HTTP custody was unavailable');

  const context: ActionExecutorContext = {
    surface: 'ui', authority: 'present_user', defaultSessionId: sessionId, defaultSessionMachineId: machineId,
    externalActionTarget: sessionTarget, actionRequestId: 'mounted-review',
    externalActionExecutionAuthorization: retainVerifiedExternalActionRequester({ authorization: projected, isCurrent }),
  };
  const transport = createCliMachineActionTransport({
    credentials: { token, encryption: null }, externalActionMachineInstallationId: installationId,
    externalActionMachineRequestPrivateKey: privateKey,
    machineActionDirectTargetTransport: { machineId, invoke: rpc.invokeLocal.bind(rpc) },
  });
  const status = source === 'mounted-status' || source === 'mounted-wrong-method';
  const method = status ? RPC_METHODS.SCM_STATUS_SNAPSHOT : RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE;
  const request = createTargetedActionRpcRequestV1(status
    ? { cwd: repository.rootPath, detail: 'facts', outcomeVersion: 1, operationStateVersion: 1 }
    : { cwd: repository.rootPath, sessionId, source: { kind: 'workingTree' }, projection: { kind: 'index' } },
  { kind: 'machine', machineId, project: { machineId, directory: repository.rootPath } }, context);
  if (source === 'mounted-withdrawn-share') shareCurrent = false;
  const call = transport.callMachineAction({
    machineId, method, request, context, exactMachine: true,
    effectActionId: source === 'mounted-wrong-method' ? RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE : method,
    authorization: { kind: 'session.write', sessionId },
    ...(accountId === 'owner' ? { scmSessionWorkspace: { sessionId, access: 'owner' } as const }
      : canUseGuest ? { scmSessionWorkspace: { sessionId, access: source === 'mounted-withdrawn-share' ? 'owner' : 'edit' } as const } : {}),
  });
  if (source === 'mounted-wrong-method') {
    await expect(call).rejects.toMatchObject({ code: 'machine_target_not_current', reason: 'child_not_derived' });
  } else if (source === 'mounted-foreign-requester' || canUseGuest) {
    const admissionPredicate = source === 'mounted-withdrawn-share' ? 'machine_currentness' : 'requester_workspace_placement';
    const failureCause = { phase: `rpc.admission.${admissionPredicate}` };
    await expect(call).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause });
    expect(logger).toHaveBeenCalledWith('[RPC] Request completed', expect.objectContaining({
      method: 'scm.diffSummary.capture',
      admissionPredicate,
      failureCause,
      effectAttempted: false,
    }));
  } else if (status) {
    const received = await call.catch((error: unknown) => error);
    expect(received).toMatchObject({ success: true, snapshot: { repo: { rootPath: repository.rootPath, isRepo: true } } });
  } else {
    const received = await call.catch((error: unknown) => error);
    expect(received).toMatchObject({
      success: true, comparison: { source: { kind: 'workingTree' }, repository: { rootPath: repository.rootPath } },
    });
  }
}

// Live cut 53 (REVIEW-START-DISPATCH-LIVE-1127, request 7be112b5): the browser's
// mounted Triage Review Start reached the daemon as action.invoke with retained
// requester custody. The Triage Action runs as that root's reviewed action_invoke
// child, whose authorization is the reviewed-child descriptor copy. Its native
// review.start then rebuilds the context in the Actions service. Cut 54 showed
// that the next reviewed child lost the original requester during that rebuild.
it.each([
  'owner-person', 'owner-automation', 'unretained', 'copied-authorization', 'other-machine', 'foreign-home', 'non-member',
  'owner-comparison', 'unretained-comparison', 'non-member-comparison',
  'prepare-status', 'prepare-comparison', 'prepare-wrong-effect',
  'plain-session-comparison', 'encrypted-session-comparison',
  'approved-formal-comparison', 'foreign-approved-formal-comparison', 'unreviewed-formal-comparison',
  ...mountedNativeReviewCases,
] as const)(
  'spends %s requester custody for Session-placed SCM',
  async (source) =>
    runWithRealGitScmRuntime(async () => {
      const repository = createLocalScmRepositoryFixture({
        executable: 'git',
        repoMode: '.git',
        prefix: 'happier-reviewed-child-scm-',
      });
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
      env.patch({ HAPPIER_HOME_DIR: repository.rootPath, HAPPIER_ACTIVE_SERVER_ID: 'home' });
      reloadConfiguration();
      try {
        const sessionComparison = source === 'plain-session-comparison' || source === 'encrypted-session-comparison';
        const mode = source === 'encrypted-session-comparison' ? 'e2ee' : 'plain';
        const secret = mode === 'e2ee' ? new Uint8Array(32).fill(17) : null;
        const credentials = { token, encryption: secret ? { type: 'legacy' as const, secret } : null };
        const metadata = { path: repository.rootPath, machineId: 'machine' };
        const storedContent = secret ? createEncryptedSessionContentFixture({
          sessionId, metadata, machineKey: resolveAccountContentSecretKey({ type: 'legacy', secret }),
          contentRoot: deriveAccountContentRootV2(secret), keyMadeByAccount: true,
        }) : { encryptionMode: 'plain' as const, metadata: JSON.stringify(metadata) };
        const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
        // Home HTTP is the boundary: the fixture owns this selected Session.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
          const request = new URL(String(url));
          if (request.pathname === '/v1/account/encryption/currentness') return await readCurrentness();
          if (request.pathname === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
          if (request.pathname.endsWith(`/sessions/${sessionId}`)) {
            const row = { id: sessionId, ...storedContent, machineId: 'machine', share: null, ownerAccountId: 'owner' };
            const session = request.searchParams.get('accessProjectionVersion') === '1'
              ? createCurrentSessionProjectionRecordFixture({ ...row, effectiveAccess: {
                v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
              } })
              : createSessionRecordFixture(row);
            return { status: 200, data: { session } };
          }
          return { status: 404, data: {} };
        });
        const logger = vi.fn();
        const authorizeRequest = vi.fn((request: Parameters<typeof authorizeMachineRpcRequest>[0]) =>
          authorizeMachineRpcRequest(request, {
            machineId: 'machine',
            resolveHomeServerIdentityId: async () => 'home',
            resolveCustodianAccountId: async () => 'owner',
            resolveInstallationId: () => 'installation',
            verifyMachineAdmission: async () => false,
          }));
        const rpc = new RpcHandlerManager({
          scopePrefix: 'machine',
          encryptionMode: mode,
          ...(secret ? { encryptionKey: secret, encryptionVariant: 'legacy' as const } : {}),
          logger,
          authorizeRequest,
        });
        const filesystem = createFilesystemEffectAdmission({
          resolveHomeServerIdentityId: async () => 'home',
          resolveHostIdentity: async () => ({
            machineId: 'machine',
            installationId: 'installation',
            custodianAccountId: 'owner',
          }),
        });
        const registry = createTestGitScmBackendRegistry();
        registerScmHandlers(rpc, repository.rootPath, {
          machineId: 'machine',
          registry,
          // Compose native semantics directly, as the SCM placement harness does.
          // Protected Session access still reads Home through the real transport.
          actionExecutor: createActionExecutor({ scmActionExecute: input => executeScmActionOperation({
            ...input, actionContext: input.context, workingDirectory: repository.rootPath,
            accessPolicy: { kind: 'osUser' }, registry,
            authorizeSession: async selected => selected !== undefined && (await fetchSessionById({
              reason: 'session-action', token, sessionId: selected, serverUrl: 'https://home.test',
            }))?.id === selected,
          }) }),
          selectWorkspaceSource: filesystem.selectWorkspaceSource,
          admitWorkspaceSource: filesystem.rpc,
          resolveRequester: filesystem.resolveRpcRequester,
        });
        if (isMountedNativeReviewCase(source)) {
          return await expectMountedNativeReviewScm(source, rpc, repository, logger);
        }
        const target = { kind: 'machine', machineId: 'machine' } as const;
        const formalComparison = source === 'approved-formal-comparison' || source === 'foreign-approved-formal-comparison'
          || source === 'unreviewed-formal-comparison';
        const foreignRequester = source === 'non-member' || source === 'non-member-comparison'
          || source === 'foreign-approved-formal-comparison';
        const accountId = foreignRequester ? 'non-member' : 'owner';
        const serverIdentityId = source === 'foreign-home' ? 'other-home' : 'home';
        const authority = source === 'owner-automation' ? 'account_automation' : 'present_user';
        const wireAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1,
          token: 'admitted-review-start',
          binding: {
            accountId,
            custodianAccountId: 'owner',
            authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: mode,
            ...(sessionComparison ? { admittedMachineRole: 'manage' } : {}),
            serverIdentityId,
            machineId: 'machine',
            installationId: 'installation',
            actionId: 'action.invoke',
            requestId: 'review-start',
            requestEnvelopeDigest: 'a'.repeat(43),
            target,
          },
        });
        const admitted = await projectRequesterAccountActionAuthorization({
          authorization: wireAuthorization, serverIdentityId,
          bootstrap: {
            credentials,
            attribution: { accountId, serverId: serverIdentityId, machineId: 'machine', installationId: 'installation' },
            serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
          },
        });
        if (!admitted) throw new Error('Fixture requester Account custody was unavailable');
        const privateKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17)).secretKey;
        // The Home boundary admits the root above. Use the same signed HTTP
        // projection as the receiving daemon before issuing any reviewed children.
        const projected = await projectExternalActionRequesterHttpAuthorization({
          authorization: admitted, serverId: serverIdentityId, serverIdentityId,
          serverHttpBaseUrl: 'https://home.test', target, installationId: 'installation',
          privateKey, rootAdmitted: true,
        });
        if (!projected) throw new Error('Fixture requester HTTP custody was unavailable');
        const authorization: ExternalActionExecutionAuthorizationV1 =
          source === 'unretained' || source === 'unretained-comparison'
            ? projected
            : retainVerifiedExternalActionRequester({
                authorization: projected,
                isCurrent: async () => true,
              });
        const action = {
          pluginId: 'happier.triage',
          localId: 'sessions/start-pull-request-review-v1',
        };
        const root: ActionExecutorContext = {
          surface: 'plugin',
          authority,
          ...(sessionComparison ? { defaultSessionId: sessionId, defaultSessionMachineId: 'machine' } : {}),
          runtimeAccountId: accountId,
          actionRequestId: 'review-start',
          externalActionExecutionAuthorization: authorization,
          externalActionTarget: target,
        };
        const parent = { actionId: 'action.invoke', input: { action, input: {} } };
        const reviewed = await invokeHostReviewedChildV1<{
          context: ActionExecutorContext;
        }>({
          parent,
          context: root,
          child: { action, role: 'action_invoke', input: {} },
          admittedReview: { action, role: 'action_invoke', surface: 'plugin' },
          execute: async (_input, context) => ({ context }),
        });
        if (!('context' in reviewed))
          throw new Error(
            `Expected the reviewed child: ${JSON.stringify(reviewed)}`,
          );
        const params = {
          token, credentials, sessionId: '', mode, ctx: null,
          externalActionMachineInstallationId: 'installation',
          externalActionMachineRequestPrivateKey: privateKey,
          machineActionDirectTargetTransport: {
            machineId: 'machine',
            invoke: rpc.invokeLocal.bind(rpc),
          },
        } as const;
        const transport = createCliMachineActionTransport(params);
        const sessionDeps = {
          callMachineAction: transport.callMachineAction,
          normalizeStringValue: (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null,
          readCurrentSessionMetadata: async () => null,
          readServerFeaturesSnapshot: async () => sessionComparison ? { status: 'ready' as const,
            features: FeaturesResponseSchema.parse({ features: { sharing: { session: { enabled: true } } } }),
          } : undefined,
          resolveCurrentSessionValue: async () => null,
          resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
          withProjectHome: <T>(run: () => Promise<T>) => run(),
        };
        const executeSessionScm = createSessionBoundScmAction(params, {
          ...sessionDeps,
          ...createCliSessionActionTransport(params, sessionDeps),
          isMachineActionServerScopeCurrent: transport.isMachineActionServerScopeCurrent,
          invokeSessionPullRequestBinding: async () => { throw new Error('Unexpected Session binding'); },
        });
        const machineId = source === 'other-machine' ? 'another-machine' : 'machine';
        const comparison = source === 'owner-comparison' || source === 'unretained-comparison'
          || source === 'non-member-comparison' || source === 'prepare-comparison' || formalComparison;
        const callScm = (method: typeof RPC_METHODS.SCM_STATUS_SNAPSHOT | typeof RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
          input: unknown, context: ActionExecutorContext) => {
          return transport.callMachineAction({
            machineId,
            method,
            effectActionId: source === 'prepare-wrong-effect' ? RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE : method,
            exactMachine: true,
            authority,
            context,
            ...(comparison ? { authorization: { kind: 'session.write' as const, sessionId } } : {}),
            request: createTargetedActionRpcRequestV1(
              input,
              { kind: 'machine', machineId, project: { machineId, directory: repository.rootPath } },
              context,
            ),
          });
        };
        let call: ReturnType<typeof callScm> | undefined;
        const service = createPluginInvocationActionsService({
          seed: {
            plugin: { id: action.pluginId, version: '1.0.0' },
            ...createPluginActionCallerMaterializationFixture(action.pluginId, { machineId: 'machine' }),
            surface: 'plugin',
            occurrenceId: 'triage-occurrence',
            approvalContext: formalComparison ? root : reviewed.context,
            ...(formalComparison
              ? source === 'unreviewed-formal-comparison' ? {} : { currentIntentParent: parent }
              : { reviewedParent: parent }),
            ...(source === 'copied-authorization' ? {
              externalActionContext: {
                authority,
                actionRequestId: 'review-start',
                serverId: 'home',
                serverIdentityId: 'home',
                externalActionTarget: target,
                // Descriptor copies preserve the HTTP projection but cannot
                // spend the original proof held by another authorization.
                externalActionExecutionAuthorization: Object.defineProperties(
                  { ...authorization },
                  Object.getOwnPropertyDescriptors(reviewed.context.externalActionExecutionAuthorization ?? authorization),
                ),
              },
            } : {}),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
          },
          actionExecutor: createActionExecutor({
            actionAutomations: createEmptyActionAutomationPort(accountId),
            reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
            resolveApiTokenGrantSessionMachineId: async () => 'machine',
            scmActionExecute: async ({ actionId, input, context }) => {
              if (actionId !== RPC_METHODS.SCM_STATUS_SNAPSHOT && actionId !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
                throw new Error('Fixture ends after the SCM read');
              }
              if (comparison && source !== 'prepare-comparison') {
                expect(actionId).toBe(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE);
                expect(context.externalActionTarget).toBeUndefined();
                expect(readContextRetainedVerifiedExternalActionRequester(context)?.authorization)
                  .toBe(source === 'unretained-comparison' ? undefined : authorization);
              }
              if (sessionComparison) {
                call = executeSessionScm({ actionId, input, context,
                  executeCanonicalAction: async () => { throw new Error('Unexpected SCM continuation'); } });
                return await call;
              }
              const request = actionId === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE ? input
                : { cwd: repository.rootPath, detail: 'facts', outcomeVersion: 1, operationStateVersion: 1 };
              call = callScm(actionId, request, context);
              return await call;
            },
          }),
          invokeContributedAction: async () => { throw new Error('Unexpected contributed Action'); },
        });
        const comparisonSource = { kind: 'pullRequest', locator: {
          providerId: 'example-forge', repository: 'example/reviews-fixture', number: 1,
          baseOid: repository.headCommit, headOid: repository.headCommit,
        } } as const;
        // Triage Prepare uses the plugin Actions service before a native Review exists.
        // Keep the native Review Start arms as controls for its nested host child.
        const operation = source === 'prepare-comparison' || sessionComparison
          ? service.execute('scm.diffSummary.capture', { sessionId, cwd: repository.rootPath, source: comparisonSource })
          : source === 'prepare-status' || source === 'prepare-wrong-effect'
            ? service.execute('scm.status.snapshot', { sessionId, detail: 'facts' })
            : service.execute('review.start', {
              sessionId,
              instructions: 'Review the selected changes.',
              changeType: 'committed',
              reviewers: [{ kind: 'engine', engineId: 'codex' }],
              ...(comparison ? { cwd: repository.rootPath, source: comparisonSource } : {}),
            });
        const review = await operation.catch((error: unknown) => error);
        if (!call) throw new Error('Review Start did not reach its SCM read', { cause: review });
        if (source === 'owner-comparison' || source === 'prepare-comparison' || source === 'approved-formal-comparison' || sessionComparison) {
          const output = await call;
          expect(output, JSON.stringify(output)).toMatchObject({ success: true });
          if (sessionComparison) {
            const admission = authorizeRequest.mock.calls.find(([request]) => request.method === `machine:${RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE}`)?.[0];
            expect(admission?.localActionContext?.externalActionExecutionAuthorization).toBe(authorization);
            expect(admission?.localActionContext?.scmSessionWorkspace).toEqual({ sessionId, access: 'owner' });
          }
          const result = ScmComparisonCaptureOutputSchema.parse(output);
          expect(result, JSON.stringify(result)).toMatchObject({
            success: true,
            comparison: {
              source: { kind: 'pullRequest', locator: {
                providerId: 'example-forge', repository: 'example/reviews-fixture', number: 1,
                baseOid: repository.headCommit, headOid: repository.headCommit,
              } },
              repository: { rootPath: repository.rootPath },
            },
          });
        } else if (source === 'owner-person' || source === 'owner-automation' || source === 'prepare-status') {
          const result = await call;
          expect(ScmStatusSnapshotResponseSchema.parse(result)).toMatchObject({
            success: true,
            snapshot: { repo: { isRepo: true } },
          });
        } else if (source === 'prepare-wrong-effect' || source === 'unreviewed-formal-comparison') {
          await expect(call).rejects.toMatchObject({ code: 'machine_target_not_current' });
        } else if (source === 'foreign-home') {
          await expect(call).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
            failureCause: { phase: 'rpc.admission.requester_authority_unavailable' } });
        } else if (foreignRequester) {
          await expect(call).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
        } else {
          await expect(call).rejects.toMatchObject({
            code: 'not_authenticated',
          });
        }
      } finally {
        vi.restoreAllMocks();
        env.restore();
        reloadConfiguration();
        await rm(repository.rootPath, { recursive: true, force: true });
      }
    }),
);

// Triage's "Start a session on an entry": Home signed the person's action.invoke, and the plugin's Action starts the Session.
it.each(['reviewed', 'reviewed-worktree', 'unreviewed', 'unreviewed-worktree', 'other-method'] as const)(
  'starts the Session of a signed plugin Action only as its admitted child (%s)',
  async (source) => {
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
      return { status: 404, data: {} };
    });
    try {
      const starts: unknown[] = [];
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'machine',
          resolveHomeServerIdentityId: async () => 'home', resolveCustodianAccountId: async () => 'owner',
          resolveInstallationId: () => 'installation', verifyMachineAdmission: async () => false }) });
      // The Machine's Session launch is the boundary.
      const launch = async (request: unknown) => { starts.push(request); return { type: 'success', sessionId: 'child' }; };
      rpc.registerHandler(RPC_METHODS.SPAWN_HAPPY_SESSION, launch);
      rpc.registerHandler(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, launch);
      rpc.registerHandler(RPC_METHODS.SCM_STATUS_SNAPSHOT, launch);
      const target = { kind: 'machine', machineId: 'machine' } as const;
      const action = { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' };
      const admitted = await projectRequesterAccountActionAuthorization({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-entry-start', binding: {
          accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
          actionId: 'action.invoke', requestId: 'entry-start', requestEnvelopeDigest: 'a'.repeat(43), target } }),
        serverIdentityId: 'home',
        bootstrap: { credentials: { token, encryption: null },
          attribution: { accountId: 'owner', serverId: 'home', machineId: 'machine', installationId: 'installation' },
          serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true },
      });
      if (!admitted) throw new Error('Fixture requester Account custody was unavailable');
      const privateKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17)).secretKey;
      const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted,
        serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target,
        installationId: 'installation', privateKey, rootAdmitted: true });
      if (!projected) throw new Error('Fixture requester HTTP custody was unavailable');
      const root: ActionExecutorContext = { surface: 'plugin', authority: 'present_user', runtimeAccountId: 'owner',
        actionRequestId: 'entry-start', externalActionTarget: target,
        externalActionExecutionAuthorization: retainVerifiedExternalActionRequester({
          authorization: projected, isCurrent: async () => true }) };
      const transport = createCliMachineActionTransport({ credentials: { token, encryption: null },
        externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: privateKey,
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: rpc.invokeLocal.bind(rpc) } });
      const start = (context: ActionExecutorContext) => transport.callMachineAction({ machineId: 'machine', exactMachine: true,
        method: source === 'other-method' ? RPC_METHODS.SCM_STATUS_SNAPSHOT
          : source.endsWith('worktree') ? RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE : RPC_METHODS.SPAWN_HAPPY_SESSION,
        effectActionId: 'session.spawn_new', context, request: { directory: '/workspace' } });
      const started = source.startsWith('unreviewed') ? start(root) : invokeHostReviewedChildV1({
        parent: { actionId: 'action.invoke', input: { action, input: {} } }, context: root,
        child: { action: 'session.spawn_new', role: 'actions.execute', input: { directory: '/workspace' } },
        admittedReview: { action: 'session.spawn_new', role: 'actions.execute', surface: 'plugin' },
        execute: async (_input, context) => start(context),
      });
      if (source === 'reviewed' || source === 'reviewed-worktree') {
        await expect(started).resolves.toMatchObject({ type: 'success', sessionId: 'child' });
        expect(starts).toHaveLength(1);
      } else {
        await expect(started).rejects.toMatchObject({ code: 'machine_target_not_current', reason: 'child_not_derived' });
        expect(starts).toEqual([]);
      }
    } finally { vi.restoreAllMocks(); }
  },
);
