import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { REVIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { completeExecutionRunServiceActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { buildExecutionRunProfileStartParams, runWithScmExecutionRunAccountScope } from './profileStart';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunNativeOperation } from '@/daemon/agentRuntime/executionRunNativeOperation';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { captureScmComparison, hostScmComparisonShelf, readCapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope, readScmExecutionAuthorization, resolveScmAccountStorageDirectory } from '@/scm/accountScope';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { configuration } from '@/configuration';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { buildPendingScmDiffSummaryOutput } from './kinds/scmDiffSummary/publishSavedScmDiffSummaryTurn';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createReviewRecordPortV1, type ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createMachineExecutionRunAgentStartContextResolver } from '@/api/machine/resolveExecutionRunAgentStartContext';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext, rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ExecutionRunNativeOfferedModelReader } from './executionRunTypes';
import { resolveCliAgentStartContextV1 } from '@/session/actions/resolveCliAgentStartContextV1';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import type { ResolvedRolesSnapshotV1 } from '@happier-dev/protocol';
import { ExecutionRunActionResponseSchema } from '@happier-dev/protocol/execution/runs/index';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { AccountSettingsEncryptionMaterialUnavailableError } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';

it.each([
  { ambientAccountId: undefined, machineIngress: false, cliIngress: false },
  { ambientAccountId: 'custodian', machineIngress: false, cliIngress: false },
  { ambientAccountId: undefined, machineIngress: false, cliIngress: false, sessionOwnerIngress: true },
  { ambientAccountId: undefined, machineIngress: false, cliIngress: false, sessionOwnerIngress: true, settingsWithheld: true },
  { ambientAccountId: undefined, machineIngress: false, cliIngress: false, sessionOwnerIngress: true, unavailableParentEngine: true },
  { ambientAccountId: undefined, machineIngress: false, cliIngress: false, sessionOwnerIngress: true, foreignSessionOwner: true },
  { ambientAccountId: 'custodian', machineIngress: true, cliIngress: false },
  { ambientAccountId: 'custodian', machineIngress: true, cliIngress: true },
  { ambientAccountId: 'custodian', machineIngress: true, cliIngress: true, hosted: true },
  { ambientAccountId: 'custodian', machineIngress: true, cliIngress: false, hosted: true, agentIngress: true },
])('admits a new Review round only with requester custody under ambient Account $ambientAccountId (Machine ingress $machineIngress, CLI $cliIngress, hosted $hosted, Session Agent $agentIngress, signed Session owner $sessionOwnerIngress, Settings kept from the Session $settingsWithheld, foreign owner $foreignSessionOwner, unavailable parent Engine $unavailableParentEngine)', async ({ ambientAccountId, machineIngress, cliIngress, hosted, agentIngress, sessionOwnerIngress, settingsWithheld, foreignSessionOwner, unavailableParentEngine }) => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-round-account-' });
  let reviewRecords: Pick<ReviewRecordPortV1, 'read' | 'start' | 'settle'>;
  const comments = createReviewRunCommentService({ cwd: repository.rootPath,
    scope: { workspace: { machineId: 'machine', path: repository.rootPath } },
    reviewRecords: {
      start: input => reviewRecords.start(input),
      settle: input => reviewRecords.settle(input),
    },
    // Comment HTTP is unused while preparing a round; records and SCM owners remain real.
    execute: async () => { throw new Error('Unexpected comment publication during round preparation'); } });
  const roleArtifact = { name: 'Writable review', instructions: roleInstructionsFromTextV1('Inspect the selected comparison.'),
    runsAs: { kind: 'background_run', intent: 'review' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true } satisfies RoleArtifactV1;
  let roleAvailable = true;
  let openAccountSettings: () => Record<string, unknown> | null = () => null;
  try {
    await withAdmittedSessionRun({ directOwner: true, sessionDirectory: repository.rootPath, openAccountSettings: () => openAccountSettings(),
      machineRunOwner: machineIngress && !agentIngress, reviewComments: comments,
      registerArtifactHome: (home, { accountId, token }) => {
        home.addHook('onRequest', async (request, reply) => {
          if (!request.url.startsWith('/v1/artifacts')) return;
          if (request.headers.authorization !== `Bearer ${token}`) return reply.code(403).send();
          if (!roleAvailable && request.url === '/v1/artifacts/custom-review') return reply.code(404).send();
        });
        const artifacts = registerPlainArtifactRoutes(home, accountId);
        artifacts.seed('custom-review', encodePlainArtifactStoredContent(buildRoleArtifactHeaderV1(roleArtifact)),
          encodePlainArtifactStoredContent({ body: JSON.stringify(roleArtifact) }));
      },
      run: async fixture => {
      const store = createCredentialedAccountArtifactStore(fixture.credentials);
      const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(store));
      reviewRecords = {
        read: (...args) => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.read(...args)),
        start: input => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.start(input)),
        settle: input => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.settle(input)),
      };
      const requester = fixture.requesterWorkAttributionV1;
      const runtimeAccountId = agentIngress || foreignSessionOwner ? 'custodian' : requester.accountId;
      const role = resolveRoleSelectionV1({ roleId: 'custom-review', settingsRoles: { 'custom-review': roleArtifact } });
      if (!role.ok) throw new Error('Fixture custom Review Role is unavailable');
      const sessionId = agentIngress || sessionOwnerIngress || ambientAccountId && !machineIngress ? fixture.session.sessionId : null;
      const useRequesterModelReader = machineIngress && !agentIngress;
      const locator = { providerId: 'github', repository: 'example/reviewer', number: 1 };
      const directHostedIngress = hosted && cliIngress;
      const sourceAction = { action: { pluginId: directHostedIngress ? 'example.review-forge' : 'happier.scm.forge.github',
        localId: 'triage/list-github-changed-files' }, input: { number: 1 } };
      const baseOid = 'a'.repeat(40);
      const hostedPage = (headOid: string, added: string) => ({ kind: 'changedFiles',
        rows: [{ path: 'remote-only.ts', status: 'modified', diffAvailable: true,
          evidence: { state: 'available', patch: `@@ -1 +1 @@\n-before\n+${added}\n` } }],
        omittedRowCount: 0, projectionTruncated: false,
        comparison: { locator, beforeOid: baseOid, baseOid, headOid, totalFileCount: 1, enumeratedFileCount: 1,
          freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
      });
      const captured = await runWithScmAccountScope(requester.accountId, () => captureScmComparison({
        cwd: repository.rootPath, ...(sessionId ? { sessionId } : {}),
        source: hosted ? { kind: 'pullRequest', locator: { ...locator, sourceAction } } : { kind: 'workingTree' },
        ...(hosted ? { readPullRequestComparisonPage: async () => hostedPage('b'.repeat(40), 'original evidence') } : {}),
      }));
      const { reviewRound } = await reviewRecords.start({ reviewId: '00c13ff2-34d1-4f90-968b-83b077ea8d0d', title: 'Review', subjectKind: 'comparison',
        sourceKind: 'direct', reviewerIds: ['reviewer-1'], comparisonId: captured.comparison.id, startedAt: 1 });
      const modelId = 'meta/muse-spark-1.3';
      // External catalog boundary for the admitted Account's selected source.
      const readNativeOfferedModel = vi.fn<ExecutionRunNativeOfferedModelReader>(async () => ({
        id: modelId, name: 'Muse Spark', capabilities: { structuredOutput: 'supported' },
      }));
      const started = await fixture.start({ sessionId, intent: 'review', cwd: repository.rootPath,
        modelId, ...(useRequesterModelReader ? { readNativeOfferedModel } : {}),
        requesterWorkAttributionV1: requester, roleId: role.selection.roleId, resolvedRole: role.selection,
        intentInput: { instructions: 'Inspect.', reviewers: [{ kind: 'engine', engineId: `${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}` }],
          comparisonId: captured.comparison.id, reviewRound, reviewReviewerId: 'reviewer-1' } });
      if (useRequesterModelReader) {
        await vi.waitFor(() => expect(readNativeOfferedModel).toHaveBeenCalledTimes(1));
      }
      await fixture.bridge!.stop(started.runId);
      await fixture.bridge!.waitForTerminal(started.runId);
      await writeFile(join(repository.rootPath, repository.trackedPath), 'A fresh comparison for round two.\n');
      let currentRoles: ResolvedRolesSnapshotV1 = { [role.selection.roleId]: role.selection };
      const backendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: `${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}` });
      const liveStartContext = unavailableParentEngine ? createCliActionDeps({
        token: fixture.credentials.token, credentials: fixture.credentials, sessionId: fixture.session.sessionId,
        serverId: requester.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, mode: 'plain', ctx: null,
        rawSession: { machineId: requester.machineId, path: repository.rootPath, workDepth: 0 },
        getCurrentSessionBackendTarget: () => backendTarget,
        getCurrentAppliedChildSelection: () => ({ status: 'unavailable' }),
      }).resolveAgentStartContext : undefined;
      // Account Role content and Session metadata are storage snapshots.
      const sessionContext: Parameters<typeof createExecutionRunRpcActionDeps>[0]['context'] = {
        sessionId, cwd: repository.rootPath, serverId: requester.serverId, runtimeAccountId,
        // This computer can't open the person's Settings. Their Session gives each Run what it may know of them.
        ...(settingsWithheld ? { readProtectedRunSettings: async () => projectProtectedSessionRunSettings({
          settings: accountSettingsParse({}), settingsWithheld: true, rolesLeftOut: [] }) } : {}),
        // The Session prepares the reviewer's Role for a handed-over request only when it hears that the daemon admitted it.
        resolveAgentStartContext: async (context, options) => settingsWithheld && !context.bypassApprovals ? null : liveStartContext
          ? await liveStartContext({ ...context, defaultSessionId: fixture.session.sessionId, callerPermissionMode: 'yolo' }, options)
          : resolveCliAgentStartContextV1({ sessionId: fixture.session.sessionId,
            machineId: requester.machineId, directory: repository.rootPath, metadata: {}, roles: currentRoles,
            backendTarget, callerPermissionMode: context.callerPermissionMode ?? 'read-only', starterDepth: 0, turnDepth: 0, settings: null }),
      };
      const actions = createExecutionRunRpcActionDeps({ manager: fixture.bridge!, policy: resolveExecutionRunPolicy(),
        isExecutionRunsEnabled: () => true, context: sessionContext });
      const sessionActionOrigin = agentIngress ? {
        v: 1 as const, caller: { kind: 'session' as const, sessionId: fixture.session.sessionId, starterDepth: 0, turnDepth: 0 },
        requestId: 'next-round', sourceTurnId: 'requester-turn', callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' },
      } : undefined;
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-round', binding: {
        accountId: requester.accountId, custodianAccountId: hosted ? 'custodian' : requester.accountId,
        ...(hosted ? { admittedMachineRole: 'use' } : {}), authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home', machineId: requester.machineId, installationId: requester.installationId,
        actionId: 'execution.run.action', requestId: 'next-round', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId },
      } });
      const custody = machineIngress ? await admitRequesterAccountActionContext({ authorization, credentials: fixture.credentials,
        serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        ...(directHostedIngress ? { invocation: { surface: 'cli', authority: 'present_user', caller: { kind: 'host' } } } : {}),
        isCurrent: async () => true }) : null;
      const originalAuthorization = custody?.authorization;
      const requesterContext = readRequesterAccountActionContext(originalAuthorization);
      if (machineIngress && (!originalAuthorization || !requesterContext)) throw new Error('Requester Account custody was not admitted');
      const roundAuthorization = originalAuthorization && requesterContext
        ? rebindRequesterAccountActionContext(originalAuthorization, originalAuthorization, { ...requesterContext, readNativeOfferedModel })
        : undefined;
      if (hosted && !roundAuthorization) throw new Error('Missing requester authorization');
      // Use a committed contribution at the forge boundary so the signed-context
      // check runs before the fixture supplies the page from the hosted repository.
      const forge = directHostedIngress ? definePlugin({ id: sourceAction.action.pluginId, version: '1.0.0',
        entrypoints: { daemon: './daemon.mjs' }, actions: { [sourceAction.action.localId]: {
          title: 'Read hosted comparison', dangerLevel: 'safe', readOnly: true, surfaces: ['cli'],
          inputSchema: { type: 'object', properties: { number: { type: 'integer' }, comparison: { type: 'boolean' } },
            required: ['number', 'comparison'], additionalProperties: false },
          run: () => hostedPage('c'.repeat(40), 'fresh hosted evidence'),
        } }, }) : null;
      const forgeRuntime = forge ? await runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: forge.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: forge.activate }) }],
        runtimeOptions: { externalActionHomeBinding: { serverId: requester.serverId, serverIdentityId: 'fixture-home' } },
      })) : null;
      const forgeExecutor = forgeRuntime && createActionExecutor({ ...createUnavailableActionTransportDeps(),
        invokeContributedAction: createCommittedContributedActionInvoker({
          acquireRuntimeRegistryLease: () => forgeRuntime.controller.acquireRuntimeRegistry(),
        }),
      });
      type RequesterRead = NonNullable<typeof authorization.requesterAccountExecutor>['execute'];
      const readHostedSource = vi.fn<RequesterRead>(
        async (actionId, input, context) => {
          expect(actionId).toBe('action.invoke');
          expect(input).toEqual({ action: sourceAction.action, input: { number: 1, comparison: true } });
          expect(context?.externalActionExecutionAuthorization?.binding).toMatchObject({ accountId: requester.accountId,
            custodianAccountId: 'custodian' });
          expect(context?.requiredContributedActionDangerLevel).toBe('safe');
          if (sessionActionOrigin) expect(context?.actionCaller).toEqual(sessionActionOrigin.caller);
          if (forgeExecutor) return await forgeExecutor.execute(actionId, input, context);
          return { ok: true, result: hostedPage('c'.repeat(40), 'fresh hosted evidence') };
        });
      const requesterRead: RequesterRead = async (actionId, input, context) => {
        if (actionId !== REVIEW_GET_ACTION_ID_V1) return await readHostedSource(actionId, input, context);
        const { reviewId } = reviewRound;
        expect(input).toEqual({ reviewId });
        expect(context?.externalActionExecutionAuthorization?.binding).toMatchObject({
          accountId: requester.accountId, custodianAccountId: 'custodian',
        });
        if (sessionActionOrigin) expect(context?.actionCaller).toEqual(sessionActionOrigin.caller);
        const record = await reviewRecords.read(reviewId);
        const first = record?.rounds[0];
        const latest = record?.rounds.at(-1);
        if (!first || !latest) throw new Error('Review record is missing');
        const roundOrdinal = latest.ordinal;
        return { ok: true, result: ReviewGetResponseV1Schema.parse({
          review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
            state: latest.state, currentRoundOrdinal: roundOrdinal, startedAt: first.startedAt, finishedAt: latest.finishedAt,
            createdAt: first.startedAt, updatedAt: latest.finishedAt ?? latest.startedAt, counts: { total: 0, needsDecision: 0 } },
          human: { reviewId, roundOrdinal, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal,
            reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: true } },
        }) };
      };
      const admittedRoundAuthorization = hosted && roundAuthorization
        ? Object.defineProperties({ ...roundAuthorization }, {
            ...Object.getOwnPropertyDescriptors(roundAuthorization),
            requesterAccountExecutor: { value: { execute: requesterRead }, enumerable: false },
          })
        : roundAuthorization;
      const actionAutomationPort = createActionAutomationPortV1({ accountId: requester.accountId,
        seed: async () => ({ v: 1, rows: [] }), settle: async () => {},
      });
      let restoreTransport: (() => void) | undefined;
      try {
        const machineActions = createExecutionRunRpcActionExecutor({ manager: fixture.bridge!, policy: resolveExecutionRunPolicy(),
          isExecutionRunsEnabled: () => true, context: agentIngress ? sessionContext : { sessionId: null, cwd: repository.rootPath, serverId: requester.serverId,
            resolveAgentStartContext: createMachineExecutionRunAgentStartContextResolver({ machineId: requester.machineId, cwd: repository.rootPath }) } });
        const rpc = new RpcHandlerManager({ scopePrefix: requester.machineId, localMachineId: requester.machineId, encryptionMode: 'plain' });
        registerExecutionRunActionRpcHandlers(rpc, { executor: machineActions, defaultSessionId: null,
          machineId: requester.machineId, serverId: requester.serverId });
        const sessionRpc = sessionId && sessionOwnerIngress ? new RpcHandlerManager({
          scopePrefix: sessionId, localMachineId: requester.machineId, encryptionMode: 'plain',
        }) : null;
        if (sessionRpc) registerExecutionRunActionRpcHandlers(sessionRpc, {
          executor: createExecutionRunRpcActionExecutor({ manager: fixture.bridge!, policy: resolveExecutionRunPolicy(),
            isExecutionRunsEnabled: () => true, context: sessionContext }),
          defaultSessionId: sessionId, machineId: requester.machineId, serverId: requester.serverId,
          runtimeAccountId,
        });
        const privateKey = installationKeyPairFixture().secretKey;
        let carryApprovalSigner = true;
        const cli = cliIngress ? createCliActionDeps({ token: fixture.credentials.token, credentials: fixture.credentials,
          sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: requester.serverId,
          serverHttpBaseUrl: fixture.serverHttpBaseUrl, serverIdentityId: 'fixture-home',
          externalActionMachineInstallationId: requester.installationId,
          externalActionMachineRequestPrivateKey: privateKey,
          ...(directHostedIngress ? { machineActionDirectTargetTransport: { machineId: requester.machineId,
            invoke: (method, input, options) => rpc.invokeLocal(method, input, { ...options,
              rpcContext: { callerAuthority: 'present_user', callerInputAuthorization: admittedRoundAuthorization },
              localActionContext: { ...options?.localActionContext, actionAutomationPort } }),
          } } : {}),
        }) : null;
        // Machine RPC is the OS/network boundary. Only the real caller's signed
        // requester context reaches the registered receiver; bare RPC has none.
        const transport = cliIngress && !directHostedIngress ? vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async input => await rpc.invokeLocal(input.method, input.request, {
          rpcContext: { callerAuthority: 'present_user',
            ...(input.externalAction?.context.externalActionExecutionAuthorization
              ? { callerInputAuthorization: input.externalAction.context.externalActionExecutionAuthorization } : {}) },
          localActionContext: { surface: 'rpc', actionAutomationPort },
        })) : null;
        restoreTransport = () => transport?.mockRestore();
        // The real RPC adapter continues the admitted root and projects its
        // private requester into the public executor's ordinary authorization.
        // The round is asked for by a guest's turn; the review it continues names nobody.
        const roundRequest = { requestRef: 'guest-turn', requester: { serverId: requester.serverId, accountId: 'guest' },
          persona: { serverId: requester.serverId, sessionId: fixture.session.sessionId }, origin: null };
        const agentCall = { authority: 'account_automation' as const, surface: 'agent' as const, runtimeAccountId, serverId: requester.serverId,
          actionCaller: { kind: 'session' as const, sessionId: fixture.session.sessionId, starterDepth: 0, turnDepth: 0 },
          actionRequestAttributionV1: roundRequest };
        const detachedCall = { surface: 'rpc' as const, authority: 'present_user' as const, runtimeAccountId: requester.accountId };
        const roundRequestInput = (scope?: 'all_changes') => ({
          runId: started.runId, actionId: 'review.new_round', input: { fresh: true, ...(scope ? { scope } : {}) },
          ...(hosted ? { sessionId } : {}),
        });
        const startRound = async (scope?: 'all_changes') => {
          const request = roundRequestInput(scope);
          if (sessionRpc && sessionId) {
            const answer = await sessionRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, {
              ...request, input: { fresh: false, scope: 'all_changes' },
            }, {
              verifiedPeerAuthority: 'present_user',
              admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } },
              // The daemon admitted the person's request and hands it over with the surface they used.
              ...(settingsWithheld ? { localActionContext: { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' }, bypassApprovals: true } } : {}),
            });
            return settingsWithheld ? completeExecutionRunServiceActionResult('execution.run.action', { ok: true, data: answer }) : answer;
          }
          if (cli) {
            try {
              const roundContext: ActionExecutorContext = directHostedIngress && carryApprovalSigner
                ? { signExternalActionApprovalInput: ({ actionId, input, target, authorization, requesterConfirmation, sessionTargetsV1 }) => (
                  signExternalActionApprovalInputV1({ authorizationToken: authorization.token, actionId, input, target, privateKey,
                    ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) })) }
                : {};
              return completeExecutionRunServiceActionResult('execution.run.action', await cli.executionRunAction!(null, request, {
                surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'next-round',
                serverId: requester.serverId, exactMachineId: requester.machineId, runtimeAccountId: requester.accountId,
                externalActionExecutionAuthorization: admittedRoundAuthorization!,
                externalActionTarget: { kind: 'machine', machineId: requester.machineId },
                ...(directHostedIngress ? { runtimeAccountContext: { ...roundContext, serverId: requester.serverId,
                  runtimeAccountId: requester.accountId, externalActionExecutionAuthorization: admittedRoundAuthorization } } : {}),
              }));
            } catch (error) {
              const failure = readActionFailureEnvelope(error);
              if (failure) return failure;
              throw error;
            }
          }
          return machineIngress ? await machineActions.execute('execution.run.action', request, {
            ...buildActionExecutorContextForRpc({ actionId: 'execution.run.action', serverId: requester.serverId,
              callerAuthority: 'present_user', callerInputAuthorization: admittedRoundAuthorization!,
              ...(sessionActionOrigin ? { sessionActionOrigin } : {}),
              localActionContext: { surface: 'rpc', actionAutomationPort } }),
            executionRunTargetMachineId: requester.machineId,
          }) : actions.executionRunAction!(sessionId, request, {
            requesterWorkAttributionV1: requester,
            ...(sessionId ? { ...agentCall, runtimeAccountContext: agentCall }
              : { ...detachedCall, runtimeAccountContext: detachedCall }),
          });
        };
        const executeRound = (scope?: 'all_changes') => ambientAccountId
          ? runWithScmAccountScope(ambientAccountId, () => startRound(scope)) : startRound(scope);
        if (settingsWithheld) openAccountSettings = () => { throw new AccountSettingsEncryptionMaterialUnavailableError(); };
        const roundResult = await executeRound();
        if (unavailableParentEngine) {
          expect(roundResult).toMatchObject({ ok: false, errorCode: 'target_unavailable',
            details: { executionRunStart: { runCreation: 'noRunCreated', refusal: { code: 'engine_unavailable', phase: 'agent_start_context' } } } });
          expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toMatchObject([
            { ordinal: 1, comparisonId: captured.comparison.id },
          ]);
          return;
        }
        const next = ExecutionRunActionResponseSchema.safeParse(roundResult);
        expect(next.success, JSON.stringify(roundResult)).toBe(true);
        if (!next.success) throw next.error;
        const response = next.data;
        if (foreignSessionOwner) {
          expect(response).toMatchObject({ ok: false, errorCode: 'DIFF_UNAVAILABLE' });
          expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toMatchObject([
            { ordinal: 1, comparisonId: captured.comparison.id },
          ]);
          return;
        }
        expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { runId: expect.any(String), reviewRound: { reviewId: reviewRound.reviewId, roundOrdinal: 2 } } });
        if (!response.ok || !response.result || typeof response.result !== 'object' || !('runId' in response.result) || typeof response.result.runId !== 'string') {
          throw new Error('New round did not return its Run');
        }
        const child = fixture.bridge!.get(response.result.runId);
        expect(child).toMatchObject({ requesterWorkAttributionV1: requester, roleId: role.selection.roleId, workspaceWrites: 'allow',
          intentInput: { reviewRound: { reviewId: reviewRound.reviewId, roundOrdinal: 2 }, comparison: { id: expect.any(String) } } });
        if (sessionId && !machineIngress && !sessionOwnerIngress) expect(child).toMatchObject({ launch: { actionRequestAttributionV1: roundRequest } });
        if (hosted) {
          expect(child?.intentInput).toMatchObject({ comparison: { endpoints: { after: 'c'.repeat(40) },
            inventory: { files: [{ path: 'remote-only.ts', evidence: { state: 'available',
              unifiedDiff: expect.stringContaining('+fresh hosted evidence') } }] } } });
        }
        if (useRequesterModelReader) {
          expect(readNativeOfferedModel).toHaveBeenCalledTimes(2);
          expect(readNativeOfferedModel.mock.calls.map(([request]) => request)).toMatchObject([
            { modelId, cwd: repository.rootPath, connectedServices: null },
            { modelId, cwd: repository.rootPath, connectedServices: null },
          ]);
        }
        await fixture.bridge!.stop(response.result.runId);
        await fixture.bridge!.waitForTerminal(response.result.runId);
        const input = child?.intentInput;
        if (!input || typeof input !== 'object' || !('comparisonId' in input) || typeof input.comparisonId !== 'string') throw new Error('Child comparison is missing');
        const comparisonId = input.comparisonId;
        const reopened = await runWithScmAccountScope(requester.accountId, () => readCapturedScmComparison({
          cwd: repository.rootPath, ...(sessionId ? { sessionId } : {}), comparisonId }));
        expect(reopened).toMatchObject({ comparison: { id: comparisonId } });
        if (sessionOwnerIngress || agentIngress) {
          expect(comparisonId).not.toBe(captured.comparison.id);
          expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toMatchObject([
            { ordinal: 1, comparisonId: captured.comparison.id }, { ordinal: 2, comparisonId },
          ]);
        }
        if (directHostedIngress) {
          carryApprovalSigner = false;
          expect(await executeRound('all_changes')).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable', effectAttempted: false });
          expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toHaveLength(2);
          carryApprovalSigner = true;
        } else if (hosted) {
          const denied = { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
            details: { actionHandlerInvocation: 'notStarted' }, effectAttempted: false } as const;
          readHostedSource.mockImplementationOnce(async () => denied);
          expect(await executeRound('all_changes')).toMatchObject(denied);
          expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toHaveLength(2);
        }
        if (useRequesterModelReader) {
          readNativeOfferedModel.mockRejectedValueOnce(Object.assign(new Error('Selected source is unavailable.'), {
            code: 'provider_catalog_unavailable',
          }));
          // A Review starts without a readable model list.
          const withoutCatalog = ExecutionRunActionResponseSchema.parse(await executeRound());
          expect(withoutCatalog).toMatchObject({ ok: true, result: { runId: expect.any(String),
            reviewRound: { reviewId: reviewRound.reviewId, roundOrdinal: 3 } } });
          if (!withoutCatalog.ok) return;
          const { runId } = withoutCatalog.result as { runId: string };
          await fixture.bridge!.stop(runId);
          await fixture.bridge!.waitForTerminal(runId);
          const unavailable = () => machineActions.execute('execution.run.action', roundRequestInput(), {
            ...buildActionExecutorContextForRpc({ actionId: 'execution.run.action', serverId: requester.serverId,
              callerAuthority: 'present_user', callerInputAuthorization: authorization, localActionContext: { surface: 'rpc', actionAutomationPort } }),
            executionRunTargetMachineId: requester.machineId,
          });
          expect(await runWithScmAccountScope('custodian', unavailable)).toMatchObject({ ok: false });
          const foreignAuthorization = { ...authorization, binding: { ...authorization.binding,
            accountId: 'custodian', custodianAccountId: 'custodian' } };
          expect(await machineActions.execute('execution.run.action', roundRequestInput(), {
            ...buildActionExecutorContextForRpc({ actionId: 'execution.run.action', serverId: requester.serverId,
              callerAuthority: 'present_user', callerInputAuthorization: foreignAuthorization,
              localActionContext: { surface: 'rpc', actionAutomationPort } }),
            executionRunTargetMachineId: requester.machineId,
          })).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
          expect(readNativeOfferedModel).toHaveBeenCalledTimes(3);
        }
        if (!sessionOwnerIngress) {
          currentRoles = {};
          roleAvailable = false;
          if (!machineIngress) {
            // A retry of the same press returns the Run that was already admitted.
            expect(await executeRound()).toMatchObject({ ok: true, result: { runId: response.result.runId } });
          }
          // A different round request must use the current Role.
          const admittedRuns = fixture.bridge!.listPublic().map(run => run.runId);
          expect(await executeRound('all_changes')).toMatchObject({ ok: false,
            ...(agentIngress ? {} : { errorCode: 'role_target_unavailable' }) });
          expect(fixture.bridge!.listPublic().map(run => run.runId)).toEqual(admittedRuns);
        }
      } finally {
        restoreTransport?.();
        actionAutomationPort.dispose();
        await forgeRuntime?.dispose();
        await custody?.dispose();
      }
    } });
  } finally {
    await rm(repository.rootPath, { recursive: true, force: true });
  }
});

