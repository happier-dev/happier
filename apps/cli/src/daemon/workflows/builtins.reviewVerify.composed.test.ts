import { agentTarget, engine, otherEngine, workspace, builtin, engineReviewers, harness, openNativeReviewTools } from './builtins.composed.testkit';
import { buildImplementReviewFindingsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/implementReviewFindings';
import { readReviewFindingChecksV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { createSessionMediaScreenshotWriter } from '@/daemon/browser/context/cdp/screenshotMedia';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import axios from 'axios';
import { encodeBase64, encryptLegacy, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { AccountSettingsSchema, ActionIdSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, buildBackendTargetKeyV2, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, type ActionExecutorContext, ActionsSettingsV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { readSessionInputCausalPermissionAuthorityV1, SessionInputRequestV2Schema, settleSessionInputRequestV2, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentActionOutputSchemasV1, ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { openStoredReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1, type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunConversationRuntimeV1, AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { openFiniteConversationFixture } from '../../../../../packages/plugin-sdk/src/testing/finiteConversationFixture.js';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as daemonControlClient from '@/daemon/controlClient';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SessionMcpLocalContextSchema } from '@/mcp/runtime/sessionMcpLocalContext';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { readReviewFindingFixCheckV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { createWorkflowMaterializationHostV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { REVIEW_ARTIFACT_KIND_V1, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([
    { name: 'plain guest', mode: 'plain' as const, custodian: 'installed-account', approvalProfileId: undefined },
    { name: 'encrypted owner', mode: 'e2ee' as const, custodian: 'team-reviewer', approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
    { name: 'encrypted guest', mode: 'e2ee' as const, custodian: 'installed-account', approvalProfileId: undefined },
  ])('reopens both Team verifier Run verdicts and applies the finding only after the person accepts it ($name)', ({ mode, custodian, approvalProfileId }) =>
    withConfiguredDaemonTestHome({ prefix: 'team-review-verifier-', machineId: 'machine' }, async ({ homeDir }) => {
      const requester = mode === 'e2ee' && custodian === 'installed-account' ? 'encrypted-guest' : 'team-reviewer';
      const workflowRunId = '00000000-0000-4000-8000-000000000a11';
      const { installationId } = await readOrCreateInstallationIdentity();
      const machineAdmission = { actorAccountId: requester, custodianAccountId: custodian,
        machineId: 'machine', installationId, role: 'manage' as const, encryptionMode: mode };
      const findingIds = ['finding', 'another-finding', 'third-finding'];
      const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
      const screenshotWriter = createSessionMediaScreenshotWriter({
        workingDirectory: homeDir,
        pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
        resolveTarget: () => ({ sessionId: 'checker-session', messageLocalId: 'ledger-reload' }),
      });
      const captured = await screenshotWriter.write({
        browserSessionId: 'checker-session', viewId: 'ledger', navigationGeneration: 1, pngBase64,
      });
      if (!captured.ok) throw new Error('Expected the checker screenshot to persist');
      const tried = { kind: 'tried', evidence: { kind: 'test', testResultRef: 'ledger-reload', status: 'failed',
        summary: 'Reloaded the filtered Ledger view.', expected: 'The saved Open filter stays active.',
        observed: 'All invoice statuses appeared.', picture: captured.media } };
      const defaultActions = ActionsSettingsV1Schema.parse({ v: 1 });
      const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
      const secret = new Uint8Array(32).fill(19);
      const requesterCredentials: StoredCredentials = { token: tokenFor(requester), encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null };
      const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: requesterCredentials, mode });
      const encode = (value: unknown) => resource.mode === 'e2ee'
        ? encodeBase64(encryptWithDataKey(value, resource.dataKey))
        : encodePlainArtifactStoredContent(value);
      const executorFor = () => {
        return createCliActionExecutor({ token: requesterCredentials.token, credentials: requesterCredentials, sessionId: '', mode, ctx: null,
          serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: { getActionsSettings: () => defaultActions } });
      };
      const installedCredentials = custodian === requester ? requesterCredentials : { token: tokenFor(custodian), encryption: null };
      const installedExecutor = createCliActionExecutorFromCredentials({
        credentials: installedCredentials, readCredentials: async () => installedCredentials,
        serverId: 'home', serverIdentityId: 'srv_home', serverApiUrl: 'https://home.example.test',
        machineId: 'machine', pluginActionExecutionOwner: 'current_process',
      });
      const workspaceFile = join(homeDir, 'review.ts');
      await writeFile(workspaceFile, 'const reviewed = true;');
      const findings = new Map<string, StoredReviewCommentV1>();
      const proposedFindings = new Map<string, StoredReviewCommentV1['structural']>();
      let reviewId: string | undefined;
      const unexpectedWrites: string[] = [];
      let admittedVerifierWorkflowRunId: string | undefined;
      let nativeFailure: unknown;
      const verifierRunIds: string[] = [];
      const signedActors: unknown[] = [];
      const firstVerdict = Promise.withResolvers<void>();
      const authorize = (header: unknown) => expect(header).toBe(`Bearer ${tokenFor(requester)}`);
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        authorize(config?.headers?.Authorization);
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: requester } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode, version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (url.endsWith('/v2/account/settings')) {
          const settings = AccountSettingsSchema.parse({ actionsSettingsV1: defaultActions });
          return { status: 200, data: { version: 1, content: mode === 'plain' ? { t: 'plain', v: settings }
            : { t: 'encrypted', c: encodeBase64(encryptLegacy(settings, secret)) } } };
        }
        if (approvalProfileId && url.endsWith(`/v1/artifacts/${encodeURIComponent(approvalProfileId)}`)) {
          return { status: 404, data: { error: 'Artifact not found' } };
        }
        if (reviewId && url.endsWith(`/v1/artifacts/${reviewId}`)) {
          const review = await h.readReview(reviewId);
          expect(review?.reviewId).toBe(reviewId);
          return { status: 200, data: { id: reviewId, ownerAccountId: requester, access: 'owner', publicAudience: 'none',
            encryptionMode: mode, dataEncryptionKey: resource.mode === 'e2ee' ? resource.dataEncryptionKey : ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1,
            header: encode({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: review!.title }),
            body: encode({ body: JSON.stringify({ v: 1, rounds: review!.rounds }) }),
            seq: 1, createdAt: 1, updatedAt: 1 } };
        }
        expect(url).toBe('https://home.example.test/v1/reviews/comments');
        return { status: 200, data: { items: [...findings.values()], cursor: null } };
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        authorize(config?.headers?.Authorization);
        const path = new URL(url).pathname;
        const signedHeader = config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
        const principal = signedHeader ? ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
          Buffer.from(String(signedHeader), 'base64url').toString('utf8'),
        )) : undefined;
        if (principal) {
          expect(principal).toMatchObject({ actor: { kind: 'workflow', runId: admittedVerifierWorkflowRunId },
            proof: { machineId: 'machine', installationId, method: 'POST', path } });
          if (path.endsWith('/prepare')) signedActors.push(principal.actor);
        }
        const actor = principal?.actor ?? { kind: 'user' as const, userId: requester };
        if (path === '/v1/reviews/comments/mutations/prepare') {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          if (request.mutation.actionId !== 'reviews.comments.setDisposition' && request.mutation.actionId !== 'reviews.comments.transition') {
            throw new Error('Unexpected Review Comment mutation preparation');
          }
          expect(JSON.stringify(request)).not.toMatch(/(?:confirm|dismiss) evidence for/);
          const { structural, sensitiveEnvelope } = findings.get(request.mutation.input.commentId)!;
          expect(request.mutation).toMatchObject({
            actionId: principal ? 'reviews.comments.setDisposition' : 'reviews.comments.transition',
            input: { reviewId: structural.reviewId, expectedServerRevision: structural.serverRevision },
          });
          const { records, failed } = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: requester,
            actor, current: [structural], runtime: { now: () => structural.serverRevision + 1, createId: (prefix) => `${prefix}-1` } });
          const previous = { structural, source: { v: 1, layout: 'canonical_v1', envelope: sensitiveEnvelope } };
          const receipt = `receipt-${structural.id}-${structural.serverRevision}`;
          if (records[0]) proposedFindings.set(receipt, records[0].structural);
          return { status: 200, data: { v: 1, request, receipt,
            records: records.map(record => ({ ...record, previous })), replayed: false, failed } };
        }
        if (path !== '/v1/reviews/comments/mutations/commit') {
          unexpectedWrites.push(path);
          throw new Error(`Unexpected Home write during Double-check: ${path}`);
        }
        const { receipt, records } = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        const structural = proposedFindings.get(receipt);
        expect(structural?.id).toBe(records[0]?.commentId);
        const sensitiveEnvelope = records[0]!.sensitiveEnvelope;
        expect(sensitiveEnvelope.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
        if (mode === 'e2ee') expect(JSON.stringify(body)).not.toMatch(/(?:confirm|dismiss) evidence for/);
        const finding = { v: 1 as const, structural: structural!, sensitiveEnvelope };
        findings.set(finding.structural.id, finding);
        return { status: 200, data: { v: 1, comments: [finding], replayed: false, failed: [] } };
      });
      onTestFinished(() => { get.mockRestore(); post.mockRestore(); });

      const h = harness({ machineAdmission, reviewCounts: { total: findingIds.length, needsDecision: findingIds.length },
        observeNativeStart: (_sessionId, request, options, runId) => (async () => {
          if (request.intent !== 'review') return;
          const operand = request.intentInput as { reviewRound: unknown; reviewReviewerId: string };
          const binding = ReviewRoundBindingV1Schema.parse(operand.reviewRound);
          reviewId = binding.reviewId;
          const review = await h.readReview(binding.reviewId);
          admittedVerifierWorkflowRunId = review?.rounds[0]?.runs.find(run => run.kind === 'workflow')?.runId;
          expect(admittedVerifierWorkflowRunId).toBeTruthy();
          if (operand.reviewReviewerId === 'step-1-reviewer-1') {
            findingIds.forEach((id, index) => {
              const comment = ReviewCommentV1Schema.parse({ v: 1, id, accountId: requester, reviewId: binding.reviewId,
                findingId: id, findingIdentity: String(index + 1).repeat(64), body: `Potential defect ${index + 1}`, bodyVersion: 1, edits: [],
                anchor: { kind: 'file', filePath: `file-${index + 1}.ts` }, snapshot: { kind: 'none', capturedAt: 1 },
                author: { kind: 'workflow', runId: workflowRunId }, state: 'open', flags: {}, dispositions: {},
                threadId: id, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
              const { structural, sensitive } = splitReviewCommentV1(comment);
              const plainEnvelope = sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' });
              if (plainEnvelope.t !== 'plain') throw new Error('Expected logical finding content');
              findings.set(id, { v: 1, structural, sensitiveEnvelope: mode === 'e2ee'
                ? { t: 'encrypted', c: encode(plainEnvelope.v) } : plainEnvelope });
            });
            return;
          }
          const first = operand.reviewReviewerId === 'step-2-reviewer-1';
          verifierRunIds[first ? 0 : 1] = runId;
          // The second verifier reads the first verifier's committed revision, exactly
          // as an agent retrying a concurrent finding update must do.
          if (!first) await firstVerdict.promise;
          expect(request.permissionMode).toBe('read_only');
          const permissionHandler = createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: 'codex',
            reviewVerification: options?.reviewVerification });
          const write = await permissionHandler.handleToolCall('workspace-write', 'Write', { file_path: workspaceFile },
            { origin: 'host_acp_fs_write' });
          if (write?.decision === 'approved') await writeFile(workspaceFile, 'Unexpected workspace change');
          expect(write).toMatchObject({ decision: 'denied' });
          const context = options?.runtimeAccountContext;
          expect(context?.machineAdmission).toEqual(machineAdmission);
          if (!context?.machineAdmission || !context.verifyMachineAdmissionCurrent) throw new Error('Requester admission is missing');
          bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());
          const attribution = { accountId: requester, serverId: 'home', machineId: 'machine', installationId };
          // The guest's Workflow start brings the one Review's key with its Run key.
          const launchCredentials = custodian !== requester && resource.mode === 'e2ee'
            ? bindHeldWorkflowRun({ token: tokenFor(requester), encryption: null }, { runId: workflowRunId, birth: {
              runDataKey: encodeBase64(new Uint8Array(32).fill(20)), dataEncryptionKey: 'wrapped-workflow-key',
              launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
              reviewKey: { discussionId: binding.reviewId, reviewDataKey: encodeBase64(resource.dataKey), dataEncryptionKey: resource.dataEncryptionKey },
            } }) : requesterCredentials;
          const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: launchCredentials,
            attribution, machineAdmission: context.machineAdmission, verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent,
            ...(launchCredentials.heldWorkflowRun ? { actionChoices: projectRequesterActionChoicesV1(defaultActions, 1) } : {}),
            boundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', happyHomeDir: homeDir,
              getObservedServerIdentityId: () => 'srv_home' } });
          if (!prepared) throw new Error('Workflow requester bootstrap is missing');
          onTestFinished(prepared.cleanupOnFailure);
          const nativeTools = (actorAccountId: string, admittedInstallationId = installationId) => openNativeReviewTools({
            context, requester: prepared.admitted, installedExecutor, directory: homeDir, runId,
            actorAccountId, installationId: admittedInstallationId, reviewVerification: options?.reviewVerification, approvalProfileId,
          });
          const ingress = await nativeTools(requester);
          const verdict = first ? 'confirm' : 'dismiss';
          const decisionFor = (commentId: string) => ({
            reviewId: binding.reviewId, commentId, expectedServerRevision: findings.get(commentId)!.structural.serverRevision,
            disposition: first ? 'suggest_fix' : 'suggest_ignore', reason: `${verdict} evidence for ${commentId}`,
            ...(first && commentId === findingIds[0] ? { check: tried } : {}),
            ...(first && commentId === findingIds[1] ? { check: { kind: 'read' } } : {}),
            clientMutationId: `verdict-${runId}-${commentId}`,
          });
          for (const id of findingIds) {
            const decision = decisionFor(id);
            const saved = await ingress('reviews.comments.setDisposition', decision);
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { comment: {
              id, state: 'open', serverRevision: decision.expectedServerRevision + 1,
            } } });
          }
          if (first) {
            const decision = decisionFor('finding');
            const writesBeforeRefusals = post.mock.calls.length;
            const foreign = await nativeTools('installed-account');
            const unassignedInstallation = await nativeTools(requester, '00000000-0000-4000-8000-000000000a12');
            await expect(foreign('reviews.comments.setDisposition', decision))
              .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
            await expect(unassignedInstallation('reviews.comments.setDisposition', decision))
              .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
            await expect(ingress('reviews.comments.setDisposition', { ...decision, reviewId: 'foreign-review' }))
              .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            await expect(ingress('reviews.comments.transition', {
              reviewId: binding.reviewId, commentId: 'finding', expectedState: 'open', toState: 'dismissed',
              expectedServerRevision: decision.expectedServerRevision, reason: 'Verifier may only suggest', clientMutationId: 'refused-dismissal',
            })).resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            const { reason: _reason, ...ordinaryDecision } = decision;
            await expect(ingress('reviews.comments.setDisposition', { ...ordinaryDecision, disposition: 'blocking' }))
              .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            expect(post).toHaveBeenCalledTimes(writesBeforeRefusals);
          }
          if (first) firstVerdict.resolve();
        })().catch((error: unknown) => {
          nativeFailure ??= error;
          firstVerdict.resolve();
          throw error;
        }) });
      const reviewers = engineReviewers([engine]);
      const outcome = await h.run(builtin('review-and-converge'), { reviewers, steps: [
        { kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers: engineReviewers([engine, otherEngine]), instructions: 'Verify persisted findings' },
      ] }, true, workflowRunId);
      if (nativeFailure) throw nativeFailure;
      expect(outcome.state).toBe('succeeded');
      expect(reviewId).toBeTruthy();
      expect(unexpectedWrites, 'Verdicts create no approval Artifact or Inbox write').toEqual([]);
      expect(h.notifications).toEqual([]);
      expect(verifierRunIds).toHaveLength(2);
      expect(new Set(verifierRunIds).size).toBe(2);
      const persistedRound = (await h.readReview(reviewId!))?.rounds[0];
      expect(persistedRound?.reviewerOutcomes?.filter(item => item.reviewerId.startsWith('step-2-')).map(item => item.runId))
        .toEqual(verifierRunIds);

      const reopened = executorFor();
      const person = { surface: 'cli', authority: 'present_user' } as const;
      const readAgain = async (viewer: ReturnType<typeof executorFor>) => {
        const response = await viewer.execute('reviews.comments.list', { reviewId, includeHistory: true }, person);
        if (!response.ok) throw new Error(response.error);
        return ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(response.result).items;
      };
      const reread = await readAgain(reopened);
      expect(reread.map(comment => comment.id)).toEqual(findingIds);
      const checks = reread.map(readReviewFindingChecksV1);
      const checker = { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[0] };
      expect(checks).toEqual([
        [expect.objectContaining({ by: checker, roundOrdinal: persistedRound?.ordinal, check: tried })],
        [expect.objectContaining({ by: checker, roundOrdinal: persistedRound?.ordinal, check: { kind: 'read' } })],
        [],
      ]);
      const reopenedCheck = checks[0]?.[0]?.check;
      const reopenedPicture = reopenedCheck?.kind === 'tried' && reopenedCheck.evidence.kind === 'test'
        ? reopenedCheck.evidence.picture?.file : undefined;
      if (!reopenedPicture) throw new Error('Expected to reopen the checker screenshot');
      expect(await readFile(join(homeDir, reopenedPicture.path))).toEqual(Buffer.from(pngBase64, 'base64'));
      for (const saved of reread) {
        const firstKey = `workflow:${admittedVerifierWorkflowRunId}:executionRun:${verifierRunIds[0]}`;
        const secondKey = `workflow:${admittedVerifierWorkflowRunId}:executionRun:${verifierRunIds[1]}`;
        expect(saved).toMatchObject({ state: 'open', serverRevision: 3,
          dispositions: { [firstKey]: 'suggest_fix', [secondKey]: 'suggest_ignore' },
          dispositionNotes: {
            [firstKey]: { reason: `confirm evidence for ${saved.id}`, at: 2,
              by: { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[0] } },
            [secondKey]: { reason: `dismiss evidence for ${saved.id}`, at: 3,
              by: { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[1] } },
          },
        });
        expect(saved.reviewTriageStatus).toBeUndefined();
      }
      expect(signedActors).toEqual(verifierRunIds.flatMap(executionRunId => findingIds.map(() => ({
        kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId,
      }))));
      const fix = { reviewId, destination: 'prompt' };
      await expect(reopened.execute('review.apply', fix, person)).resolves.toMatchObject({
        ok: true, result: { status: 'unchanged', commentIds: [] },
      });
      await expect(reopened.execute('reviews.comments.transition', {
        reviewId, commentId: 'finding', expectedState: 'open', toState: 'open',
        expectedServerRevision: 3, reviewTriageStatus: 'accept', clientMutationId: 'person-accepts',
      }, person)).resolves.toMatchObject({ ok: true, result: { comment: { state: 'open', reviewTriageStatus: 'accept' } } });
      await expect(reopened.execute('review.apply', fix, person)).resolves.toMatchObject({
        ok: true, result: { status: 'prepared', commentIds: ['finding'] },
      });
      const afterDecision = await readAgain(executorFor());
      expect(afterDecision.find(comment => comment.id === 'finding')).toMatchObject({
        state: 'open', reviewTriageStatus: 'accept', dispositions: reread[0]!.dispositions, dispositionNotes: reread[0]!.dispositionNotes,
        transitions: [expect.objectContaining({ transitionedBy: { kind: 'user', userId: requester }, reviewTriageStatus: 'accept' })],
      });
      expect(afterDecision.filter(comment => comment.reviewTriageStatus === 'accept').map(comment => comment.id)).toEqual(['finding']);
      expect(await readFile(workspaceFile, 'utf8')).toBe('const reviewed = true;');
    }));
  it.each([
    { checker: 'configured ACP', builtIn: true, declaresDenial: false },
    { checker: 'Codex', builtIn: true, declaresDenial: true },
    { checker: 'configured ACP', builtIn: false, declaresDenial: false },
    { checker: 'Codex', builtIn: false, declaresDenial: true },
    { checker: 'unknown capability', builtIn: false, declaresDenial: undefined },
    { checker: 'configured ACP with a nested input enabling the step', builtIn: false, declaresDenial: false, enabled: true },
    { checker: 'configured ACP with a nested input disabling the step', builtIn: false, declaresDenial: false, enabled: false },
    { checker: 'configured ACP explicitly testing the disabled step', builtIn: false, declaresDenial: false, enabled: false, testStep: 'check' },
    { checker: 'configured ACP testing another step', builtIn: false, declaresDenial: false, enabled: false, testStep: 'other' },
  ])('checks $checker at Start for a detached read-only step (built-in: $builtIn)', async ({ builtIn, declaresDenial, enabled, testStep }) => {
    const acpIdentity = { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' };
    const customAgent = { kind: 'agent' as const, identity: acpIdentity, definitionId: 'custom-checker' };
    const selected = declaresDenial === false ? customAgent : agentTarget;
    let codexDeclaresDenial = declaresDenial;
    const project = { machineId: workspace.machineId, directory: workspace.directory };
    const host = createWorkflowMaterializationHostV1({
      serverId: 'home',
      readAuthorizedSession: async () => null,
      isHomeEquivalent: () => false,
      readRoleSelection: async () => ({}),
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      readHostActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: customAgent.definitionId, name: customAgent.definitionId, title: 'Custom checker',
        launch: { kind: 'command', command: 'custom-checker' }, createdAt: 0, updatedAt: 0,
      }] }) },
      callMachineAction: async ({ method, machineId }) => {
        expect(machineId).toBe(project.machineId);
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          const sessionCapabilities = { open: ['create'], delivery: ['newTurn'], cancel: true, executionRunContext: { versions: [1] } };
          const codexId = 'happier.agent.codex/codex';
          const acpId = 'happier.agent.custom-acp/custom-acp';
          return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {}, familiesById: {}, agentsById: {
            [codexId]: { id: codexId, title: 'Codex', identity: agentTarget.identity, catalogAgentId: 'codex',
              ...(codexDeclaresDenial === undefined ? {} : { capabilities: { sessions: { ...sessionCapabilities,
                ...(codexDeclaresDenial ? { workspaceWrites: 'deny' } : {}) } } }) },
            [acpId]: { id: acpId, title: 'Custom ACP', identity: acpIdentity, capabilities: { sessions: sessionCapabilities } },
          } } };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) {
          return { protocolVersion: 1, results: {
            'cli.happier.agent.codex/codex': { ok: true, data: { installed: true, version: null, latestVersion: null,
              update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
              dependencies: [] } },
            'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true },
              backends: { codex: { available: true } } } },
          } };
        }
        throw new Error(`Unexpected Machine request: ${method}`);
      },
    });
    const h = harness({ machineMaterialization: host });
    const participant = (target: typeof selected) => ({ kind: 'model', launch: { agentTarget: target,
      executionTarget: { serverId: 'home', machineId: project.machineId }, directory: { kind: 'path', path: project.directory } } });
    const definition = builtIn
      ? buildImplementReviewFindingsWorkflowV1({ reviewId: 'review', groups: [['finding']], checkFix: true })
      : WorkflowDefinitionV1Schema.parse({
        version: 1, defaults: { agentTarget: selected },
        inputs: enabled === undefined ? [] : [{ name: 'options', valueType: 'json', required: true }],
        blocks: [{
          kind: 'step', id: 'check', document: { text: 'Read the files', references: [], attachments: [] },
          execution: { executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' }, result: { kind: 'text' },
          ...(enabled === undefined ? {} : { onlyWhen: {
            kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'options', path: ['check'] },
            right: { kind: 'literal', value: true },
          } }),
        }, ...(testStep === 'other' ? [{
          kind: 'step', id: 'other', document: { text: 'Ask Codex', references: [], attachments: [] },
          execution: { agentTarget, executionTarget: { kind: 'detached_run' } }, result: { kind: 'text' },
        }] : [])],
      });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } } as const;
    const runId = '00000000-0000-4000-8000-000000000a12';
    const start = await h.executeAction('workflow.run.start', { runId, source: { kind: 'inline', definition,
      ...(testStep ? { testStep: { fromOccurrencePath: { blockId: testStep, scope: [] } } } : {}) },
      inputs: builtIn ? { implementer: participant(agentTarget), checker: participant(selected) }
        : enabled === undefined ? {} : { options: { check: enabled } } }, context);
    if (declaresDenial === false && (testStep === 'check' || enabled !== false)) {
      expect(start, JSON.stringify(start)).toMatchObject({ ok: false, effectAttempted: false,
        errorCode: 'role_policy_unenforceable', error: 'This Agent can’t be limited to reading files. Choose another Agent.',
        details: { blockId: 'check', ...(builtIn ? { field: 'checker' } : {}) } });
      expect(() => h.openRetainedSnapshot(runId)).toThrow('Missing admitted Workflow');
      expect(h.sessionInputs).toEqual([]);
      expect(h.launches).toEqual([]);
      expect(h.events).toEqual([]);
      return;
    }
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === 'check')?.selection).toMatchObject({
      agentTarget: selected, permissionMode: 'read-only',
    });
    if (!builtIn && declaresDenial === true) {
      codexDeclaresDenial = false;
      const nextRunId = '00000000-0000-4000-8000-000000000a13';
      const repeat = await h.executeAction('workflow.run.start', { runId: nextRunId,
        source: { kind: 'inline', definition, replay: { runId } } }, context);
      expect(repeat, JSON.stringify(repeat)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(h.openRetainedSnapshot(nextRunId).materializedLeaves).toEqual(snapshot.materializedLeaves);
    }
  });

  it.each([
    { name: 'Machine custodian checks a commit', custodianAccountId: 'account', workingTree: false, selfCheck: false },
    { name: 'guest requester checks a worktree edit without a new HEAD', custodianAccountId: 'installed-account', workingTree: true, selfCheck: false },
    { name: 'the authenticated fixer cannot confirm their own work', custodianAccountId: 'account', workingTree: false, selfCheck: true },
    { name: 'captured worktree is pruned before the checker can open it', custodianAccountId: 'account', workingTree: true, selfCheck: false, pruned: true },
  ])('checks the resolved finding and reopens it when an Agent Session starts the implementation Workflow ($name)', async ({ custodianAccountId, workingTree, selfCheck, pruned }) => {
      const requester = 'account';
      const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
      const requesterCredentials: StoredCredentials = { token: tokenFor(requester), encryption: null };
      const installedCredentials = { token: tokenFor(custodianAccountId), encryption: null };
      const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1 });
      const authorize = (header: unknown) => expect(header).toBe(`Bearer ${requesterCredentials.token}`);
      const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
      socket.io.mockImplementation(io);
      onTestFinished(() => { socket.io.mockReset(); });
      const home = await createProjectSessionRuntimeFixture({
        accountId: requester, credentials: requesterCredentials, serverId: 'home', serverUrl: 'https://home.example.test',
        homeServerIdentityId: 'srv_home', accountSettings: AccountSettingsSchema.parse({ actionsSettingsV1: actionsSettings }),
        machineAccess: { custodianAccountId, role: 'manage' }, additionalAccountCredentials: [installedCredentials],
        async readAdditionalHttpResponse(url, config) {
          const path = new URL(url).pathname;
          if (path === '/v1/artifacts/review') {
            authorize(config?.headers?.Authorization);
            const review = await h.readReview('review');
            if (!review) throw new Error('Review unavailable');
            return { status: 200, data: { id: review.reviewId, ownerAccountId: requester, access: 'owner', publicAudience: 'none',
              encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
              header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: review.reviewId, title: review.title }),
              body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: review.rounds }) }),
              seq: 1, createdAt: 1, updatedAt: 1 } };
          }
          if (path === '/v1/reviews/comments/selected' || path === '/v1/reviews/comments') {
            authorize(config?.headers?.Authorization);
            return { status: 200, data: path.endsWith('/selected') ? { comment: stored() } : { items: [stored()], cursor: null } };
          }
          return undefined;
        },
      });
      const { directory: homeDir, installation: { installationId } } = home;
      await updateMachineRegistration(() => ({ machineId: workspace.machineId }));
      const machineAdmission = { actorAccountId: requester, custodianAccountId, machineId: workspace.machineId, installationId,
        role: 'manage' as const, encryptionMode: 'plain' as const };
      const repo = join(homeDir, 'project');
      await mkdir(repo);
      runGit(repo, ['init', '--initial-branch=main']);
      const file = join(repo, 'a.ts');
      const commit = (message: string) => {
        runGit(repo, ['add', '--', 'a.ts']);
        runGit(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message]);
      };
      await writeFile(file, 'export const guarded = false;\n');
      commit('Initial comparison');
      const workingSource = { kind: 'workingTree', area: 'both' } as const;
      const registry = createTestGitScmBackendRegistry();
      const initialEdition = (await runWithScmAccountScope(requester,
        () => captureScmComparison({ cwd: repo, source: workingSource, registry }))).comparison;
      const initialHead = runGit(repo, ['rev-parse', 'HEAD']);
      let capturedForCheck: Awaited<ReturnType<typeof captureScmComparison>>['comparison'] | undefined;
      let openedForCheck: ReturnType<typeof ScmComparisonCaptureOutputSchema.parse> | undefined;
      const finding = (id: string, body: string) => ReviewCommentV1Schema.parse({
        v: 1, id, accountId: requester, reviewId: 'review', findingIdentity: (id === 'selected' ? 'a' : 'b').repeat(64),
        workspace: { machineId: workspace.machineId, path: repo }, sessionId: 'origin',
        anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
        body, bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'reviewer' }, state: 'open',
        reviewTriageStatus: 'accept', flags: {}, dispositions: {}, threadId: id, transitions: [],
        createdAt: 1, updatedAt: 1, serverRevision: 1,
      });
      let selected = finding('selected', 'Selected race appears after restart');
      const outside = finding('outside', 'Outside group should never appear');
      const reason = 'The race is still reachable after restart.';
      const runId = '11111111-1111-4111-8111-111111111123';

      const stored = (): StoredReviewCommentV1 => {
        const { structural, sensitive } = splitReviewCommentV1(selected);
        return { v: 1, structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ mode: 'plain', structural, sensitive }) };
      };
      let checkerRunId: string | undefined;
      let checkedFix: unknown;
      let checkerReopen: unknown;
      let checkerSuggestion: unknown;
      let ordinaryReadOnlyChecked = false;
      let nativeFailure: unknown;
      let preparedStructural: StoredReviewCommentV1['structural'] | undefined;
      const receipt = 'checker-reopen-receipt';
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        authorize(config?.headers?.Authorization);
        const path = new URL(url).pathname;
        const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
          Buffer.from(String(config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]), 'base64url').toString('utf8'),
        ));
        expect(principal).toMatchObject({ actor: { kind: 'workflow', runId, executionRunId: checkerRunId },
          proof: { machineId: workspace.machineId, installationId, method: 'POST', path } });
        if (path === '/v1/reviews/comments/mutations/prepare') {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          expect(request.mutation.input).toMatchObject({ reviewId: 'review', commentId: selected.id,
            expectedServerRevision: selected.serverRevision });
          expect(['reviews.comments.transition', 'reviews.comments.setDisposition']).toContain(request.mutation.actionId);
          const { structural, sensitiveEnvelope } = stored();
          const { records, failed } = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: requester,
            actor: principal.actor, current: [structural], runtime: { now: () => selected.serverRevision + 1, createId: prefix => `${prefix}-${selected.serverRevision}` } });
          preparedStructural = records[0]?.structural;
          const previous = { structural, source: { v: 1, layout: 'canonical_v1', envelope: sensitiveEnvelope } };
          return { status: 200, data: { v: 1, request, receipt,
            records: records.map(record => ({ ...record, previous })), replayed: false, failed } };
        }
        expect(path).toBe('/v1/reviews/comments/mutations/commit');
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        expect(commit.receipt).toBe(receipt);
        const record = commit.records[0];
        if (!preparedStructural || !record || record.commentId !== preparedStructural.id) throw new Error('Missing prepared reopen');
        const comment: StoredReviewCommentV1 = { v: 1, structural: preparedStructural, sensitiveEnvelope: record.sensitiveEnvelope };
        const opened = openStoredReviewCommentV1({ mode: 'plain', stored: comment });
        if (opened.status !== 'available') throw new Error('The reopened finding was unreadable');
        selected = opened.comment;
        return { status: 200, data: { v: 1, comments: [comment], replayed: false, failed: [] } };
      });
      onTestFinished(() => { post.mockRestore(); });

      vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
      onTestFinished(() => { vi.unstubAllEnvs(); });
      const attribution = home.bootstrap.attribution;
      const boundary = { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', happyHomeDir: homeDir,
        getObservedServerIdentityId: () => 'srv_home' };
      const materializeRequesterHome = vi.spyOn(daemonControlClient, 'requestExecutionRunConnectedServicesMaterialization')
        .mockImplementation(async request => ({ ok: true, result: { activationId: 'isolated-home', env: {},
        connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, registration: { v: 1, activationId: 'isolated-home',
          runKey: request.runId, agentId: request.agentId, materializationKey: request.runId, sessionDirectory: request.cwd,
          connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, connectedServiceSelectionsEnv: {}, materializedRoot: null } } }));
      const releaseRequesterHome = vi.spyOn(daemonControlClient, 'releaseExecutionRunConnectedServices')
        .mockResolvedValue({ ok: true, released: true });
      onTestFinished(() => { materializeRequesterHome.mockRestore(); releaseRequesterHome.mockRestore(); });
      const open: NonNullable<AgentRuntime['executionRuns']>['open'] = async request => {
        if (request.kind !== 'create') throw new Error('Unexpected native continuation');
        const ordinary = request.input.text.includes('Try the same review actions without verification.');
        if (!ordinary) {
          checkerRunId = request.runId;
          if (!capturedForCheck || !openedForCheck) throw new Error('The checker started before the host opened its captured comparison');
          expect(openedForCheck.success).toBe(!pruned);
          if (selfCheck) {
            // The Home fixture supplies the preceding resolution by this same authenticated execution.
            selected = { ...selected, transitions: selected.transitions.map(change => ({ ...change,
              transitionedBy: { kind: 'workflow', runId, executionRunId: request.runId },
            })) };
          }
        }
        const relay = request.mcpServers?.happier;
        if (!relay) throw new Error('Native Run did not publish the Happier MCP relay');
        const sessionContext = SessionMcpLocalContextSchema.parse({
          ...JSON.parse(await readFile(relay.env?.[SESSION_MCP_CONTEXT_FILE_ENV] ?? '', 'utf8')),
          bearerToken: relay.env?.[SESSION_MCP_BEARER_ENV],
        });
        return await openFiniteConversationFixture({ request, open() {
          let publish: Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0] | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
            async send(input) {
              publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
              try {
                const execute = (actionId: ActionId, operand: unknown) => callSessionMcpTool({
                  source: 'happier', toolName: 'action_execute', args: { actionId, input: operand }, sessionContext,
                });
                const reopen = { reviewId: 'review', commentId: selected.id, expectedState: 'resolved', toState: 'open',
                  expectedServerRevision: 2, clientMutationId: 'checker-reopens', reason };
                const suggestion = { reviewId: 'review', commentId: selected.id, expectedServerRevision: selected.serverRevision,
                  disposition: 'suggest_ignore', reason: 'The other occurrence is guarded.', clientMutationId: 'checker-suggests' };
                const commentId = ordinary ? selected.id : outside.id;
                const postCount = post.mock.calls.length;
                await expect(execute('reviews.comments.transition', { ...reopen, commentId }))
                  .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
                await expect(execute('reviews.comments.setDisposition', { ...suggestion, commentId }))
                  .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
                expect(post).toHaveBeenCalledTimes(postCount);
                if (ordinary) {
                  ordinaryReadOnlyChecked = true;
                } else {
                  checkedFix = await execute('reviews.comments.setDisposition', {
                    ...suggestion, reason: 'The fix guards both occurrences.', clientMutationId: 'checker-confirms',
                    suggestionReason: { kind: 'already_fixed' },
                  });
                  checkerReopen = await execute('reviews.comments.transition', {
                    ...reopen, expectedServerRevision: selected.serverRevision,
                  });
                  checkerSuggestion = await execute('reviews.comments.setDisposition', {
                    ...suggestion, expectedServerRevision: selected.serverRevision,
                  });
                }
              } catch (error) { nativeFailure = error; }
              publish?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Checked the fix.' });
              publish?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        } });
      };
      const plugin = definePlugin({ id: 'acme.fix-checker', version: '1.0.0', displayName: 'Fixture checker',
        entrypoints: { daemon: './daemon.mjs' }, agents: { checker: { declaration: { title: 'Fixture checker', runtime: { kind: 'custom' },
          primary: 'executionRuns', capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' },
            tools: { delivery: 'native_mcp' } } }, factory: () => ({ executionRuns: { open } }) } } });
      const selectedAgent = { kind: 'agent' as const, identity: { pluginId: plugin.manifest.id, localId: 'checker' } };
      const pluginRuntime = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir, runtimeOptions: {
        scopedActionRuntime: { credentials: installedCredentials, actionsSettingsProvider: { getActionsSettings: () => actionsSettings } },
        resolveCurrentMachineId: () => workspace.machineId, externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'srv_home' },
        agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true, requester: attribution },
          read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      }, plugins: [{ manifest: plugin.manifest, files: {
        'daemon.mjs': `let open; export function configure(callback) { open = callback; return { activate }; }
          export function activate(api) { api.agents.register('checker', () => ({ executionRuns: { open } })); }`,
      }, instantiateCommittedModule(module) {
        if (typeof module.configure !== 'function') throw new Error('Native Agent boundary is unavailable');
        return module.configure(open) as import('@/plugins/runtime/types').PluginDaemonModuleNamespace;
      } }] });
      const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: pluginRuntime.registry });
      const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({ resolveAgentIdentity: () => selectedAgent.identity });
      const manager = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: homeDir, happyHomeDir: homeDir,
        sendAcp: async () => {}, machineId: workspace.machineId, runtimeAccountId: custodianAccountId,
        resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }) });
      const transport = createWorkflowRunMachineTransport({ runId, credentials: requesterCredentials,
        requesterWorkAttributionV1: attribution, machineAdmission, boundary, isCurrent: async () => home.isHomeCurrent(),
        transport: { machineId: workspace.machineId, async invoke(method, request, options) {
          const bootstrap = options?.rpcContext?.requesterSessionBootstrap;
          if (!bootstrap) throw new Error('Detached requester bootstrap was not admitted');
          const ingress: RpcHandlerContext = { ...options?.rpcContext, signal: home.signal, localActionContext: options?.localActionContext };
          const handlers = new Map<string, RpcHandler>();
          registerExecutionRunActionRpcHandlers({ registerHandler: (name, handler) => { handlers.set(name, handler); } }, {
            defaultSessionId: null, machineId: workspace.machineId, serverId: 'home', runtimeAccountId: custodianAccountId,
            executor: createExecutionRunRpcActionExecutor({ manager, context: {
              sessionId: null, cwd: homeDir, machineId: workspace.machineId, serverId: 'home', serverUrl: boundary.serverHttpBaseUrl,
              runtimeAccountId: custodianAccountId, projectLaunchContext: { ingress, requester: { bootstrap, isCurrent: bootstrap.isCurrent },
                isCurrent: bootstrap.isCurrent, resolveRuntime: async () => null },
            }, policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
            isExecutionRunsEnabled: () => true }),
          });
          const handler = handlers.get(method);
          if (!handler) throw new Error(`Run RPC was not registered: ${method}`);
          return await handler(request, ingress);
        } },
      });
      const deps = createCliActionDeps({ credentials: requesterCredentials, token: requesterCredentials.token,
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: boundary.serverHttpBaseUrl,
        machineActionDirectTargetTransport: transport.transport });
      onTestFinished(async () => { await manager.dispose(); await transport.dispose(); await pluginRuntime.dispose(); });
      const h: ReturnType<typeof harness> = harness({ machineAdmission, comments: () => [selected, outside],
        useReviewCommentListFilters: true, scmHead: () => runGit(repo, ['rev-parse', 'HEAD']),
        scmComparison: async input => {
          expect(input.cwd).toBe(repo);
          const reply = ScmComparisonCaptureOutputSchema.parse(await runWithScmAccountScope(requester,
            () => executeScmActionOperation({ actionId: 'scm.diffSummary.capture', input, workingDirectory: repo,
              registry, authorizeSession: async sessionId => sessionId === undefined })));
          if (selected.state !== 'resolved') return reply;
          if (input.comparisonId) {
            expect(input.comparisonId).toBe(capturedForCheck?.id);
            openedForCheck = reply;
          } else if (reply.success) {
            capturedForCheck = reply.comparison;
            if (pruned) {
              const capturedOid = capturedForCheck.endpoints.after!;
              const objectPath = runGit(repo, ['rev-parse', '--path-format=absolute', '--git-path', `objects/${capturedOid.slice(0, 2)}/${capturedOid.slice(2)}`]);
              // Remove only this disposable fixture's captured snapshot before the host opens it for checking.
              await unlink(objectPath);
              expect(() => runGit(repo, ['show', `${capturedOid}:a.ts`])).toThrow();
              expect(await readFile(file, 'utf8')).toContain('guarded = true');
            }
          }
          return reply;
        }, projectDirectory: repo,
        additionalEngine: buildBackendTargetKeyV2(selectedAgent), requesterWorkAttributionV1: attribution, nativeDetachedRuns: deps,
        session: async (id) => {
          expect(id).toBe('fix');
          selected = ReviewCommentV1Schema.parse({ ...selected, state: 'resolved', serverRevision: 2, transitions: [{
            fromState: 'open', toState: 'resolved', transitionedAt: 2, serverRevision: 2,
            transitionId: 'fix-transition',
            transitionedBy: { kind: 'workflow', runId },
          }] });
          await writeFile(file, 'export const guarded = true;\n');
          if (!workingTree) commit('Fix the missing guard');
          return 'Fixed';
        },
      });
      await h.admitReview(ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Find defects' }));
      const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
      const project = { machineId: workspace.machineId, directory: repo };
      const participant = { kind: 'model', launch: { agentTarget, executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: repo } } };
      const definition = buildImplementReviewFindingsWorkflowV1({ reviewId: 'review', groups: [[selected.id]], checkFix: true });
      const start = await h.executeAction('workflow.run.start', {
        runId, source: { kind: 'inline', definition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [...definition.blocks, {
          kind: 'step', id: 'ordinary-read-only',
          document: { text: 'Try the same review actions without verification.', references: [], attachments: [] },
          execution: { agentTarget: selectedAgent, executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' },
          result: { kind: 'text' },
        }] }) }, inputs: { implementer: participant, checker: { ...participant, launch: { ...participant.launch, agentTarget: selectedAgent } } },
      }, {
        surface: 'agent', serverId: 'home', authority: 'account_automation', actionCaller: caller, machineAdmission,
        verifyMachineAdmissionCurrent: async () => true,
        defaultSessionId: caller.sessionId, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller, baseline: { ...project, configuration: { permissionMode: 'default' } },
          roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
      });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(h.openRetainedSnapshot(runId).authorization.principal).toMatchObject({ kind: 'session', sessionId: 'origin' });
      const run = await h.runRetained(runId);
      if (nativeFailure) throw nativeFailure;
      expect(run, JSON.stringify({ run, checkerOpened: checkerRunId !== undefined,
        ordinaryReadOnlyChecked, failedSteps: h.store.list().filter(row => row.lifecycle === 'failed').map(row => [row.blockId, row.reason]) }))
        .toMatchObject({ state: 'succeeded' });
      const checker = h.launches.find(({ request }) => typeof request.instructions === 'string'
        && request.instructions.includes('Review review findings:'));
      expect(checker?.request.permissionMode).toBe('read_only');
      if (!capturedForCheck?.endpoints.after) throw new Error('The checker comparison has no exact end');
      const head = runGit(repo, ['rev-parse', 'HEAD']);
      if (workingTree) expect(head).toBe(initialHead);
      else expect(head).not.toBe(initialHead);
      expect(capturedForCheck.id).not.toBe(initialEdition.id);
      if (!pruned) expect(runGit(repo, ['show', `${capturedForCheck.endpoints.after}:a.ts`])).toContain('guarded = true');
      const edition = { id: capturedForCheck.id, ...(workingTree ? {} : { commit: head }) };
      const checkedFinding = { comparison: edition, bodyVersion: 1, expectedServerRevision: 2 };
      const instructions = checker?.request.instructions;
      if (typeof instructions !== 'string') throw new Error('Checker instructions are missing');
      const opened = openedForCheck;
      if (!opened) throw new Error('The SCM host did not report whether it could open the named edition');
      let comparisonUnavailableReason: string | undefined;
      if (pruned) {
        expect(opened).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
        if (opened.success) throw new Error('The missing Git snapshot opened');
        comparisonUnavailableReason = `${opened.errorCode}: ${opened.error}`;
        expect(instructions).toContain(comparisonUnavailableReason);
        expect(instructions).toContain('Any suggestion is advisory.');
      } else {
        expect(opened).toMatchObject({ success: true, comparison: { id: edition.id } });
        expect(instructions).toContain(head);
        expect(instructions).toContain(workingTree ? capturedForCheck.endpoints.after : head);
      }
      expect(checker?.options?.runtimeAccountContext?.reviewVerification).toEqual({
        reviewId: 'review', verify: true, commentIds: ['selected'],
        ...(comparisonUnavailableReason ? { comparisonUnavailableReason } : { checkedFindings: { selected: checkedFinding } }),
      });
      const checkerFindings: unknown = JSON.parse(instructions.split('Review review findings:\n')[1] ?? 'null');
      expect(checkerFindings).toMatchObject([{ id: selected.id, state: 'resolved', serverRevision: 2, body: selected.body }]);
      expect(checkerFindings).toHaveLength(1);
      expect(checkerRunId).toBeDefined();
      if (!checkedFix || typeof checkedFix !== 'object' || !('ok' in checkedFix) || checkedFix.ok !== true) {
        throw new Error(`The checker could not save its verdict: ${JSON.stringify(checkedFix)}`);
      }
      if (!('result' in checkedFix)) throw new Error('The checker did not return its saved advice');
      const verdict = ReviewCommentActionOutputSchemasV1['reviews.comments.setDisposition'].parse(checkedFix.result).comment;
      const priorComparison = { comparisonId: initialEdition.id, ...(workingTree ? {} : { reviewedHead: initialHead }) };
      expect(readReviewFindingFixCheckV1(verdict, priorComparison)).toBeUndefined();
      const fixCheck = readReviewFindingFixCheckV1(verdict, { comparisonId: edition.id });
      expect(fixCheck).toEqual(selfCheck || pruned ? undefined : { kind: 'checked' });
      const actorKey = `workflow:${runId}:executionRun:${checkerRunId}`;
      const evidence = verdict.extensions?.['happier.review.suggestion-reasons'];
      expect(evidence).toMatchObject({
        [actorKey]: { value: { kind: 'already_fixed' }, ...(selfCheck || pruned ? {} : { checkedFinding }) },
      });
      if (selfCheck || pruned) expect(evidence).not.toHaveProperty([actorKey, 'checkedFinding']);
      if (comparisonUnavailableReason) {
        expect(verdict.dispositionNotes?.[actorKey]?.reason).toContain(comparisonUnavailableReason);
      }
      expect(checkerReopen, JSON.stringify(checkerReopen)).toMatchObject({ ok: true, result: { comment: { state: 'open' } } });
      expect(checkerSuggestion, JSON.stringify(checkerSuggestion)).toMatchObject({ ok: true, result: { comment: { id: selected.id } } });
      expect(ordinaryReadOnlyChecked).toBe(true);
      const readAgain = createCliActionExecutor({ token: requesterCredentials.token, credentials: requesterCredentials, sessionId: '',
        mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings } });
      const reread = await readAgain.execute('reviews.comments.get', { reviewId: 'review', commentId: selected.id }, {
        surface: 'cli', authority: 'present_user',
      });
      if (!reread.ok) throw new Error(`The requester could not reopen the finding: ${JSON.stringify(reread)}`);
      const roundTrip = ReviewCommentActionOutputSchemasV1['reviews.comments.get'].parse(reread.result).comment;
      expect(roundTrip).toMatchObject({ accountId: requester, state: 'open', serverRevision: 5,
        dispositions: { [`workflow:${runId}:executionRun:${checkerRunId}`]: 'suggest_ignore' },
      });
      if (comparisonUnavailableReason) {
        expect(roundTrip.dispositionNotes?.[actorKey]?.reason).toContain(comparisonUnavailableReason);
      }
      expect(roundTrip.transitions.at(-1)).toMatchObject({ fromState: 'resolved', toState: 'open', reason,
        transitionedBy: { kind: 'workflow', runId, executionRunId: checkerRunId } });

      const verifiedReview = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
      const reviewers = [{ kind: 'engine' as const, engineId: engine }];
      await expect(verifiedReview.run(builtin('review-and-converge'), { reviewers, steps: [
        { kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' },
      ] })).resolves.toMatchObject({ state: 'succeeded' });
      const [review, judge] = verifiedReview.launches.filter(({ request }) => request.intent === 'review');
      const { reviewId, roundOrdinal } = ReviewRoundBindingV1Schema.parse(
        (judge?.request.intentInput as { reviewRound?: unknown } | undefined)?.reviewRound,
      );
      expect(review?.options).not.toHaveProperty('reviewVerification');
      expect(judge?.request.permissionMode).toBe('read_only');
      expect(judge?.options?.reviewVerification).toEqual({ reviewId, roundOrdinal, verify: true });
    });

  it('verifies an authored pass in the selected Session and saves its suggestion without another panel', async () => {
    let comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'origin',
      anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'Potential defect', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: {}, dispositions: {}, threadId: 'finding', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1 });
    const writes: unknown[] = [];
    const verifier = { kind: 'agent' as const, agentId: 'session-agent', sessionId: 'origin' };
    const reason = 'The guard returns before the dereference';
    const sessionKey = 'agent:session-agent:origin';
    const h = harness({ comments: () => [comment], reviewCounts: { total: 1, needsDecision: 1 },
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.setDisposition');
        writes.push(input);
        comment = ReviewCommentV1Schema.parse({ ...comment, serverRevision: 2,
          dispositions: { [sessionKey]: 'suggest_ignore' },
          dispositionNotes: { [sessionKey]: { by: verifier, at: 2, reason } },
        });
        return { comment };
      },
      session: async (id) => {
        expect(id).toBe('step-2-reviewer-1');
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const authority = settleSessionInputRequestV2({
          inputAdmissionReceipt, currentSessionPermissionCeiling: 'default',
          request: SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
            workflow: { purpose: 'invocation', runId: 'builtin-run', invocationRecordId: id },
            permission: { requestedPermissionCeiling: 'read-only' }, reviewVerification: h.pendingVerification.get('origin') }),
        });
        const actor: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: 'origin',
          reviewCommentPrincipal: { actor: verifier },
          causalPermissionAuthority: readSessionInputCausalPermissionAuthorityV1(withSessionInputAuthority({}, authority), 'stored', inputAdmissionReceipt) };
        const page = await h.executeAction('reviews.comments.list', { reviewId: 'review' }, actor);
        expect(page).toMatchObject({ ok: true, result: { items: [{ id: 'finding', state: 'open' }] } });
        const saved = await h.executeAction('reviews.comments.setDisposition', { reviewId: 'review', commentId: 'finding',
          expectedServerRevision: 1, disposition: 'suggest_ignore', reason, clientMutationId: 'verify-finding-r1' }, actor);
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
        return { reviewOutcome: 'complete', summary: 'Verified', overviewMarkdown: 'Verified the persisted finding.',
          findings: [], questions: [], assumptions: [] };
      },
    });
    const reviewers = [{ kind: 'engine' as const, engineId: engine }];
    const reviewInput = ReviewStartInputSchema.parse({ reviewers, instructions: 'Review once', steps: [
      { kind: 'review', reviewers, instructions: 'Find defects' },
      { kind: 'verify', reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'origin' } }],
        instructions: 'Verify the persisted findings' },
    ] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'completed' });
    expect(writes).toEqual([expect.objectContaining({ reviewId: 'review', commentId: 'finding', expectedServerRevision: 1,
      disposition: 'suggest_ignore', reason })]);
    expect(h.notifications).toEqual([]);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.sessionTargets).toEqual(['origin']);
    expect(h.pendingVerification.get('origin')).toEqual({ reviewId: binding.reviewId, verify: true });
    expect(h.aggregateReads).toEqual(['review']);
    expect(h.commentReads).toEqual([{ actionId: 'reviews.comments.list' }]);
    expect(h.events).not.toContain('check');
  });
});