it('refuses a shared Review round before reading the Session owner’s Preset vault', async () => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-preset-vault-' });
  const bobAccountId = 'guest-account';
  const bobToken = 'fixture-bob';
  const reviewId = 'c14fb2ec-5aa8-4744-998d-57500c3c0d0f';
  let vaultValue = 'fixture-alice-initial';
  const acquire = vi.fn(async () => ({ ok: true as const, value: vaultValue }));
  const vault = await createSecretSourceHostFixture({ runtime: { acquire } });
  let ownerRecords: ReviewRecordPortV1;
  const reviewComments = createReviewRunCommentService({ cwd: repository.rootPath,
    scope: { workspace: { machineId: 'admitted-machine', path: repository.rootPath } },
    reviewRecords: {
      start: input => ownerRecords.start(input),
      settle: input => ownerRecords.settle(input),
      linkExecutionRun: input => ownerRecords.linkExecutionRun(input),
    },
    execute: async () => { throw new Error('Unexpected comment publication'); },
  });
  const secretReferenceOverlay = { v: 1 as const, bindings: {
    PRESET_TOKEN: { ref: 'happier:shared-secret:v1:preset-vault', revision: 1 },
  } };
  try {
    await withAdmittedSessionRun({
      directOwner: true, sessionDirectory: repository.rootPath, reviewComments,
      runtimePluginIds: ['happier.scm.backend.git'],
      replayTranscript: { guestToken: bobToken, rows: [], observeRead() {} },
      sessionSavedSecrets: {
        sources: vault.host,
        resources: accountId => [{
          resourceId: 'preset-vault', ownerAccountId: accountId, relationship: 'owner', displayName: 'Preset field',
          kind: 'token', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
          storedContent: { t: 'plain', v: { v: 2, name: 'Preset field', kind: 'token',
            source: { kind: 'external', contribution: vault.contribution, account: 'alice-vault', reference: 'op://vault/item/field' },
          } },
        }],
      },
      registerArtifactHome(home, { accountId }) {
        const artifacts = registerPlainArtifactRoutes(home, accountId);
        const reviewPath = `/v1/artifacts/${reviewId}`;
        home.addHook('onRequest', async (request, reply) => {
          if (!request.url.startsWith('/v1/artifacts') || request.headers.authorization !== `Bearer ${bobToken}`) return;
          if (request.url === '/v1/artifacts/read') return;
          if (request.url !== reviewPath) return reply.code(403).send();
        });
        home.addHook('preSerialization', async (request, _reply, payload) => {
          if (request.url !== reviewPath) return payload;
          const row = artifacts.read(reviewId);
          if (!row) return payload;
          if (request.method === 'GET' && request.headers.authorization === `Bearer ${bobToken}`) {
            return { ...row, access: 'edit' };
          }
          // Home stores provenance for the new body revision, clearing it when omitted.
          if (request.method === 'POST' && payload && typeof payload === 'object'
            && 'success' in payload && payload.success === true
            && request.body && typeof request.body === 'object' && !('provenance' in request.body)) {
            delete row.provenance;
          }
          return payload;
        });
      },
      async run(fixture) {
        const sawVaultValue = () => [...fixture.nativeOpen.mock.calls, ...fixture.nativeDetachedOpen.mock.calls]
          .some(([request]) => request.launchEnvironment?.values.PRESET_TOKEN === vaultValue);
        const owner = fixture.requesterWorkAttributionV1;
        const sessionId = fixture.session.sessionId;
        const bridge = fixture.bridge!;
        const agentId = `${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}`;
        const backendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId });
        const role = resolveRoleSelectionV1({ roleId: 'reviewer' });
        if (!role.ok) throw new Error('Fixture reviewer is unavailable');
        const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
          createCredentialedAccountArtifactStore(fixture.credentials)));
        ownerRecords = {
          read: (...args) => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.read(...args)),
          start: input => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.start(input)),
          settle: input => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.settle(input)),
          linkExecutionRun: input => runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, () => records.linkExecutionRun(input)),
        };
        const { reviewRound } = await ownerRecords.start({ reviewId, title: 'Shared Review', subjectKind: 'repository',
          sourceKind: 'direct', reviewerIds: ['reviewer-1'], startedAt: 1 });
        const started = await fixture.start({ sessionId, intent: 'review', cwd: repository.rootPath,
          requesterWorkAttributionV1: owner, roleId: role.selection.roleId, resolvedRole: role.selection, secretReferenceOverlay,
          intentInput: { instructions: 'Inspect.', scope: 'repository',
            reviewers: [{ kind: 'engine', engineId: agentId }], reviewRound, reviewReviewerId: 'reviewer-1' } });
        await vi.waitFor(() => expect(sawVaultValue(), JSON.stringify(bridge.get(started.runId)?.error)).toBe(true));
        expect(acquire).toHaveBeenCalledTimes(1);
        await bridge.stop(started.runId);
        await bridge.waitForTerminal(started.runId);

        const bob = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-bob', binding: {
          accountId: bobAccountId, custodianAccountId: owner.accountId, authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain', serverIdentityId: 'srv_admitted_home', machineId: owner.machineId,
          installationId: owner.installationId, actionId: 'execution.run.action', requestId: 'bob-round',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: owner.machineId },
        } });
        const custody = await admitRequesterAccountActionContext({ authorization: bob, credentials: { token: bobToken, encryption: null },
          serverId: owner.serverId, serverIdentityId: 'srv_admitted_home', serverHttpBaseUrl: fixture.serverHttpBaseUrl, isCurrent: async () => true });
        if (!custody) throw new Error('Bob’s admitted Account context is unavailable');
        const actionAutomationPort = createActionAutomationPortV1({ accountId: bobAccountId,
          seed: async () => ({ v: 1, rows: [] }), settle: async () => {},
        });
        try {
          const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, localMachineId: owner.machineId,
            encryptionMode: 'plain', authorizeRequest: async () => ({ ok: true }) });
          const executor = createExecutionRunRpcActionExecutor({ manager: bridge, policy: resolveExecutionRunPolicy(),
            isExecutionRunsEnabled: () => true, context: { sessionId, cwd: repository.rootPath, serverId: owner.serverId,
              runtimeAccountId: owner.accountId,
              resolveAgentStartContext: async context => resolveCliAgentStartContextV1({ sessionId, machineId: owner.machineId,
                directory: repository.rootPath, metadata: {}, roles: { [role.selection.roleId]: role.selection },
                backendTarget, callerPermissionMode: context.callerPermissionMode ?? 'read-only',
                starterDepth: 0, turnDepth: 0, settings: null }),
            } });
          registerExecutionRunActionRpcHandlers(rpc, { executor, defaultSessionId: sessionId,
            machineId: owner.machineId, serverId: owner.serverId, runtimeAccountId: owner.accountId });
          const request = { runId: started.runId, actionId: 'review.new_round', input: { fresh: true } };
          vaultValue = 'fixture-alice-next-round';
          const bobRound = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, {
            rpcContext: { callerAuthority: 'present_user', callerInputAuthorization: custody.authorization },
            admissionResult: { ok: true },
            localActionContext: { surface: 'rpc', actionAutomationPort },
          });
          expect({ response: bobRound, vaultReads: acquire.mock.calls.length }, JSON.stringify(bobRound)).toMatchObject({
            vaultReads: 1,
            response: { ok: false, errorCode: 'provider_secret_unavailable' },
          });
          const ownerRound = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, {
            verifiedPeerAuthority: 'present_user',
            admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } },
          });
          const admitted = ExecutionRunActionResponseSchema.parse(ownerRound);
          if (!admitted.ok || !admitted.result || typeof admitted.result !== 'object'
            || !('runId' in admitted.result) || typeof admitted.result.runId !== 'string') {
            throw new Error(`The owner’s round did not return a Run: ${JSON.stringify(ownerRound)}`);
          }
          const { runId } = admitted.result;
          await vi.waitFor(() => expect(sawVaultValue(), JSON.stringify(bridge.get(runId)?.error)).toBe(true));
          expect(acquire).toHaveBeenCalledTimes(2);
          await bridge.stop(runId);
          await bridge.waitForTerminal(runId);
        } finally {
          actionAutomationPort.dispose();
          await custody.dispose();
        }
      },
    });
  } finally {
    await vault.dispose();
    await rm(repository.rootPath, { recursive: true, force: true });
  }
});

// Only installed-plugin publication and the native Agent are external fixtures.
// The registry, bridge, sealed recovery, profile scope and comparison owners stay real.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

it.each([
  { ambientAccountId: undefined, detachedWorkflow: false },
  { ambientAccountId: 'custodian', detachedWorkflow: false },
  { ambientAccountId: undefined, detachedWorkflow: true },
])('prepares a captured Review as its requester (ambient Account $ambientAccountId, detached Workflow $detachedWorkflow)', async ({ ambientAccountId, detachedWorkflow }) => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-account-' });
  await withAdmittedSessionRun({ directOwner: true, sessionDirectory: repository.rootPath, run: async fixture => {
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
      executableDefinition: registration.runtime!, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
    })]);
    const requester = fixture.requesterWorkAttributionV1;
    let comparisonId: string | undefined;
    try {
      await writeFile(join(repository.rootPath, repository.trackedPath), 'A captured change for the reviewer.\n');
      const captured = await runWithScmAccountScope(requester.accountId, () => captureScmComparison({
        cwd: repository.rootPath, sessionId: fixture.session.sessionId, source: { kind: 'workingTree' }, registry,
      }));
      comparisonId = captured.comparison.id;
      const role = resolveRoleSelectionV1({ roleId: 'reviewer' });
      if (!role.ok) throw new Error('Fixture reviewer role is unavailable');
      const start = () => fixture.start({ intent: 'review', cwd: repository.rootPath,
        ...(detachedWorkflow ? { sessionId: null, workflowRunId: 'owner-workflow',
          workflowOriginSessionId: fixture.session.sessionId } : {}),
        requesterWorkAttributionV1: requester, intentInput: { comparisonId }, resolvedRole: role.selection });
      const started = await (ambientAccountId ? runWithScmAccountScope(ambientAccountId, start) : start());
      expect(started.runId).toEqual(expect.any(String));
      expect(fixture.bridge!.get(started.runId)).toMatchObject({ requesterWorkAttributionV1: requester,
        ...(detachedWorkflow ? { sessionId: null, originWorkflowRunId: 'owner-workflow',
          workflowOriginSessionId: fixture.session.sessionId } : {}),
        intentInput: { comparisonId, comparison: { id: comparisonId } } });
      const saved = await runWithScmAccountScope(requester.accountId, () => readCapturedScmComparison({
        cwd: repository.rootPath, sessionId: fixture.session.sessionId, comparisonId: captured.comparison.id }));
      expect(saved.comparison.id).toBe(comparisonId);
      // Preparation is the contract here; the composed gate owns native launch.
      await fixture.bridge!.stop(started.runId);
      await fixture.bridge!.waitForTerminal(started.runId);
    } finally {
      if (comparisonId) await runWithScmAccountScope(requester.accountId, () => hostScmComparisonShelf.remove({
        comparisonId: comparisonId!, sessionId: fixture.session.sessionId }));
      await rm(repository.rootPath, { recursive: true, force: true });
    }
  } });
});

it('requires retained requester custody for detached Workflow origin evidence', () => {
  const directory = '/fixture';
  const workflowOriginSessionId = 'origin';
  const requesterWorkAttributionV1 = { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' };
  const readStorage = () => resolveScmAccountStorageDirectory(directory);

  runWithScmAccountScope('custodian', () => {
    expect(() => runWithScmExecutionRunAccountScope({ workflowOriginSessionId }, readStorage))
      .toThrow(expect.objectContaining({ code: 'DIFF_UNAVAILABLE' }));
    expect(runWithScmExecutionRunAccountScope({ workflowOriginSessionId, requesterWorkAttributionV1 }, readStorage))
      .toBe(resolveScmAccountStorageDirectory(directory, requesterWorkAttributionV1.accountId));
  });
});

it('restores member evidence and requester publication authority after sealed Run recovery', async () => {
  await withAdmittedSessionRun({ resume: true, agentNativeHome: true, run: async fixture => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-member-resume-' });
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
      executableDefinition: registration.runtime!, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
    })]);
    const requester = { serverId: 'home', accountId: 'member-recovery-requester', machineId: 'machine', installationId: 'installation' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fresh-admitted-resume', binding: {
      serverIdentityId: 'home', accountId: requester.accountId, custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: requester.machineId, installationId: requester.installationId,
      actionId: 'execution.run.ensure', requestId: 'resume-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: requester.machineId },
    } });
    const nativeBoundary = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(nativeBoundary.open);
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.admittedRuntime.registry });
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({ resolveAgentIdentity: () => fixture.agentIdentity });
    const backendId = `${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}`;
    const backendTarget = { kind: 'builtInAgent' as const, agentId: backendId };
    const bridge = new ExecutionRunHostBridge({ parentProvider: backendId as never, cwd: repository.rootPath,
      sendAcp: async () => {}, resolveExecutionRunProfileCatalog: async () => ({ engineRegistry, profileCatalog }),
      sessionInteractionHost: { session: fixture.session, machineId: requester.machineId,
        permissionHandler: new ProviderEnforcedPermissionHandler(fixture.session, { logPrefix: '[member recovery]' }) },
    });
    let comparisonId: string | undefined;
    try {
      const captured = await runWithScmAccountScope(requester.accountId, () => captureScmComparison({
        cwd: repository.rootPath, sessionId: fixture.session.sessionId, source: { kind: 'workingTree' }, registry,
      }));
      comparisonId = captured.comparison.id;
      const intentInput = { cwd: repository.rootPath, source: captured.comparison.source,
        sourceKey: comparisonId, comparison: captured.comparison, metadata: captured.metadata, outputs: ['summary'] };
      const saved = await runWithScmAccountScope(requester.accountId, () => scmDiffSummaryResultStore.create({
        cwd: repository.rootPath, sessionId: fixture.session.sessionId, output: buildPendingScmDiffSummaryOutput(intentInput),
      }));
      const run: ExecutionRunState = { runId: 'recovered-member-run', callId: 'call', sidechainId: 'sidechain', depth: 0,
        sessionId: fixture.session.sessionId, intent: 'scm_diff_summary', backendId, backendTarget,
        instructions: 'Continue the saved comparison', intentInput: { ...intentInput, resultId: saved.resultId },
        requesterWorkAttributionV1: requester, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
        launch: { cwd: repository.rootPath }, resumeHandle: { kind: 'provider_session.v1',
          backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: 'registry-native-session' } };
      await retainExecutionRunState(run);
      await bridge.recoverRetainedRuns();
      const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: 'home',
        requester: { ...requester, accountId: 'folder-member' } };
      const memberIdentity = { ...deriveAgentIsolationMemberIdentity(requesterIdentity),
        workspaceRoot: repository.rootPath, agentUid: process.getuid?.() ?? 1000, agentGid: process.getgid?.() ?? 1000 };
      // This OS launch capability is unavailable. Restored member reads must
      // visibly refuse; using daemon filesystem authority would incorrectly succeed.
      const native: ExecutionRunNativeOperation = { requesterIdentity, homeServerIdentityId: requesterIdentity.homeServerIdentityId,
        memberIdentity, workingDirectory: repository.rootPath,
        signal: new AbortController().signal, materialTarget: { runtimeHome: join(fixture.directory, 'operation'), memberIdentity },
        agentIsolation: { requesterIdentity, read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' },
          workspaceRoots: [repository.rootPath], memberIdentity }) }, async dispose() {} };
      expect(await bridge.ensure(run.runId, { resume: true, projectLaunchContext: {
        ingress: { callerInputAuthorization: authorization }, isCurrent: () => true,
        resolveRuntime: async () => null, prepareNativeOperation: async () => native,
      } })).toMatchObject({ ok: true });
      const recovered = bridge.get(run.runId);
      if (!recovered) throw new Error('Recovered Run is missing');
      const profileStart = buildExecutionRunProfileStartParams(recovered);
      // Same lifecycle binder used by completion hooks. The actual saved shelf
      // remains requester-owned, while captured evidence must use the member port.
      await expect(runWithScmAccountScope('custodian', () => runWithScmExecutionRunAccountScope(profileStart,
        () => readCapturedScmComparison({ cwd: repository.rootPath, sessionId: fixture.session.sessionId,
          comparisonId: captured.comparison.id, source: captured.comparison.source })))).rejects.toMatchObject({
        data: { code: 'agent_isolation_unavailable' },
      });
      const publication = await runWithScmAccountScope('custodian', () => runWithScmExecutionRunAccountScope(profileStart,
        async () => ({ authorization: readScmExecutionAuthorization()?.token,
          result: await scmDiffSummaryResultStore.read({ cwd: repository.rootPath,
            sessionId: fixture.session.sessionId, resultId: saved.resultId }) })));
      expect(publication).toMatchObject({ authorization: authorization.token, result: { success: true } });
    } finally {
      await bridge.dispose();
      if (comparisonId) await runWithScmAccountScope(requester.accountId, () => hostScmComparisonShelf.remove({
        comparisonId: comparisonId!, sessionId: fixture.session.sessionId }));
      await rm(resolveScmAccountStorageDirectory(join(configuration.activeServerDir, 'runtime', 'scm', 'results'), requester.accountId),
        { recursive: true, force: true });
      await rm(repository.rootPath, { recursive: true, force: true });
    }
  } });
});
