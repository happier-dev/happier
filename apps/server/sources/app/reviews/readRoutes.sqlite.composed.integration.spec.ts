import { randomBytes, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate as activateRoborev, PLUGIN_MANIFEST as ROBOREV_MANIFEST } from '../../../../../packages/plugins/review-panels/src/manifest';
import roborevSavedDocument from '../../../../../packages/plugins/review-panels/src/agent/reviews/fixtures/selected-review.json';
import type { AgentMessage } from '../../../../cli/src/agent/core/AgentMessage';
import { createNativeAgentExecutionRunHostRuntime } from '../../../../cli/src/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import { readSavedReviewDocument } from '../../../../cli/src/agent/executionRuns/profiles/review/savedReviewDocument';
import { computeReviewContentArtifactTagV1, projectReviewResultEvidenceV1, ReviewGetHttpResponseV1Schema, ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { evaluateWorkflowGoalV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';
import { ArtifactJsonCreateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { decodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { readCliReviewRoundEvidence } from '../../../../cli/src/agent/reviews/readReviewRoundEvidence';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import type { Fastify as AppFastify } from '@/app/api/types';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerReviewReadRoutes } from './readRoutes';
import { registerReviewCommentRoutes } from './comments/routes';
import { createCliReviewCommentActionExecutorFromCredentials } from '../../../../cli/src/agent/reviews/comments/executor';
import { ReviewCommentGetResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createReviewRecordPortV1, openReviewArtifactV1, ReviewArtifactHeaderV1Schema, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { readReviewStartActionResultV1, readReviewWorkflowStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { createCredentialedAccountArtifactStore, createAcknowledgedAccountArtifactTransport } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { bindRequesterReviewRunPorts, createReviewRunCommentService } from '../../../../cli/src/agent/executionRuns/profiles/review/reviewComments';
import { ReviewProfile } from '../../../../cli/src/agent/executionRuns/profiles/review/ReviewProfile';
import { finishExecutionRun } from '../../../../cli/src/agent/runtime/bridges/executionRun/finishExecutionRun';
import { resolveExecutionRunRuntimeBackendTarget, resolveExecutionRunRuntimeBackendId } from '../../../../cli/src/agent/runtime/bridges/executionRun/backendTargets';
import type { ExecutionRunState } from '../../../../cli/src/agent/runtime/bridges/executionRun/executionRunTypes';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createCliActionDeps } from '../../../../cli/src/session/actions/createCliActionDeps';
import { registerMachineSessionGoalRpcHandlers } from '../../../../cli/src/api/machine/rpcHandlers.sessionGoals';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionOrganizationRoutes } from '@/app/api/routes/session/registerSessionOrganizationRoutes';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerReviewHumanRoutes } from './reviewHumanRoutes';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerTeamRoutes } from '@/app/teams/registerTeamRoutes';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { inTx } from '@/storage/inTx';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { setTeamPolicyInTx } from '@/app/teams/policy';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
    type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { createWorkflowRunStorageTestkit } from '../../../../cli/src/daemon/workflows/workflowRunStorage.testkit';
import { createCliActionExecutor } from '../../../../cli/src/session/actions/createCliActionExecutor';
import tweetnacl from 'tweetnacl';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationTriggerIdSchema,
    AutomationSourceSelectorIdV1Schema, AutomationRunPluginEventTriggerEvidenceV1Schema,
    buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1,
    encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { createPullRequestReviewWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema, REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { REPOSITORY_REVIEW_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/repositoryReview';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createWorkflowMaterializationHostV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/triage/src/manifest';
import { createTriagePullRequestReviewActionTestkit, TESTKIT_OBSERVED_REVISION } from '../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { normalizeGithubRepositoryEventForAutomation } from '../../../../../packages/plugins/scm-github/src/observations/githubRepositoryEventNormalization';
import { capturedRepositoryPullRequestEvent } from '../../../../../packages/plugins/scm-github/src/observations/testkit/githubRepositoryPullRequestEvent.fixture';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { normalizePluginManifestV2 } from '../../../../cli/src/plugins/manifest/normalize';
import { projectLoadedPluginContributes } from '../../../../cli/src/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginWorkflowMaterializationProjectionV2 } from '../../../../cli/src/plugins/projection/registry/projection/v2';
import { createPluginInvocationActionsService } from '../../../../cli/src/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '../../../../cli/src/plugins/runtime/invocation/services/actionCaller.testkit';
import { createPluginRuntimeOccurrenceId } from '../../../../cli/src/plugins/runtime/runtimeSlots';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { fetchServerFeaturesSnapshot } from '../../../../cli/src/features/serverFeaturesClient';
import { createCredentialedWorkflowAcceptedAuthorizationCurrentness } from '../../../../cli/src/daemon/workflows/daemonRuntime';
import { prepareWorkflowAcceptedWorkspaceTarget } from '../../../../cli/src/daemon/workflows/resolveWorkflowWorkspace';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import type { WorkflowClaimForCoordination } from '../../../../cli/src/daemon/workflows/worker';
import { createAutomation, runAutomationNow } from '@/app/automations/automationCrudService';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { claimAutomationRun, toAutomationV3WorkerClaimResponse } from '@/app/automations/automationClaimService';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createTrustedMachineInstallation, createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import * as machineRpc from '../../../../cli/src/session/transport/rpc/machineRpc';
import * as machineRegistration from '../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { createWorkflowGoalReviewReader, nameWorkflowGoalAccount } from '../../../../cli/src/daemon/workflows/workflowGoalChecks';
import { registerSessionControlHandlers } from '../../../../cli/src/rpc/handlers/sessionControls';
import { createCliActionExecutorFromCredentials } from '../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createActionSettingsProvider } from '../../../../cli/src/settings/actionsSettingsProvider';
import { createLiveGoalReviewReader } from '../../../../cli/src/session/goalControls/liveGoalReviewReader';
import type { RpcHandlerContext } from '../../../../cli/src/api/rpc/types';
import { completeSessionGoalWithReviewsV1, writeSessionGoalConditionFieldsV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, decodeBase64 } from '@happier-dev/protocol';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { Server, type Socket } from 'socket.io';
import { createSessionRpcAuthorization } from '../../../../cli/src/api/session/client/sessionRpcAuthorization';
import { RpcHandlerManager } from '../../../../cli/src/api/rpc/RpcHandlerManager';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { resolveSessionScopedSocketBinding } from '@/app/api/socket/sessionScopedBinding';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { prepareExternalActionRequesterAccountAuthorizationResult, projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

describe('Review read Actions through authenticated HTTP', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: AppFastify;
    let origin: string;
    const observedArtifactWrites = new Map<string, Readonly<{ headerBytes: number; bodyBytes: number }>[]>();
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-review-read-actions-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
        });
        app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        app.addHook('preHandler', async request => {
            if (request.method !== 'POST' || request.routeOptions.url !== '/v1/artifacts/:id') return;
            const params = request.params;
            if (!params || typeof params !== 'object' || !('id' in params) || typeof params.id !== 'string') return;
            const writes = observedArtifactWrites.get(params.id);
            if (!writes) return;
            const payload = request.body;
            const header = payload && typeof payload === 'object' && 'header' in payload ? payload.header : undefined;
            const body = payload && typeof payload === 'object' && 'body' in payload ? payload.body : undefined;
            writes.push({ headerBytes: typeof header === 'string' ? Buffer.byteLength(header) : 0,
                bodyBytes: typeof body === 'string' ? Buffer.byteLength(body) : 0 });
        });
        registerReviewReadRoutes(app);
        registerReviewCommentRoutes(app);
        artifactsRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerProjectAccountRowRoutes(app);
        projectSourceRoutes(app);
        registerTeamRoutes(app);
        registerSessionListingRoutes(app);
        registerSessionReadBatchRoute(app);
        registerSessionPatchRoute(app);
        registerSessionOrganizationRoutes(app);
        registerReviewHumanRoutes(app);
        registerWorkflowRunStorageRoutes(app);
        registerAutomationActionIndexRoutes(app);
        machinesRoutes(app);
        featuresRoutes(app);
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected HTTP listener');
        origin = `http://127.0.0.1:${address.port}`;
    }, 180_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('pages admitted Review evidence without per-Review reads or a missing-id oracle (%s)', async encryptionMode => {
        const make = async () => {
            if (encryptionMode === 'plain') return { id: (await db.account.create({ data: { encryptionMode } })).id, encryption: null };
            const rotated = await createRotatedE2eeAccount();
            return { id: rotated.accountId, encryption: { type: 'dataKey' as const, publicKey: rotated.retiredContent.publicKey,
                machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot } };
        };
        const owner = await make();
        const outsider = await make();
        const tokenFor = (id: string) => auth.createToken(id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const ownerToken = await tokenFor(owner.id);
        const outsiderToken = await tokenFor(outsider.id);
        const start = (token: string, encryption: typeof owner.encryption, reviewId: string) => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
            createCredentialedAccountArtifactStore({ token, encryption }),
        )).start({ reviewId, title: 'Review evidence', subjectKind: 'repository', sourceKind: 'direct',
            reviewerIds: ['reviewer'], startedAt: Date.now() });
        const ids = Array.from({ length: 20 }, () => randomUUID());
        const privateId = randomUUID();
        await runWithServerHttpBaseUrl(origin, async () => {
            for (const id of ids) await start(ownerToken, owner.encryption, id);
            await start(outsiderToken, outsider.encryption, privateId);
        });
        async function read(reviewIds: string[], limit = 50, cursor?: string) {
            const { result: response, summary } = await captureSqlTelemetry(() => app.inject({
                method: 'POST', url: '/v1/reviews/list?includeRoundEvidence=true',
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: { reviewIds, limit, cursor },
            }));
            expect(response.statusCode, response.body).toBe(200);
            return { page: ReviewListResponseV1Schema.parse(response.json()), statements: summary?.sqlCount };
        }
        // Exclude one-time service initialization from the page scaling comparison.
        await read(ids.slice(0, 2));
        const two = await read(ids.slice(0, 2));
        const twenty = await read(ids);
        expect(two.statements).toBeGreaterThan(0);
        expect(twenty.statements).toBe(two.statements);
        console.info('REVIEW_EVIDENCE_PAGE_COST', { encryptionMode, two: two.statements, twenty: twenty.statements });
        expect(twenty.page.items).toHaveLength(20);
        for (const item of twenty.page.items) expect(item).toMatchObject({
            roundEvidence: { rounds: [{ roundOrdinal: 1 }], contentArtifact: { id: item.reviewId } },
        });
        const otherIds = [...ids, ...Array.from({ length: 1_000 }, () => randomUUID())];
        const withPrivate = await read([...otherIds, privateId], 10);
        const withAbsent = await read([...otherIds, randomUUID()], 10);
        expect(withPrivate.page.items).toEqual(withAbsent.page.items);
        const last = await read([...otherIds, privateId], 10, withPrivate.page.cursor ?? undefined);
        expect(new Set([...withPrivate.page.items, ...last.page.items].map(item => item.reviewId))).toEqual(new Set(ids));
        expect(last.page.cursor).toBeNull();
    });

    it('reopens a pinned smart match from a hybrid Review space after the Reviews stop matching', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const spaceId = randomUUID();
        const listRunning = async (space?: { spaceId: string; spaceMembershipMode: 'filter_or_manual' }) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers,
                payload: { state: 'running', ...space } });
            expect(response.statusCode).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json()).items.map(review => review.reviewId);
        };
        const hybridSpace = { spaceId, spaceMembershipMode: 'filter_or_manual' } as const;
        await runWithServerHttpBaseUrl(origin, async () => {
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null })));
            const start = (title: string) => records.start({ reviewId: randomUUID(), title, subjectKind: 'repository',
                sourceKind: 'direct', reviewerIds: ['reviewer'], startedAt: Date.now() });
            const pinned = await start('Pinned review');
            const unpinned = await start('Unpinned review');
            const reviewId = pinned.reviewRound.reviewId;
            expect(new Set(await listRunning(hybridSpace))).toEqual(new Set([reviewId, unpinned.reviewRound.reviewId]));
            const pin = () => app.inject({ method: 'POST', url: '/v2/session-organization/resource-space-memberships', headers,
                payload: { resourceKind: 'artifact', resourceId: reviewId, operation: 'add', spaceId } });
            const first = await pin();
            expect(first.statusCode).toBe(200);
            expect(first.json()).toMatchObject({ changed: true });
            const repeated = await pin();
            expect(repeated.statusCode).toBe(200);
            expect(repeated.json()).toMatchObject({ changed: false });
            for (const { reviewRound, updateHandle } of [pinned, unpinned]) {
                await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: Date.now(), runs: [], updateHandle });
            }
            expect(await listRunning()).toEqual([]);
            expect(await listRunning(hybridSpace)).toEqual([reviewId]);
        });
    });

    it('previews the exact Review creation audience from an agent Session without asking for approval', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Audience preview Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId: origin, requestKey: randomUUID(), name: 'Audience preview Project',
            owner: { kind: 'team', teamId: team.id }, audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const projectSourceId = source.source.id;
        const preview = async (accountId: string) => {
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' } });
            const token = await auth.createToken(accountId, undefined, {
                signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
            });
            const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
            return (sourceId = projectSourceId) => executor.execute(
                REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1,
                { projectSourceId: sourceId }, {
                    serverId: origin, surface: 'agent', authority: 'account_automation',
                    actionCaller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                },
            );
        };
        const ownerPreview = await preview(owner.id);
        const outsiderPreview = await preview(outsider.id);

        expect(await ownerPreview()).toEqual({ ok: true, result: { teams: [] } });
        expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id,
            reviewCreationPolicy: 'team_required' }))).toMatchObject({ ok: true });
        expect(await ownerPreview()).toEqual({ ok: true, result: { teams: [{ teamId: team.id,
            name: team.name, accessLevel: 'edit', requiredByTeamPolicy: true }] } });
        const absent = await ownerPreview(randomUUID());
        expect(absent).toMatchObject({ ok: false, errorCode: 'source_unavailable', details: { error: 'source_unavailable' } });
        expect(await outsiderPreview()).toEqual(absent);

        await makeShareEligibleForTest(owner.id, outsider.id);
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
            serverId: origin, sourceId: projectSourceId, expectedRevision: source.source.revision,
            patch: { audience: [{ principal: { kind: 'account', accountId: outsider.id }, level: 'view' }] },
        }))).toMatchObject({ ok: true });
        const ineligible = await outsiderPreview();
        expect(ineligible).toMatchObject({ ok: false, errorCode: 'subject_ineligible', details: { error: 'subject_ineligible' } });
        expect(ineligible).not.toHaveProperty('result');
        expect(ineligible).not.toHaveProperty('details.teams');
    });

    it('serves a full Review page and its continuation through authenticated HTTP', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const ids = Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 + 1 }, () => randomUUID());
        await db.artifact.createMany({ data: ids.map(id => ({ id, accountId: owner.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() })) });
        await db.reviewMetadata.createMany({ data: ids.map(artifactId => ({ artifactId,
            subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: new Date() })) });
        const request = async (cursor?: string) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${token}` }, payload: { limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ...(cursor ? { cursor } : {}) } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json());
        };
        const first = await request();
        expect(first.items).toHaveLength(ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
        expect(first.cursor).toEqual(expect.any(String));
        const second = await request(first.cursor!);
        expect(second.items).toHaveLength(1);
        expect(second.cursor).toBeNull();
        expect(new Set([...first.items, ...second.items].map(row => row.reviewId))).toEqual(new Set(ids));
    });

    it.each(['plain', 'e2ee'] as const)('seals captured PR identities at Start and keeps the original title on a new round (%s)', async encryptionMode => {
        const rotated = encryptionMode === 'e2ee' ? await createRotatedE2eeAccount() : null;
        const accountId = rotated?.accountId ?? (await db.account.create({ data: { encryptionMode } })).id;
        const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const encryption = rotated ? { type: 'dataKey' as const, publicKey: rotated.retiredContent.publicKey,
            machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot } : null;
        const freshStore = () => createCredentialedAccountArtifactStore({ token, encryption });
        const freshRecords = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(freshStore()));
        const title = 'Rename the settings panel';
        const errorCode = 'resource_forbidden';
        const desktop = { providerId: 'github', repository: 'acme/desktop', number: 17 };
        const web = { providerId: 'github', repository: 'acme/web', number: 29 };
        const machineId = randomUUID();
        const target = { kind: 'machine', machineId, project: { machineId, directory: harness.baseDir } } as const;
        const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true,
            callerPermissionMode: 'read-only', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } as const;
        const desktopStart = { id: '1'.repeat(64), head: 'a'.repeat(40), title };
        const webStart = { id: '2'.repeat(64), head: 'b'.repeat(40), title };
        const desktopReplay = { id: '3'.repeat(64), head: 'd'.repeat(40), title: 'The PR title changed after Start' };
        let desktopCapture = desktopStart;
        const capturedIds: string[] = [];

        await runWithServerHttpBaseUrl(origin, async () => {
            const executor = createActionExecutor({
                ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
                reviewRecords: freshRecords,
                // The remote Machine supplies SCM and Run responses. Action admission and Home writes run normally.
                scmActionExecute: async ({ actionId, input, context: captureContext }) => {
                    expect(actionId).toBe('scm.diffSummary.capture');
                    expect(captureContext.externalActionTarget).toEqual(target);
                    const capture = ScmComparisonCaptureInputSchema.parse(input);
                    expect(capture).toMatchObject({ cwd: harness.baseDir, projection: { kind: 'index' } });
                    expect(capture.comparisonId).toBeUndefined();
                    const locator = capture.source?.kind === 'pullRequest' ? capture.source.locator : undefined;
                    if (locator?.repository !== desktop.repository && locator?.repository !== web.repository) {
                        throw new Error('Expected the Review’s selected PR');
                    }
                    const observation = locator.repository === desktop.repository ? desktopCapture : webStart;
                    const base = 'c'.repeat(40);
                    const source = { kind: 'pullRequest' as const, locator: {
                        ...(locator.repository === desktop.repository ? desktop : web), baseOid: base, headOid: observation.head,
                    } };
                    expect(locator).toEqual(locator.repository === desktop.repository ? desktop : web);
                    const comparison = ScmComparisonSchema.parse({ id: observation.id, source,
                        repository: { rootPath: harness.baseDir }, endpoints: { before: base, after: observation.head },
                        pullRequest: { baseOid: base, title: observation.title },
                        inventory: { state: 'complete', reasons: [], files: [{
                            path: 'settings.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                            evidence: { state: 'deferred', reason: 'index_projection' }, occurrences: [],
                        }] } });
                    capturedIds.push(comparison.id);
                    return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison,
                        metadata: { source: comparison.source, sourceKey: comparison.id } });
                },
                reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex', enabled: true }] }),
                executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
                executionRunStart: async () => ({ ok: false, errorCode, error: 'Reviewer launch refused',
                    details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } }),
            });
            const start = async (locator: typeof desktop, reviewers: Parameters<typeof readReviewStartActionResultV1>[1]['reviewers']) => {
                const result = await executor.execute('review.start', { target: { kind: 'detached' }, cwd: harness.baseDir,
                    source: { kind: 'pullRequest', locator }, instructions: 'Review the PR.', reviewers },
                { ...context, externalActionTarget: target });
                if (!result.ok) throw new Error(result.error);
                const receipt = readReviewStartActionResultV1(result.result, { reviewers });
                if (receipt.kind !== 'native' || !receipt.reviewRound) throw new Error('Expected the admitted Review');
                return receipt.reviewRound.reviewId;
            };
            const desktopId = await start(desktop, [{ kind: 'person', principal: { kind: 'account', accountId }, required: true }]);
            const webId = await start(web, [{ kind: 'engine', engineId: 'codex' }]);
            const reviewIds = [desktopId, webId];
            const authorization = { authorization: `Bearer ${token}` };
            const list = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: authorization, payload: { reviewIds } });
            expect(list.statusCode).toBe(200);
            expect(new Map(ReviewListResponseV1Schema.parse(list.json()).items.map(row => [row.reviewId, row.state])))
                .toEqual(new Map([[desktopId, 'completed'], [webId, 'failed']]));
            const detail = await app.inject({ method: 'POST', url: '/v1/reviews/get', headers: authorization, payload: { reviewId: webId } });
            expect(detail.statusCode).toBe(200);
            for (const response of [list, detail]) {
                expect(response.body).not.toContain(title);
                expect(response.body).not.toContain(errorCode);
                expect(response.body).not.toContain(desktop.repository);
                expect(response.body).not.toContain(web.repository);
            }
            expect((await freshRecords().read(webId))?.rounds[0]?.reviewerOutcomes?.[0]?.reason?.errorCode).toBe(errorCode);
            desktopCapture = desktopReplay;
            expect(await executor.execute('review.new_round', { reviewId: desktopId }, context)).toMatchObject({
                ok: true, result: { reviewRound: { reviewId: desktopId, roundOrdinal: 2 }, comparisonId: desktopReplay.id },
            });
            expect(capturedIds).toEqual([desktopStart.id, webStart.id, desktopReplay.id]);
            const reopened = await freshRecords().read(desktopId);
            expect(reopened?.rounds.map(round => round.comparisonId)).toEqual([desktopStart.id, desktopReplay.id]);
            expect(reopened?.rounds[1]).toMatchObject({ reviewedHead: desktopReplay.head,
                comparisonCapture: { target, input: { comparisonId: desktopReplay.id } } });
            const headers = await freshStore().readHeaders(reviewIds, { prepareRecipients: false });
            expect(headers.map(header => header.status === 'fulfilled' ? header.value?.header.title : header.reason)).toEqual([
                '#17 Rename the settings panel · acme/desktop', '#29 Rename the settings panel · acme/web',
            ]);
        });
    });

    it('finds detached Reviews by their origin Run across rounds using only the Review audience', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const receiver = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (id: string) => auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const ownerToken = await tokenFor(owner.id);
        const receiverToken = await tokenFor(receiver.id);
        const endedAt = new Date();
        const run = await db.automationRun.create({ data: { accountId: owner.id, linkedAccountId: owner.id,
            originKind: 'direct', causeKind: null, state: 'succeeded', workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: {} }),
            scheduledAt: endedAt, dueAt: endedAt, finishedAt: endedAt } });
        const machineId = randomUUID();
        const target = { kind: 'machine', machineId, project: { machineId, directory: harness.baseDir } } as const;
        const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true,
            callerPermissionMode: 'read-only', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } as const;
        const baseOid = 'c'.repeat(40);
        const firstHead = 'a'.repeat(40);
        const latestHead = 'b'.repeat(40);
        const storeFor = (token: string) => createCredentialedAccountArtifactStore({ token, encryption: null });
        const recordsFor = (token: string) => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(storeFor(token)));
        const executorFor = (token: string) => createActionExecutor({
            ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
            reviewRecords: () => recordsFor(token),
            // SCM capture crosses the remote Machine boundary. Artifact creation and list requests use mounted Home routes.
            scmActionExecute: async ({ input }) => {
                const { source } = ScmComparisonCaptureInputSchema.parse(input);
                if (source?.kind !== 'revisionRange') throw new Error('Expected the selected revision pair');
                const comparison = ScmComparisonSchema.parse({ id: source.headOid.padEnd(64, '0'), source,
                    repository: { rootPath: harness.baseDir }, endpoints: { before: source.baseOid, after: source.headOid },
                    inventory: { state: 'complete', reasons: [], files: [{
                        path: 'settings.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                        evidence: { state: 'deferred', reason: 'index_projection' }, occurrences: [],
                    }] } });
                return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison,
                    metadata: { source: comparison.source, sourceKey: comparison.id } });
            },
            executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
        });
        const reviewersFor = (accountId: string) => [{ kind: 'person' as const, principal: { kind: 'account' as const, accountId }, required: true }];
        const start = (executor: ReturnType<typeof executorFor>, accountId: string, headOid: string, originRunId?: string) =>
            executor.execute('review.start', { target: { kind: 'detached' }, cwd: harness.baseDir,
                source: { kind: 'revisionRange', baseOid, headOid }, instructions: 'Review the experiment.', reviewers: reviewersFor(accountId),
                ...(originRunId === undefined ? {} : { originRunId }) }, { ...context, externalActionTarget: target });
        const list = async (token: string, limit = 10, cursor?: string) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: { authorization: `Bearer ${token}` },
                payload: { originRunId: run.id, limit, ...(cursor === undefined ? {} : { cursor }) } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json());
        };

        await runWithServerHttpBaseUrl(origin, async () => {
            const executor = executorFor(ownerToken);
            const create = async (headOid: string, originRunId?: string) => {
                const result = await start(executor, owner.id, headOid, originRunId);
                if (!result.ok) throw new Error(result.error);
                const receipt = readReviewStartActionResultV1(result.result, { reviewers: reviewersFor(owner.id) });
                if (receipt.kind !== 'native' || !receipt.reviewRound) throw new Error('Expected the admitted Review');
                return receipt.reviewRound.reviewId;
            };
            const first = await create(firstHead, run.id);
            const latest = await create(latestHead, run.id);
            const repeated = await create(latestHead, run.id);
            const unrelated = await create(latestHead);
            // Make keyset order independent of the test clock's resolution.
            for (const [index, id] of [first, latest, repeated, unrelated].entries()) {
                await db.artifact.update({ where: { id }, data: { updatedAt: new Date(index + 1) } });
            }
            expect.soft((await list(ownerToken)).items.map(item => item.reviewId)).toEqual([repeated, latest, first]);
            expect(await executor.execute('review.new_round', { reviewId: first }, context)).toMatchObject({
                ok: true, result: { reviewRound: { reviewId: first, roundOrdinal: 2 } },
            });
            const page = await list(ownerToken, 1);
            expect(page.items).toMatchObject([{ reviewId: first, currentRoundOrdinal: 2, state: 'completed',
                sourceSessionId: null, workflowRunId: null }]);
            expect(page.items[0]).not.toHaveProperty('originRunId');
            expect(page.items[0]).not.toHaveProperty('reviewedHead');
            expect(page.cursor).toEqual(expect.any(String));
            const continuation = await list(ownerToken, 2, page.cursor ?? undefined);
            expect(continuation).toMatchObject({ items: [{ reviewId: repeated }, { reviewId: latest }], cursor: null });
            expect((await recordsFor(ownerToken).read(first))?.rounds[0]?.reviewedHead).toBe(firstHead);
            expect((await recordsFor(ownerToken).read(latest))?.rounds[0]?.reviewedHead).toBe(latestHead);

            const spaceId = randomUUID();
            const pin = await app.inject({ method: 'POST', url: '/v2/session-organization/resource-space-memberships',
                headers: { authorization: `Bearer ${ownerToken}` }, payload: { resourceKind: 'artifact', resourceId: unrelated, operation: 'add', spaceId } });
            expect(pin.statusCode, pin.body).toBe(200);
            const mixed = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: { authorization: `Bearer ${ownerToken}` },
                payload: { originRunId: run.id, state: 'completed', spaceId, spaceMembershipMode: 'filter_or_manual' } });
            expect(mixed.statusCode, mixed.body).toBe(200);
            expect(ReviewListResponseV1Schema.parse(mixed.json()).items.map(item => item.reviewId)).toEqual([first, unrelated, repeated, latest]);

            const otherExecutor = executorFor(receiverToken);
            for (const inaccessible of [run.id, randomUUID()]) {
                expect.soft(await start(otherExecutor, receiver.id, firstHead, inaccessible)).toMatchObject({
                    ok: false, errorCode: 'run_not_found', effectAttempted: false,
                });
            }
            expect.soft(await db.artifact.count({ where: { accountId: receiver.id } })).toBe(0);
            expect(await list(receiverToken)).toEqual({ items: [], cursor: null });

            await makeShareEligibleForTest(owner.id, receiver.id);
            expect(await storeFor(ownerToken).accessGrants.set({ artifactId: latest,
                principal: { kind: 'account', accountId: receiver.id }, accessLevel: 'view' })).toMatchObject({ changed: true });
            expect((await list(receiverToken)).items.map(item => item.reviewId)).toEqual([latest]);
            const readSource = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: { authorization: `Bearer ${receiverToken}` }, payload: { operation: 'get', runId: run.id } });
            expect(readSource.statusCode, readSource.body).toBe(404);
            expect(readSource.json()).toEqual({ error: 'run_not_found' });
            expect(await db.automationRun.findUnique({ where: { id: run.id } })).toEqual(run);

            await db.automationRun.delete({ where: { id: run.id } });
            expect((await list(ownerToken)).items.map(item => item.reviewId)).toEqual([first, repeated, latest]);
            expect((await list(receiverToken)).items.map(item => item.reviewId)).toEqual([latest]);
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps own and requester Reviews of one shared Session listed across settle, a second round and reload until access ends (%s)', async mode => {
        const person = async () => {
            const rotated = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
            const accountId = rotated?.accountId ?? (await db.account.create({ data: { encryptionMode: mode } })).id;
            const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const credentials = { token, encryption: rotated ? { type: 'dataKey' as const, publicKey: rotated.retiredContent.publicKey,
                machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot } : null };
            // Every call opens a new store, so each read is a reload.
            const store = () => createCredentialedAccountArtifactStore(credentials);
            const records = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(store()));
            const list = async () => {
                const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                    headers: { authorization: `Bearer ${token}` }, payload: {} });
                expect(response.statusCode, response.body).toBe(200);
                const rows = ReviewListResponseV1Schema.parse(response.json()).items;
                return Promise.all(rows.map(async row => ({ round: row.currentRoundOrdinal, state: row.state,
                    title: (await records().read(row.reviewId))?.title })));
            };
            return { accountId, credentials, store, records, list };
        };
        const [owner, requester, viewer, outsider] = [await person(), await person(), await person(), await person()];
        const session = await db.session.create({ data: { accountId: owner.accountId, tag: randomUUID(), metadata: '{}', encryptionMode: mode } });
        await db.sessionGrant.create({ data: { sessionId: session.id, principalKind: 'account', accountId: requester.accountId,
            createdByAccountId: owner.accountId, accessLevel: 'edit' } });
        await makeShareEligibleForTest(requester.accountId, [owner.accountId, viewer.accountId]);

        await runWithServerHttpBaseUrl(origin, async () => {
            // The requester's Run holds the requester's own credentials, not the Session owner's.
            const requesterPorts = bindRequesterReviewRunPorts({ bootstrap: { credentials: requester.credentials, serverHttpBaseUrl: origin,
                attribution: { serverId: origin, accountId: requester.accountId, machineId: randomUUID(), installationId: randomUUID() } } });
            if (!requesterPorts) throw new Error('Expected requester Review ports');
            type Records = typeof requesterPorts.reviewRecords;
            const oldHead = 'a'.repeat(40), currentHead = 'b'.repeat(40);
            const machineId = randomUUID();
            const locator = { providerId: 'github', repository: 'example/repo', number: 17 };
            const sourceAction = {
                action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' },
                input: { owner: 'example', repo: 'repo', pullNumber: 17 },
            };
            const runRound = async (records: Records, reviewId: string, title: string, round: { newRound?: true }, whileRunning: () => Promise<void>) => {
                const reviewedHead = round.newRound ? currentHead : oldHead;
                const comparisonId = reviewedHead.padEnd(64, '0');
                const { reviewRound, updateHandle } = await records.start({ reviewId, title, subjectKind: 'comparison', sourceKind: 'direct',
                    sourceSessionId: session.id, reviewerIds: ['reviewer'], startedAt: Date.now(), ...round,
                    reviewedHead, comparisonId, comparisonCapture: {
                        target: { kind: 'machine', machineId },
                        input: { cwd: harness.baseDir, sessionId: session.id, comparisonId,
                            source: { kind: 'pullRequest', locator: { ...locator, headOid: reviewedHead, sourceAction } } },
                    } });
                const run = { kind: 'execution' as const, runId: randomUUID(), machineId: randomUUID(), sessionId: session.id };
                await records.linkExecutionRun({ ...reviewRound, run, updateHandle });
                await whileRunning();
                await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: Date.now(), runs: [run],
                    reviewerOutcomes: [{ key: 'reviewer', outcome: 'completed', reviewOutcome: 'complete', runId: run.runId,
                        materialization: { kind: 'complete' } }] });
            };
            const own = (round: number, state = 'completed') => ({ round, state, title: 'Owner review' });
            const requested = (round: number, state = 'completed') => ({ round, state, title: 'Requested review' });
            const expectList = async (who: typeof owner, rows: readonly ReturnType<typeof own>[]) => {
                const actual = await who.list();
                expect(actual).toHaveLength(rows.length);
                expect(actual).toEqual(expect.arrayContaining([...rows]));
            };
            const ownId = randomUUID(), requestedId = randomUUID();

            await runRound(owner.records(), ownId, 'Owner review', {}, () => expectList(owner, [own(1, 'running')]));
            await expectList(owner, [own(1)]);
            await runRound(requesterPorts.reviewRecords, requestedId, 'Requested review', {}, () => expectList(requester, [requested(1, 'running')]));
            // A shared Session shares neither person's Review.
            await expectList(requester, [requested(1)]);
            await expectList(owner, [own(1)]);
            for (const stranger of [viewer, outsider]) await expectList(stranger, []);

            const { accessGrants } = requester.store();
            const share = (accountId: string, accessLevel: 'view' | 'edit') => accessGrants.set({ artifactId: requestedId,
                principal: { kind: 'account', accountId }, accessLevel });
            expect(await share(viewer.accountId, 'view')).toMatchObject({ changed: true });
            expect(await share(owner.accountId, 'edit')).toMatchObject({ changed: true });
            await expectList(viewer, [requested(1)]);
            await expectList(owner, [own(1), requested(1)]);

            // The edit receiver runs the requester's second round; the owner runs their own.
            await runRound(owner.records(), requestedId, 'Requested review', { newRound: true }, () => expectList(viewer, [requested(2, 'running')]));
            await runRound(owner.records(), ownId, 'Owner review', { newRound: true }, () => expectList(owner, [own(2, 'running'), requested(2)]));
            await expectList(owner, [own(2), requested(2)]);
            await expectList(requester, [requested(2)]);
            await expectList(viewer, [requested(2)]);
            await expectList(outsider, []);

            const readCurrentHead = vi.fn(async () => ({
                success: true as const, observation: { kind: 'pullRequestHead', locator, headOid: currentHead },
            }));
            const readRound = (who: typeof owner, roundOrdinal: number) => {
                const executor = createActionExecutor({
                    ...createAccountServerActionDeps({
                        token: who.credentials.token, credentials: who.credentials, serverId: origin, serverHttpBaseUrl: origin,
                        installedReviewCredentials: owner.credentials,
                    }),
                    // The comparison computer is the external boundary in this Home fixture.
                    scmActionExecute: async ({ actionId, input, context }) => {
                        expect(actionId).toBe('scm.diffSummary.capture');
                        expect(context.runtimeAccountId).toBe(who.accountId);
                        expect(context.externalActionTarget).toEqual({ kind: 'machine', machineId });
                        expect(input).toMatchObject({ cwd: harness.baseDir, sessionId: session.id, projection: { kind: 'pullRequestHead' },
                            source: { kind: 'pullRequest', locator: { ...locator, sourceAction } } });
                        expect(input).not.toHaveProperty('comparisonId');
                        return readCurrentHead();
                    },
                });
                return readCliReviewRoundEvidence({ reviewId: requestedId, roundOrdinal }, {
                    credentials: who.credentials,
                    serverHttpBaseUrl: origin,
                    context: { surface: 'cli', authority: 'present_user', serverId: origin,
                        runtimeAccountId: who.accountId, bypassApprovals: true },
                    execute: (actionId, input, context) => executor.execute(actionId, input, context),
                });
            };
            await db.reviewRequestedReviewer.create({ data: { reviewId: requestedId, roundOrdinal: 2,
                principalKey: `account:${requester.accountId}`, principal: { kind: 'account', accountId: requester.accountId }, required: true,
                eligibleAccounts: { create: { accountId: requester.accountId } } } });
            const old = await readRound(requester, 1);
            const current = await readRound(requester, 2);
            expect(old).toMatchObject({ admitted: true, record: { reviewId: requestedId, rounds: [{ ordinal: 1, reviewedHead: oldHead }] },
                facts: { roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false } });
            expect(current).toMatchObject({ admitted: true, record: { reviewId: requestedId, rounds: [{ ordinal: 2, reviewedHead: currentHead }] },
                facts: { roundOrdinal: 2, requiredRepliesSettled: false, changesRequested: false, hasOpenFinding: false },
                subject: { source: { kind: 'pullRequest', locator: { ...locator, headOid: currentHead } } } });
            if (!old.admitted || !current.admitted) throw new Error('Review round read failed');
            expect(projectReviewResultEvidenceV1(old).kind).toBe('changed');
            expect(projectReviewResultEvidenceV1(current).kind).toBe('checked');
            readCurrentHead.mockRejectedValueOnce(new Error('Computer disconnected'));
            const offline = await readRound(requester, 1);
            expect(offline).toMatchObject({ admitted: true, facts: old.facts });
            expect(offline).not.toHaveProperty('subject');
            await expect(readRound(outsider, 1)).resolves.toEqual({
                address: { reviewId: requestedId, roundOrdinal: 1 }, admitted: false, reason: 'review_not_found',
            });
            await expect(readRound(requester, 3)).resolves.toEqual({
                address: { reviewId: requestedId, roundOrdinal: 3 }, admitted: false, reason: 'review_round_not_admitted',
            });
            expect(readCurrentHead).toHaveBeenCalledTimes(3);

            await expect(runRound(viewer.records(), requestedId, 'Requested review', { newRound: true }, async () => {})).rejects.toThrow();

            for (const receiver of [viewer, owner]) {
                expect(await accessGrants.remove({ artifactId: requestedId, principal: { kind: 'account', accountId: receiver.accountId } }))
                    .toMatchObject({ changed: true });
                expect(await receiver.records().read(requestedId)).toBeNull();
            }
            await expectList(viewer, []);
            await expectList(owner, [own(2)]);
            await expectList(requester, [requested(2)]);
        });
    });

    it('consumes retained Account PR occurrences through production holds and actual Review HTTP starts', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: null };
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({ accountId: owner.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: harness.baseDir, happyHomeDir: harness.baseDir }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        const metadata = { path: harness.baseDir, machineId, host: 'fixture' };
        const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
        if (!ownerMetadata.ok) throw new Error('Expected canonical Session owner metadata');
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata)) } });
        await runWithServerHttpBaseUrl(origin, async () => {
            let childActions: ReturnType<typeof createPluginInvocationActionsService>;
            const source = await createTriagePullRequestReviewActionTestkit({ executeReview: async input =>
                childActions.execute('review.start', projectNativeJsonValueForTransport(input)) });
            // Native SCM is outside this HTTP fixture. Retained comparisons are
            // exact-Machine reads; only a fresh live capture writes the Session.
            const nativeScm = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
                expect(request.machineId).toBe(machineId);
                if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) throw new Error(`unexpected_machine_effect:${request.method}`);
                const envelope = TargetedActionRpcRequestV1Schema.parse(request.request);
                expect(envelope.target).toEqual({ kind: 'machine', machineId,
                    project: { machineId, directory: harness.baseDir } });
                const input = ScmComparisonCaptureInputSchema.parse(envelope.input);
                expect(input.sessionId).toBe(session.id);
                if (input.comparisonId) expect(request.authorization).toBeUndefined();
                else expect(request.authorization).toEqual({ kind: 'session.write', sessionId: session.id });
                const captured = await source.context.services.actions.execute('scm.diffSummary.capture', projectNativeJsonValueForTransport(input));
                if (!captured || typeof captured !== 'object' || !('comparison' in captured)) throw new Error('Missing native comparison');
                const comparison = ScmComparisonSchema.parse(captured.comparison);
                if (input.comparisonId) expect(comparison.id).toBe(input.comparisonId);
                return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison,
                    metadata: { source: comparison.source, sourceKey: comparison.id } });
            });
            onTestFinished(() => nativeScm.mockRestore());
            const caller = createPluginActionCallerMaterializationFixture(PLUGIN_MANIFEST.id, { machineId });
            const occurrenceId = createPluginRuntimeOccurrenceId(PLUGIN_MANIFEST.id);
            const definitions = PLUGIN_MANIFEST.contributes.actions.map(action => ActionDefinitionV1Schema.parse({
                kindVersion: 1, id: `${PLUGIN_MANIFEST.id}/actions/${action.id}`, title: resolvePluginLocalizedStringV2Text(action.title),
                description: null, safety: action.dangerLevel === 'safe' ? 'safe' : 'danger', placements: [], slash: null, bindings: null,
                examples: null, surfaces: { agent: true }, inputHints: null, inputSchema: action.inputSchema, outputSchema: action.resultSchema,
            }));
            const executor = createCliActionExecutor({ token, credentials, sessionId: session.id, mode: 'plain', ctx: null,
                serverId: origin, serverHttpBaseUrl: origin, pluginActionExecutionOwner: 'current_process',
                accountServerActionDeps: createAccountServerActionDeps({ token, credentials, machineId,
                    serverId: origin, serverHttpBaseUrl: origin }),
                listContributedActionDefinitions: () => definitions,
                resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: origin }),
                invokeContributedAction: async request => {
                    childActions = createPluginInvocationActionsService({ seed: {
                        plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                        contribution: { id: request.action.localId, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${request.action.localId}` },
                        occurrenceId, sourceCustody: { kind: 'development', registeredRootId: 'triage-root-1' },
                        surface: 'agent', initiatingActionCaller: request.context.actionCaller, approvalContext: request.context,
                        resolveCurrentPluginMaterializationRef: caller.resolveCurrentPluginMaterializationRef,
                        signal: request.signal ?? new AbortController().signal, isOccurrenceCurrent: () => true,
                    }, actionExecutor: executor,
                    invokeContributedAction: async () => { throw new Error('No nested contributed Action'); } });
                    return { ok: true, result: await source.invoke(request.action.localId, projectNativeJsonValueForTransport(request.input)) };
                },
                // The SCM operation is the source's native/process boundary. Its
                // real Triage preparation, Action executor and Review port stay on path.
                runtimeActionExecute: async request => {
                    if (request.actionId !== 'scm.diffSummary.capture') throw new Error(`unexpected_native_effect:${request.actionId}`);
                    return source.context.services.actions.execute('scm.diffSummary.capture', projectNativeJsonValueForTransport(request.input));
                },
            });
            const event = { pluginId: 'example.forge', localId: 'pull-request' };
            const definition = createPullRequestReviewWorkflowV1(event);
            const { v: _version, reviewTarget, ...saved } = source.savedInput;
            const people = [{ kind: 'person', principal: { kind: 'account', accountId: owner.id }, required: true }];
            const selectedWorkspace = { serverId: origin, machineId, rootPath: harness.baseDir };
            source.preparedWorkspace.repositoryPath = harness.baseDir;
            const inputs = { ...saved, request: { ...saved.request, workspace: selectedWorkspace },
                prepareReviewWorkspaceSelection: { ...saved.prepareReviewWorkspaceSelection, input: {
                    ...saved.prepareReviewWorkspaceSelection.input, workspace: selectedWorkspace } }, sessionId: session.id,
                quickReview: { reviewers: people, instructions: 'Quick composition' },
                standardReview: { reviewers: people, instructions: 'Standard composition' } };
            const automation = await createAutomation({ accountId: owner.id, input: {
                automationId: randomUUID(), name: 'PR occurrence persistence', enabled: true, triggers: [], assignments: [{ machineId }],
                executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: 'plain', v: { workspace: { directory: harness.baseDir }, executionTarget: { kind: 'session' },
                        inlineDefinition: definition, inputs } } }),
            } });
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            await db.automationTrigger.create({ data: { id: triggerId, automationId: automation.id, kind: 'pluginEvent', enabled: true,
                eventPluginId: event.pluginId, eventLocalId: event.localId, sourceSelectorId, sourceContractVersion: 1,
                observationTransport: 'checkpointedPull', watcherMachineId: machineId, watcherMachineInstallationId: installationId,
                watcherPluginId: event.pluginId, watcherMaterializationId: 'selected-pr-source',
                // Its person chose their own approval settings for Runs from this event.
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent', eventRef: event, sourceSelectorId },
                    definition: { v: 1, sourceInstanceId: 'selected-pr-source', sourceConfig: {}, displayLabel: 'acme/widgets', filter: null,
                        maximumObservationAgeMs: null, defaultApprovalProfileId: null } })) } });
            const admit = async (association: 'external' | 'unknown' | 'internal', headSha: string, number: number) => {
                const nativeAssociation = association === 'internal' ? 'MEMBER' : association === 'external' ? 'CONTRIBUTOR' : undefined;
                const normalized = normalizeGithubRepositoryEventForAutomation({ ...capturedRepositoryPullRequestEvent, payload: {
                    ...capturedRepositoryPullRequestEvent.payload, pull_request: { ...capturedRepositoryPullRequestEvent.payload.pull_request,
                        number, author_association: nativeAssociation,
                        head: { ...capturedRepositoryPullRequestEvent.payload.pull_request.head, sha: headSha,
                            // Only a fork waits; a branch of the repository itself starts, whoever opened the pull request.
                            ...(association === 'internal' ? {} : { repo: { id: 88, name: 'widgets', url: 'https://api.github.com/repos/fork-owner/widgets' } }) } },
                } }, { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
                GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle).observation;
                if (!normalized || !('pullRequest' in normalized.payload)) throw new Error('Missing native PR occurrence');
                // The selected source/SCM adapter boundary is the same canonical
                // testkit as the PR coordinator suite, retaining native author/head facts.
                const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef: event, sourceSelectorId,
                    occurrenceId: randomUUID(), occurredAt: Date.now(), payload: { pullRequest: normalized.payload.pullRequest,
                        reviewTarget: { ...reviewTarget, entryRef: { ...reviewTarget.entryRef, entryId: String(number) },
                            comparisonSource: { ...reviewTarget.comparisonSource, locator: { ...reviewTarget.comparisonSource.locator, number, headOid: headSha } } } } });
                const frozen = JSON.stringify({ t: 'plain', v: AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...evidence,
                    sourceInstanceId: 'selected-pr-source', sourceContractVersion: 1, observationReceivedAt: Date.now(),
                    filter: { version: null, result: 'matched' } }) });
                const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: owner.id, automationId: automation.id,
                    now: new Date(), triggerEvidenceEnvelope: frozen,
                    executionTriggerEvidenceEnvelope: frozen, cause: { kind: 'trigger', triggerId, triggerRevision: 0,
                        triggerKind: 'pluginEvent', occurredAt: evidence.occurredAt,
                        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), evidence: { eventRef: event, sourceSelectorId } } }));
                if (admitted.kind !== 'admitted') throw new Error(JSON.stringify(admitted));
                return admitted.run.id;
            };
            const storage = createWorkflowRunStorageClient({ token, machineId, serverHttpBaseUrl: origin,
                createPublisherHeader: async ({ path, body }) => createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId, installationId, path, body, nonce: randomUUID() }) });
            const encryption = async () => {
                const witness = await fetchAutomationAccountCurrentnessWitnessTx(db, owner.id);
                if (!witness) throw new Error('Missing actual Account currentness');
                return { kind: 'available' as const, witness };
            };
            const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: { diagnosticsByPluginId: {}, loadedPlugins: [{ pluginId: PLUGIN_MANIFEST.id,
                    pluginRootPath: harness.baseDir, manifestPath: `${harness.baseDir}/plugin.json`,
                    daemonEntryPath: null, devDaemonEntryPath: null,
                    sourceSpec: { kind: 'path', locator: harness.baseDir, trustPolicy: 'local_trusted', installPolicy: 'link' },
                    manifest: normalizePluginManifestV2(PLUGIN_MANIFEST) }] }, provenance: 'first_party',
            }));
            const projection = buildPluginWorkflowMaterializationProjectionV2({ generation: 1,
                registry: { ...registry, occurrenceIdsByPluginId: { [PLUGIN_MANIFEST.id]: occurrenceId } } });
            const materializer = createWorkflowMaterializationHostV1({ serverId: origin,
                readAuthorizedSession: async () => { throw new Error('No Session leaf'); }, isHomeEquivalent: id => id === origin,
                callMachineAction: async ({ method, request }) => {
                    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                        return { protocolVersion: 1, projection };
                    }
                    if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                        const identity = (request as { qualifiedActionId: string }).qualifiedActionId;
                        const action = PLUGIN_MANIFEST.contributes.actions.find(item => `${PLUGIN_MANIFEST.id}/${item.id}` === identity);
                        if (action) return { ok: true, inputSchema: action.inputSchema, outputSchema: action.resultSchema };
                    }
                    throw new Error(`No native leaf admission:${method}`);
                },
                readRoleSelection: async () => { throw new Error('No Role selection'); }, readLaunchProfile: async () => null,
                readWorkflowDefinition: async () => { throw new Error('The admitted definition is inline'); },
                readHostActionContract: async id => { const action = definitions.find(item => item.id === id);
                    return action ? freezeWorkflowActionContractV1(action) : null; },
            });
            const context = (input: Parameters<typeof buildWorkflowActionContext>[0]) => ({ ...buildWorkflowActionContext(input),
                serverId: origin, bypassApprovals: true, defaultSessionMachineId: machineId,
                externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: harness.baseDir } } });
            const coordinate = createProductionWorkflowRunCoordinator({ token, accountId: owner.id, machineId, storage,
                resolveAccountEncryption: encryption, isAcceptedAuthorizationCurrent: createCredentialedWorkflowAcceptedAuthorizationCurrentness({
                    credentials, accountId: owner.id, serverId: origin, serverHttpBaseUrl: origin }),
                resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user' }),
                resolveMaterializationHost: async target => ({ ...await materializer({ ...target, machineId }),
                    admitLeaf: async () => { throw new Error('No native leaf'); } }),
                prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
                    inspectLocation: async () => null }),
                workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                execution: { credentials, serverId: origin,
                    machineAdmissionTransport: async () => { throw new Error('No native Session admission'); },
                    resolveExistingSessionConversation: async () => null,
                    detachedRun: { actionExecutor: executor, buildActionContext: context },
                    action: { executor, buildContext: async input => context(input),
                        observeRun: async () => { throw new Error('Human-only Review has no native Run'); } } },
            });
            const claim = async (expectedRunId: string): Promise<WorkflowClaimForCoordination> => {
                const claimed = toAutomationV3WorkerClaimResponse(await claimAutomationRun({ accountId: owner.id, machineId,
                    leaseDurationMs: 30_000, scope: 'workflow' }), owner.id);
                expect(claimed.run?.id).toBe(expectedRunId);
                if (!claimed.run || !claimed.automation || !claimed.accountCurrentness || !claimed.run.executionInputEnvelope) throw new Error('Missing real claim');
                return { runId: claimed.run.id, automationId: claimed.run.automationId, automationName: claimed.automation.name,
                    attempt: claimed.run.attempt, expectedRevision: claimed.run.revision, accountCurrentness: claimed.accountCurrentness,
                    definitionEnvelope: claimed.run.executionInputEnvelope, acceptedEnvelope: claimed.run.workflowAcceptedSnapshotEnvelope,
                    workflowDefinitionId: claimed.automation.workflowDefinitionId, scopeSessionId: claimed.automation.scopeSessionId,
                    causeWorkDepth: claimed.run.causeWorkDepth, automationEvidenceEnvelope: claimed.run.automationEvidenceEnvelope,
                    triggerDefinitionEnvelope: claimed.run.triggerDefinitionEnvelope,
                    automationCause: claimed.run.cause };
            };
            const first = await claim(await admit('external', TESTKIT_OBSERVED_REVISION.headSha, 17));
            const firstResult = await coordinate(first);
            expect(firstResult, JSON.stringify(firstResult)).toMatchObject({ state: 'waiting_for_review' });
            const headB = 'e'.repeat(40);
            const second = await claim(await admit('unknown', headB, 17));
            expect(await coordinate(second)).toMatchObject({ state: 'waiting_for_review' });
            expect(source.events).toEqual([]);
            expect(source.prepareInputs).toEqual([]);
            expect(source.captureInputs).toEqual([]);
            expect(await db.reviewMetadata.count({ where: { artifact: { accountId: owner.id } } })).toBe(0);
            expect(await cancelAutomationRun({ accountId: owner.id, runId: first.runId })).toMatchObject({ state: 'cancelled' });
            expect(source.events).toEqual([]);
            const headC = 'f'.repeat(40);
            source.setRevision({ ...TESTKIT_OBSERVED_REVISION, headSha: headC, nativeRevision: 'head-c' });
            source.setPullRequestNumber(18);
            const third = await claim(await admit('internal', headC, 18));
            const thirdResult = await coordinate(third);
            expect(thirdResult, JSON.stringify(thirdResult)).toMatchObject({ state: 'succeeded' });
            const records = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(credentials)));
            const firstReview = await db.reviewWorkflowRun.findFirstOrThrow({ where: { runId: third.runId } });
            expect((await records().read(firstReview.reviewId))?.rounds[0]?.comparisonCapture).toMatchObject({
                input: { source: { kind: 'pullRequest', locator: { number: 18, headOid: headC } } } });
            const runs = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => owner.id, resolveEncryption: encryption,
                definitions: { get: async () => { throw new Error('No saved definition'); } }, normalizeAbsolutePath: path => path,
                randomBytes, storage });
            const held = await db.workflowRunInvocation.findFirstOrThrow({ where: { runId: second.runId, lifecycle: 'waiting_for_review' } });
            expect(await runs.execute({ actionId: 'workflow.run.invocations.complete_review', input: {
                runId: second.runId, invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision.toString(), mode: 'use_result',
            }, context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } })).toMatchObject({ disposition: 'completed' });
            source.setRevision({ ...TESTKIT_OBSERVED_REVISION, headSha: headB, nativeRevision: 'head-b' });
            source.setPullRequestNumber(17);
            const resumedResult = await coordinate(await claim(second.runId)).catch(error => {
                throw new Error('Approved PR head resume failed', { cause: error });
            });
            expect(resumedResult).toMatchObject({ state: 'succeeded' });
            const secondReview = await db.reviewWorkflowRun.findFirstOrThrow({ where: { runId: second.runId } });
            expect((await records().read(secondReview.reviewId))?.rounds[0]?.comparisonCapture).toMatchObject({
                input: { source: { kind: 'pullRequest', locator: { number: 17, headOid: headB } } } });
            expect(source.prepareInputs).toHaveLength(2);
            expect(await db.reviewMetadata.count({ where: { artifact: { accountId: owner.id } } })).toBe(2);
            const manual = await runAutomationNow({ accountId: owner.id, automationId: automation.id, idempotencyKey: randomUUID(),
                });
            if (!manual) throw new Error('Missing manual occurrence');
            const manualResult = await coordinate(await claim(manual.id)).catch(error => {
                throw new Error('Manual PR template start failed', { cause: error });
            });
            // The event template's active-PR branch has no event on a manual wake.
            // The separate manual PR workflow resolves its own selected target.
            expect(manualResult).toMatchObject({ state: 'succeeded' });
            expect(await db.workflowRunInvocation.count({ where: { runId: manual.id, lifecycle: 'failed' } })).toBe(0);
            expect(source.prepareInputs).toHaveLength(2);
            expect(await db.reviewMetadata.count({ where: { artifact: { accountId: owner.id } } })).toBe(2);
        });
    });

    it('reopens the verdict and panel members of a clean saved Review after its local Run is gone', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const machineId = 'saved-review-machine';
        const recordsFor = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
            createCredentialedAccountArtifactStore({ token, encryption: null })));
        const document = JSON.stringify({ ...roborevSavedDocument,
            job: { ...roborevSavedDocument.job, verdict: 'P' },
            structured_output: { ...roborevSavedDocument.structured_output, verdict: 'pass', findings: [] },
            panel: { ...roborevSavedDocument.panel, members: roborevSavedDocument.panel.members.map(member => ({ ...member, verdict: 'P' })) },
        });
        await runWithServerHttpBaseUrl(origin, async () => {
            const records = recordsFor();
            const admissions: ExecutionRunState[] = [];
            const actions = createActionExecutor({
                ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
                reviewRecords: () => records,
                // The selected Machine's inventory and RPC transport are the boundary; its decoder and Run host below are real.
                reviewEnginesList: async () => ({ items: [{ value: 'roborev', label: 'roborev', enabled: true,
                    capabilities: { structuredNarration: true, savedReviewImport: true } }] }),
                executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
                executionRunStart: async (sessionId, input, options) => {
                    expect(sessionId).toBeNull();
                    expect(options).toMatchObject({ targetMachineId: machineId, serverId: origin });
                    const request = ExecutionRunStartRequestSchema.parse(input);
                    const backendTarget = resolveExecutionRunRuntimeBackendTarget(request.backendTarget);
                    if (!backendTarget) throw new Error('Expected the admitted saved Review decoder');
                    const admission: ExecutionRunState = { runId: randomUUID(), callId: randomUUID(), sidechainId: randomUUID(),
                        sessionId, depth: 0, intent: 'review', backendId: resolveExecutionRunRuntimeBackendId(backendTarget), backendTarget,
                        instructions: request.instructions ?? '', permissionMode: request.permissionMode, retentionPolicy: request.retentionPolicy,
                        runClass: request.runClass, ioMode: request.ioMode, status: 'running', startedAtMs: Date.now(), intentInput: request.intentInput };
                    admissions.push(admission);
                    return { runId: admission.runId, callId: admission.callId, sidechainId: admission.sidechainId };
                },
            });
            const result = await actions.execute(REVIEW_IMPORT_ACTION_ID_V1,
                { engineId: 'roborev', document, machine: { machineId, serverId: origin } },
                { surface: 'cli', authority: 'present_user', runtimeAccountId: owner.id, serverId: origin, bypassApprovals: true });
            if (!result.ok) throw new Error(result.error);
            expect(admissions).toHaveLength(1);
            const run = admissions[0]!;
            const importedDocument = readSavedReviewDocument(run.intentInput);
            expect(importedDocument).toEqual(document);
            const receipt = readReviewStartActionResultV1(result.result, { reviewers: [{ kind: 'engine', engineId: 'roborev' }] });
            if (receipt.kind !== 'native') throw new Error('Expected the saved Review admission');
            const binding = ReviewRoundBindingV1Schema.parse(receipt.reviewRound);
            const activated = await createPluginTestkit({ manifest: ROBOREV_MANIFEST, module: { activate: activateRoborev } });
            const factory = activated.registration('agents', 'roborev')?.factory;
            if (!factory) throw new Error('Expected the RoboRev decoder registration');
            const runtime = await factory({ plugin: { id: ROBOREV_MANIFEST.id, version: ROBOREV_MANIFEST.version },
                agent: { id: 'roborev' }, signal: new AbortController().signal });
            const host = createNativeAgentExecutionRunHostRuntime({ runtime, savedReviewDocument: importedDocument,
                lease: { pluginId: ROBOREV_MANIFEST.id, pluginVersion: ROBOREV_MANIFEST.version, agentId: run.backendId,
                    localAgentId: 'roborev', occurrenceId: 'saved-review-fixture', isCurrent: () => true },
                options: { cwd: harness.baseDir, runId: run.runId, scope: 'detached', backendId: run.backendId,
                    permissionMode: 'read_only', start: { intent: 'review' } }, supportsResume: false });
            const messages: AgentMessage[] = [];
            host.subscribeMessages(message => messages.push(message));
            try {
                await host.provisionRuntime({ initialPrompt: 'Import Review' });
                await host.waitForTurnCompletion!();
            } finally {
                await host.dispose();
            }
            const rawText = messages.flatMap(message => message.type === 'model-output' ? [message.textDelta] : []).join('');
            const completion = ReviewProfile.onBoundedComplete({ start: run, rawText, finishedAtMs: Date.now() });
            expect(completion.status).toBe('succeeded');
            const comments = createReviewRunCommentService({ cwd: harness.baseDir, scope: { workspace: { machineId, path: harness.baseDir } },
                reviewRecords: records, execute: async () => { throw new Error('A clean result must not create a Review comment'); } });
            const runs = new Map([[run.runId, run]]);
            expect(await finishExecutionRun({ runId: run.runId,
                next: { status: 'succeeded', summary: completion.summary, finishedAtMs: Date.now() },
                toolResult: { output: completion.toolResultOutput, meta: completion.toolResultMeta ?? {} }, structuredMeta: completion.structuredMeta,
                runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'claude', sendAcp: async () => {},
                enqueueMarkerWrite: async (_id, write) => { await write(); }, terminalMarkerWritePromises: new Map(), reviewComments: comments })).toBe(true);
            runs.delete(run.runId);
            expect(await db.reviewComment.count({ where: { reviewId: binding.reviewId } })).toBe(0);
            const reopened = await recordsFor().read(binding.reviewId);
            expect(reopened).toMatchObject({ rounds: [{ state: 'completed', reviewerQuestionSummaries: [{
                runRef: { runId: run.runId }, extensions: { [ROBOREV_MANIFEST.id]: { verdict: 'pass', members: [
                    { jobId: 1, name: 'first', agent: 'codex', status: 'done', verdict: 'P' },
                    { jobId: 2, name: 'second', agent: 'codex', status: 'done', verdict: 'P' },
                ] } },
            }] }] });
        });
    });

    it.each(['completed', 'failed', 'cancelled'] as const)('reloads a direct %s empty Review after actual terminal settlement through authenticated HTTP', async outcome => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', seq: 7 } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const recordsFor = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
            createCredentialedAccountArtifactStore({ token, encryption: null })));
        await runWithServerHttpBaseUrl(origin, async () => {
            const records = recordsFor();
            const starts: ExecutionRunState[] = [];
            const executor = createActionExecutor({
                ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
                reviewRecords: () => records,
                // The daemon's inventory/start RPC is the OS process boundary; no vendor is launched.
                reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex', enabled: true,
                    capabilities: { structuredNarration: true } }] }),
                executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'clean-review-machine' }),
                executionRunStart: async (sessionId, input) => {
                    const request = ExecutionRunStartRequestSchema.parse(input);
                    const backendTarget = resolveExecutionRunRuntimeBackendTarget(request.backendTarget);
                    if (!backendTarget) throw new Error('Expected the admitted engine target');
                    const run: ExecutionRunState = { runId: randomUUID(), callId: randomUUID(), sidechainId: randomUUID(), sessionId,
                        depth: 0, intent: 'review', backendId: resolveExecutionRunRuntimeBackendId(backendTarget), backendTarget,
                        instructions: request.instructions ?? '', permissionMode: request.permissionMode,
                        retentionPolicy: request.retentionPolicy, runClass: request.runClass, ioMode: request.ioMode,
                        status: 'running', startedAtMs: Date.now(), intentInput: request.intentInput };
                    starts.push(run);
                    return { runId: run.runId, callId: run.callId, sidechainId: run.sidechainId };
                },
            });
            const started = await executor.execute('review.start', { sessionId: session.id, scope: 'repository',
                instructions: 'Review the repository.', reviewers: [{ kind: 'engine', engineId: 'codex' }] }, {
                surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true, defaultSessionId: session.id,
                callerPermissionMode: 'read-only', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                agentStartContext: { caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                    baseline: { machineId: 'clean-review-machine', directory: harness.baseDir }, roles: {}, ledSubtreeSessionIds: [],
                    workDepthLimit: 4, callerPermissionCeiling: 'read-only' },
            });
            expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
            if (!started.ok) throw new Error(started.error);
            const receipt = readReviewStartActionResultV1(started.result, { reviewers: [{ kind: 'engine', engineId: 'codex' }] });
            expect(receipt.kind).toBe('native');
            if (receipt.kind !== 'native') throw new Error('Expected the native Review admission receipt');
            const binding = ReviewRoundBindingV1Schema.parse(receipt.reviewRound);
            expect(starts).toHaveLength(1);
            const run = starts[0]!;
            expect(run.intentInput).toMatchObject({ reviewRound: binding, reviewRoundSettlement: 'execution' });
            const comments = createReviewRunCommentService({ cwd: harness.baseDir,
                scope: { workspace: { machineId: 'clean-review-machine', path: harness.baseDir } }, reviewRecords: records,
                execute: async () => { throw new Error('A clean result must not create a Review comment'); } });
            const payload = { reviewOutcome: 'complete', summary: 'No findings.', findings: [] };
            const completion = outcome === 'completed'
                ? ReviewProfile.onBoundedComplete({ start: run, rawText: JSON.stringify(payload), finishedAtMs: Date.now() }) : null;
            if (completion) expect(completion.status).toBe('succeeded');
            const status = outcome === 'completed' ? 'succeeded' : outcome;
            const runs = new Map([[run.runId, run]]);
            expect(await finishExecutionRun({ runId: run.runId,
                next: { status, summary: completion?.summary ?? outcome, finishedAtMs: Date.now(),
                    ...(outcome === 'failed' ? { error: { code: 'resource_forbidden', message: 'The native reviewer refused access.' } } : {}) },
                toolResult: { output: completion?.toolResultOutput ?? {}, meta: completion?.toolResultMeta ?? {} },
                structuredMeta: completion?.structuredMeta,
                runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'claude', sendAcp: async () => {},
                enqueueMarkerWrite: async (_id, write) => { await write(); }, terminalMarkerWritePromises: new Map(),
                reviewComments: comments })).toBe(true);
            expect(runs.get(run.runId)?.status).toBe(status);
            if (outcome === 'failed') expect(runs.get(run.runId)?.error?.code).toBe('resource_forbidden');
            expect(await db.reviewComment.count({ where: { reviewId: binding.reviewId } })).toBe(0);
            // Discard the port and Action executor: all following reads cross HTTP from fresh transport owners.
            expect(await recordsFor().read(binding.reviewId)).toMatchObject({ reviewId: binding.reviewId,
                rounds: [{ ordinal: 1, state: outcome, runs: [{ kind: 'execution', runId: run.runId }] }] });
            const listResponse = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${token}` },
                payload: { reviewIds: [binding.reviewId], includeRoundEvidence: [{ reviewId: binding.reviewId, roundOrdinal: 1 }] } });
            expect(listResponse.statusCode, listResponse.body).toBe(200);
            const [row] = ReviewListResponseV1Schema.parse(listResponse.json()).items;
            const envelope = row?.roundEvidence?.contentArtifact;
            if (!envelope) throw new Error('Expected the admitted Review content');
            const body = decodePlainArtifactStoredContent(envelope.body);
            if (!body || typeof body !== 'object' || !('body' in body) || typeof body.body !== 'string') {
                throw new Error('Expected the plain Review body');
            }
            const opened = openReviewArtifactV1({
                artifactId: envelope.id, header: ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(envelope.header)), body: body.body,
            });
            expect(projectReviewResultEvidenceV1({ address: { reviewId: binding.reviewId, roundOrdinal: 1 },
                admitted: true, record: opened, facts: row?.roundEvidence?.rounds[0] }))
                .toMatchObject({ kind: 'checked', outcome, coverage: null });
            const reloaded = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
            expect(await reloaded.execute('review.get', { reviewId: binding.reviewId },
                { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true }))
                .toMatchObject({ ok: true, result: { review: { reviewId: binding.reviewId, state: outcome,
                    sourceSessionId: session.id, sourceSessionSeq: 7, counts: { total: 0, needsDecision: 0 } } } });
        });
    });

    it.each(['failed', 'cancelled'] as const)('reloads a Workflow %s empty Review after actual coordinator terminal settlement', async outcome => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const runId = randomUUID();
        const machineId = 'workflow-review-machine';
        const rootRecordId = randomUUID();
        const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
        await runWithServerHttpBaseUrl(origin, async () => {
            const recordsFor = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null })));
            const records = recordsFor();
            const { reviewRound: reviewRound } = await records.start({ reviewId: randomUUID(), title: 'Workflow terminal Review',
                subjectKind: 'repository', sourceKind: 'workflow', reviewerIds: ['reviewer'], startedAt: 1 });
            const definition: WorkflowDefinitionV1 = { version: 1,
                inputs: [{ name: 'reviewRound', valueType: 'json', required: true }], defaults: {},
                blocks: outcome === 'failed'
                    ? [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [] }]
                    : [{ kind: 'wait', id: 'review', document: { text: 'Continue', references: [], attachments: [] } }],
            };
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId }, acceptedSnapshot: {
                    definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, frozenChildren: {}, metadata: null,
                    inputs: { reviewRound }, machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId, directory: harness.baseDir, checkoutRootPath: harness.baseDir } },
                    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
                    materializedLeaves: [{ authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: 'review',
                        kind: outcome === 'failed' ? 'step' : 'wait', selection: {}, executionTarget: { kind: 'session' } }],
                    source: { kind: 'inline' }, origin: { kind: 'direct' },
                } }));
            // The canonical fake stores opaque Workflow envelopes/indexes at the
            // remote storage boundary. Review writes below still cross real HTTP/SQL.
            const storage = createWorkflowRunStorageTestkit({ runId, accountId: owner.id, machineId, acceptedEnvelope,
                origin: { kind: 'direct' }, invocationPageSize: 1 });
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'checkpoint', accountId: owner.id, runId }, checkpoint: {
                    kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '2',
                    frontier: { nextBlockOrdinal: 0, paused: false },
                } }));
            const progress = (recordId: string, sequence: string, parentRecordId: string | null,
                value: Omit<WorkflowProgressEnvelopeV1, 'logicalInvocationRecordId'>) =>
                serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId, recordId,
                        sequence, parentRecordId, memberOrdinal: '0', attempt: '0' },
                    progress: { ...value, logicalInvocationRecordId: recordId } }));
            await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, parentAttempt: 0,
                accountCurrentness: witness, checkpointEnvelope, rootInvocation: { id: rootRecordId,
                    contentEnvelope: progress(rootRecordId, '0', null, { kind: 'happier.workflow-progress.v1',
                        invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0' }) } });
            if (outcome === 'failed') {
                const contentEnvelope = progress('reviewer', '1', rootRecordId, { kind: 'happier.workflow-progress.v1',
                    invocationPath: { blockId: 'review', scope: [] }, blockKind: 'step', attempt: '0',
                    input: { document: { text: 'Review', references: [], attachments: [] }, input: [
                        { reviewRound }, { kind: 'review_session.v1', reviewerId: 'reviewer' }] },
                    // A missing reference is a terminal Workflow input failure; ordinary
                    // access refusals retain the invocation for explicit recovery.
                    reason: { code: 'missing_reference' },
                });
                await storage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
                    expectedRevision: storage.run().revision, checkpointEnvelope,
                    invocations: [{ id: 'reviewer', sequence: '1', parentRecordId: rootRecordId, memberOrdinal: '0', contentEnvelope }] });
                const admitted = storage.rowById('reviewer')!.index;
                await storage.execute({ operation: 'invocations.fact', runId, invocationId: admitted.id, invocationAttempt: admitted.attempt,
                    expectedLifecycle: admitted.lifecycle, expectedContentRevision: admitted.contentRevision,
                    lifecycle: 'failed', contentEnvelope });
            } else storage.requestControl('cancel_requested');
            const executor = createCliActionExecutor({ token,
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                sessionId: session.id, mode: 'plain', ctx: null, serverId: origin, serverHttpBaseUrl: origin });
            const coordinate = createProductionWorkflowRunCoordinator({ token, accountId: owner.id, machineId, storage,
                workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: harness.baseDir } }),
                    verifyRecordedWorkspace: async () => 'available' },
                resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => true,
                resolveControllerContext: async () => ({ surface: 'cli', authority: 'present_user' }),
                execution: { credentials: { token, encryption: null }, serverId: origin,
                    machineAdmissionTransport: async () => { throw new Error('Terminal recovery must not admit native input'); },
                    sessionInput: { enqueue: async () => { throw new Error('Terminal recovery must not enqueue input'); },
                        observe: async () => { throw new Error('The persisted terminal invocation needs no conversation read'); } },
                    detachedRun: { actionExecutor: executor,
                        buildActionContext: () => ({ surface: 'cli', authority: 'present_user' }) } },
            });
            const coordinated = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
                accountCurrentness: witness, acceptedEnvelope });
            expect(coordinated, JSON.stringify(coordinated)).toMatchObject({ state: outcome });
            expect((await recordsFor().read(reviewRound.reviewId))?.rounds)
                .toMatchObject([{ ordinal: 1, state: outcome, runs: [{ kind: 'workflow', runId }],
                    ...(outcome === 'failed' ? { reviewerOutcomes: [{ reviewerId: 'reviewer', outcome: 'failed',
                        reason: { run: 'failed', errorCode: 'missing_reference' } }] } : {}),
                }]);
            expect(await db.reviewComment.count({ where: { reviewId: reviewRound.reviewId } })).toBe(0);
            const reloaded = createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }));
            expect(await reloaded.execute('review.get', { reviewId: reviewRound.reviewId },
                { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true }))
                .toMatchObject({ ok: true, result: { review: { reviewId: reviewRound.reviewId, state: outcome,
                    counts: { total: 0, needsDecision: 0 } } } });
        });
    });

    const audiencePolicyCases = (['private_default', 'team_default', 'team_required'] as const).flatMap(reviewCreationPolicy =>
        (['engine', 'person'] as const).map(reviewerKind => ({ reviewCreationPolicy, reviewerKind, reviewerPolicy: 'none' as const })));
    it.each([...audiencePolicyCases, ...(['team', 'project'] as const).map(reviewerPolicy => ({
        reviewCreationPolicy: 'team_required' as const, reviewerKind: 'person' as const, reviewerPolicy,
    }))])(
        'applies the selected Session Project policy through review.start ($reviewCreationPolicy/$reviewerKind/$reviewerPolicy)',
        async ({ reviewCreationPolicy, reviewerKind, reviewerPolicy }) => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(owner.id, [outsider.id]);
            const team = await db.team.create({ data: { name: 'Action Review Team', reviewCreationPolicy, externalSharingPolicy: 'disabled' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId: origin, requestKey: randomUUID(), name: 'Action Project', owner: { kind: 'team', teamId: team.id }, audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const workspaceId = randomUUID();
            const machineId = randomUUID();
            const key = { kind: 'workspace-ref', serverId: origin, id: workspaceId };
            const graphKey = { kind: 'relationship-graph' };
            expect((await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers, payload: {
                mutations: [{ key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value: {
                    id: workspaceId, serverId: origin, machineId, rootPath: harness.baseDir, createdAtMs: 1,
                    source: { sourceId: source.source.id, revision: source.source.revision },
                } } } }, { key: graphKey, expectedRevision: 'absent', content: { t: 'plain', v: { key: graphKey, value: { relationships: [] } } } }],
                expectedRefs: [], topologyChange: true,
            } })).json()).toMatchObject({ status: 'updated' });
            const metadata = { path: harness.baseDir, host: 'fixture', machineId, workspaceId, projectId: workspaceId };
            const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
            if (!ownerMetadata.ok) throw new Error('Expected canonical owner metadata');
            const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata)) } });
            await runWithServerHttpBaseUrl(origin, async () => {
                const credentials = { token, encryption: null };
                const deps = createCliActionDeps({ token, credentials, sessionId: session.id, mode: 'plain', ctx: null,
                    serverId: origin, serverIdentityId: origin, serverHttpBaseUrl: origin });
                const executor = createActionExecutor({
                    ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
                    sessionStatusGet: deps.sessionStatusGet,
                    projectWorkspaceRefs: deps.projectWorkspaceRefs,
                    reviewRecords: deps.reviewRecords,
                    // Only the external daemon process is substituted; Account/Session reads and Record writes stay real.
                    reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex', enabled: true,
                        capabilities: { structuredNarration: true } }] }),
                    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
                    executionRunStart: async () => ({ runId: randomUUID(), callId: randomUUID(), sidechainId: randomUUID() }),
                });
                const reviewers = reviewerKind === 'engine' ? [{ kind: 'engine' as const, engineId: 'codex' }]
                    : [{ kind: 'person' as const, principal: { kind: 'account' as const, accountId: owner.id }, required: true }];
                const input = { sessionId: session.id, scope: 'repository' as const, instructions: 'Review the repository.', reviewers };
                const context = {
                    surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true,
                    defaultSessionId: session.id, defaultSessionMachineId: machineId, callerPermissionMode: 'read-only',
                    sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                    agentStartContext: { caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                        baseline: { machineId, directory: harness.baseDir }, roles: {}, ledSubtreeSessionIds: [],
                        workDepthLimit: 4, callerPermissionCeiling: 'read-only' },
                } as const;
                const startReview = async (selected = reviewers) => {
                    const result = await executor.execute('review.start', { ...input, reviewers: selected }, context);
                    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
                    if (!result.ok) throw new Error(result.error);
                    const receipt = readReviewStartActionResultV1(result.result, { reviewers: selected });
                    if (receipt.kind !== 'native' || !receipt.reviewRound) throw new Error('Expected the admitted Review');
                    return receipt.reviewRound.reviewId;
                };
                const artifactId = await startReview();
                expect(await db.reviewMetadata.findUnique({ where: { artifactId } })).toMatchObject({ projectSourceId: source.source.id });
                const grants = await db.artifactGrant.findMany({ where: { artifactId } });
                expect(grants).toMatchObject(reviewCreationPolicy === 'private_default' ? [] : [{ teamId: team.id,
                    accessLevel: 'edit', requiredByTeamPolicy: reviewCreationPolicy === 'team_required' }]);
                expect(grants).toHaveLength(reviewCreationPolicy === 'private_default' ? 0 : 1);
                if (reviewerPolicy !== 'none') {
                    const teammate = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: teammate.id, role: 'member' } });
                    const teamManager = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: teamManager.id, role: 'admin' } });
                    const requiredReviewerAccountIds = [owner.id, teammate.id, outsider.id];
                    let sourceRevision = source.source.revision;
                    const humanToken = (accountId: string) => auth.createToken(accountId, undefined, {
                        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                    });
                    const teamPolicyPath = homeDomainActionPathForMethod('teams.policy.set', 'POST');
                    const sourcePath = `/v1/projects/sources/${source.source.id}`;
                    const headersFor = (readerToken: string) => ({ authorization: `Bearer ${readerToken}` });
                    const setPolicy = (readerToken: string, ids: string[]) => reviewerPolicy === 'team'
                        ? app.inject({ method: 'POST', url: teamPolicyPath, headers: headersFor(readerToken),
                            payload: { v: 1, teamId: team.id, requiredReviewerAccountIds: ids } })
                        : app.inject({ method: 'PATCH', url: sourcePath, headers: headersFor(readerToken),
                            payload: { serverId: origin, sourceId: source.source.id, expectedRevision: sourceRevision,
                                patch: { requiredReviewerAccountIds: ids } } });
                    const readHuman = (reviewId: string, readerToken: string) => app.inject({
                        method: 'GET', url: `/v1/reviews/${reviewId}/human`, headers: headersFor(readerToken),
                    });
                    const preview = (readerToken: string) => app.inject({ method: 'POST', headers: headersFor(readerToken),
                        url: homeDomainActionPathForMethod(REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, 'POST'),
                        payload: { projectSourceId: source.source.id },
                    });
                    const requested = (accountId: string, needsAccess: boolean, roundOrdinal = 1, requiredByPolicy = false) => expect.objectContaining({
                        roundOrdinal, principal: { kind: 'account', accountId }, required: true, needsAccess,
                        ...(requiredByPolicy ? { requiredByPolicy: true } : {}),
                    });
                    const explicitOnly = [requested(owner.id, false)];
                    const before = await readHuman(artifactId, token);
                    expect(before.statusCode, before.body).toBe(200);
                    expect(before.json().requests).toEqual(explicitOnly);
                    expect((await preview(token)).json()).not.toHaveProperty('requiredReviewerPolicySources');

                    if (reviewerPolicy === 'project') {
                        const managerToken = await humanToken(teamManager.id);
                        const managerTeam = await db.team.create({ data: { name: 'Manager Share Team', externalSharingPolicy: 'allowed' } });
                        await db.teamMembership.createMany({ data: [
                            { teamId: managerTeam.id, accountId: owner.id, role: 'owner' },
                            { teamId: managerTeam.id, accountId: teamManager.id, role: 'admin' },
                        ] });
                        const managerSource = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                            serverId: origin, requestKey: randomUUID(), name: 'Owner Source', owner: { kind: 'account', accountId: owner.id }, audience: [],
                        }));
                        if (!managerSource.ok) throw new Error(managerSource.error);
                        await db.projectSource.update({ where: { id: managerSource.source.id }, data: {
                            audience: [{ principal: { kind: 'team', teamId: managerTeam.id }, level: 'view' }],
                        } });
                        const managerAttempt = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${managerSource.source.id}`,
                            headers: headersFor(managerToken), payload: { serverId: origin, sourceId: managerSource.source.id,
                                expectedRevision: managerSource.source.revision, patch: { requiredReviewerAccountIds: [outsider.id] } } });
                        expect(managerAttempt.statusCode, managerAttempt.body).toBe(403);
                        expect(managerAttempt.json()).toMatchObject({ ok: false, error: 'source_access_denied' });
                        expect(await db.projectSource.findUnique({ where: { id: managerSource.source.id }, select: { revision: true } }))
                            .toMatchObject({ revision: managerSource.source.revision });
                        const mixed = await app.inject({ method: 'PATCH', url: sourcePath, headers, payload: {
                            serverId: origin, sourceId: source.source.id, expectedRevision: sourceRevision,
                            patch: { name: 'Unexpected name', requiredReviewerAccountIds },
                        } });
                        expect(mixed.statusCode, mixed.body).toBe(400);
                        expect(mixed.json()).toMatchObject({ ok: false, error: 'source_invalid' });
                        expect(await db.projectSource.findUnique({ where: { id: source.source.id } })).toMatchObject({
                            name: 'Action Project', revision: sourceRevision,
                        });
                    }
                    for (const id of [randomUUID(), teammate.id.toUpperCase(), 'r'.repeat(191), 'invalid\0id']) {
                        const invalidRule = await setPolicy(token, [id]);
                        expect(invalidRule.json()).toMatchObject(reviewerPolicy === 'team'
                            ? { error: 'invalid_team_input' } : { ok: false, error: 'source_invalid' });
                    }
                    expect((await preview(token)).json()).not.toHaveProperty('requiredReviewerPolicySources');
                    const policyWrite = await setPolicy(token, [...requiredReviewerAccountIds, owner.id]);
                    expect(policyWrite.statusCode, policyWrite.body).toBe(200);
                    const written = policyWrite.json();
                    const rule = reviewerPolicy === 'team' ? written.policy.requiredReviewerAccountIds : written.requiredReviewerAccountIds;
                    expect(rule).toEqual([...requiredReviewerAccountIds].sort());
                    if (reviewerPolicy === 'project') sourceRevision = written.source.revision;
                    const teammateToken = await humanToken(teammate.id);
                    const teammatePreview = await preview(teammateToken);
                    expect(teammatePreview.statusCode, teammatePreview.body).toBe(200);
                    expect(teammatePreview.json()).toMatchObject({ requiredReviewerPolicySources: [reviewerPolicy] });
                    for (const id of requiredReviewerAccountIds) expect(teammatePreview.body).not.toContain(id);
                    const nextId = await startReview([{ kind: 'person', principal: { kind: 'account', accountId: owner.id }, required: false }]);
                    const next = await readHuman(nextId, token);
                    expect(next.statusCode, next.body).toBe(200);
                    expect(next.json().requests).toHaveLength(3);
                    expect(next.json().requests).toEqual(expect.arrayContaining([
                        requested(owner.id, false), requested(teammate.id, false, 1, true), requested(outsider.id, true, 1, true),
                    ]));
                    expect((await readHuman(artifactId, token)).json().requests).toEqual(explicitOnly);
                    expect(await db.artifactGrant.findMany({ where: { artifactId: nextId } })).toMatchObject([{ teamId: team.id,
                        accessLevel: 'edit', requiredByTeamPolicy: true }]);
                    expect(await db.artifactGrant.count({ where: { artifactId: nextId } })).toBe(1);

                    const teammateReview = await readHuman(nextId, teammateToken);
                    expect(teammateReview.statusCode, teammateReview.body).toBe(200);
                    expect(teammateReview.json().needsYou).toMatchObject({ requestedVerdict: true });
                    const verdict = await app.inject({ method: 'POST', url: `/v1/reviews/${nextId}/verdicts`,
                        headers: headersFor(teammateToken), payload: { roundOrdinal: 1, verdict: 'request_changes' } });
                    expect(verdict.statusCode, verdict.body).toBe(200);
                    expect(verdict.json().verdicts).toEqual([expect.objectContaining({ accountId: teammate.id, verdict: 'request_changes' })]);
                    const outsiderReview = await readHuman(nextId, await humanToken(outsider.id));
                    expect(outsiderReview.statusCode, outsiderReview.body).toBe(404);
                    expect(outsiderReview.json()).toMatchObject({ error: 'review_not_found' });
                    const refusedTargetFences: string[] = [];
                    const stop = observePrismaRequests(db, { before: query => {
                        if (query.rawSql?.includes('UPDATE "Account" SET "settingsVersion" = "settingsVersion"')
                            && JSON.stringify(query.args)?.includes(outsider.id)) refusedTargetFences.push(outsider.id);
                    } });
                    try {
                        expect((await setPolicy(teammateToken, [outsider.id])).json()).toMatchObject({
                            error: reviewerPolicy === 'team' ? 'team_forbidden' : 'source_access_denied',
                        });
                    } finally {
                        stop();
                    }
                    expect(refusedTargetFences).toEqual([]);
                    const clear = await setPolicy(token, []);
                    expect(clear.statusCode, clear.body).toBe(200);
                    expect((await preview(token)).json()).not.toHaveProperty('requiredReviewerPolicySources');
                    const laterId = await startReview();
                    expect((await readHuman(laterId, token)).json().requests).toEqual(explicitOnly);

                    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                        createCredentialedAccountArtifactStore(credentials)));
                    expect((await records.start({ reviewId: nextId, title: 'Review the repository.', subjectKind: 'repository',
                        sourceKind: 'direct', reviewerIds: [], startedAt: Date.now(), initialState: 'completed', newRound: true,
                        projectSourceId: source.source.id, sourceSessionId: session.id })).reviewRound.roundOrdinal).toBe(2);
                    expect((await readHuman(nextId, token)).json().requests).toEqual(expect.arrayContaining([
                        requested(owner.id, false, 2), requested(teammate.id, false, 2, true), requested(outsider.id, true, 2, true),
                    ]));
                    expect(await deleteAccountForErasure({ accountId: teammate.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                    expect((await records.start({ reviewId: nextId, title: 'Review the repository.', subjectKind: 'repository',
                        sourceKind: 'direct', reviewerIds: [], startedAt: Date.now(), initialState: 'completed', newRound: true,
                        projectSourceId: source.source.id, sourceSessionId: session.id })).reviewRound.roundOrdinal).toBe(3);
                    expect((await readHuman(nextId, token)).json().requests).not.toContainEqual(requested(teammate.id, true, 3, true));
                    expect(await executor.execute('review.get', { reviewId: nextId, roundOrdinal: 2 }, context)).toMatchObject({ ok: true, result: { human: { roundOrdinal: 2, requests: expect.arrayContaining([requested(teammate.id, true, 2, true)]) } } });
                    expect(await executor.execute('review.get', { reviewId: nextId, roundOrdinal: 1 }, context)).toMatchObject({
                        ok: true, result: { human: { roundOrdinal: 1, requests: expect.arrayContaining([requested(teammate.id, true, 1, true)]) } },
                    });
                }
                const grant = { actorAccountId: owner.id, artifactId, principal: { kind: 'account' as const, accountId: outsider.id }, accessLevel: 'view' as const };
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, grant))).toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
                expect(await db.artifactGrant.findMany({ where: { artifactId } })).toEqual(grants);
                expect(await inTx(tx => setTeamPolicyInTx(tx, { actorAccountId: owner.id, teamId: team.id, externalSharingPolicy: 'allowed' }))).toMatchObject({ ok: true });
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, grant))).toMatchObject({ ok: true });
                if (reviewCreationPolicy === 'team_required' && reviewerKind === 'engine') {
                    // A stamped but inaccessible checkout cannot turn the next Review into a private Record.
                    const missing = createSessionOwnerMetadataV1({ metadata: { ...metadata, workspaceId: randomUUID() } });
                    if (!missing.ok) throw new Error('Expected canonical owner metadata');
                    await db.session.update({ where: { id: session.id }, data: {
                        ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(missing.ownerMetadata)),
                    } });
                    const before = await db.reviewMetadata.count();
                    expect(await executor.execute('review.start', input, context)).toMatchObject({
                        ok: false, errorCode: 'project_association_unavailable',
                    });
                    expect(await db.reviewMetadata.count()).toBe(before);
                }
            });
        });

    it('finds both the original and a later Workflow Run’s Review on a fresh authorized read', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const [ownerToken, outsiderToken] = await Promise.all([tokenFor(owner.id), tokenFor(outsider.id)]);
        const reviewId = randomUUID();
        const originalWorkflowRunId = randomUUID();
        const nextWorkflowRunId = randomUUID();
        const start = { reviewId, title: 'Workflow Review with two rounds', subjectKind: 'repository' as const,
            sourceKind: 'workflow' as const, reviewerIds: ['reviewer'] };
        await runWithServerHttpBaseUrl(origin, async () => {
            const recordsFor = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token: ownerToken, encryption: null })));
            const writer = recordsFor();
            const first = await writer.start({ ...start, startedAt: 10, workflowRunId: originalWorkflowRunId });
            await writer.settle({ ...first.reviewRound, outcome: 'failed', finishedAt: 20,
                runs: [{ kind: 'workflow', runId: originalWorkflowRunId }] });
            const executor = createActionExecutor({ reviewRecords: () => recordsFor() });
            await expect(executor.execute('review.prepare_round', {
                reviewRound: first.reviewRound,
                reviewInput: { scope: 'repository', instructions: 'Find defects.', reviewers: [{ kind: 'engine', engineId: 'codex' }] },
                previousRoundContext: { runId: originalWorkflowRunId, state: 'failed', outcomes: [] },
            }, { surface: 'agent', actionCaller: { kind: 'workflowRun', runId: nextWorkflowRunId,
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
            })).resolves.toMatchObject({ ok: true, result: { reviewRound: { reviewId, roundOrdinal: 2 } } });
            expect((await recordsFor().read(reviewId))?.rounds).toMatchObject([
                { ordinal: 1, state: 'failed', runs: [{ kind: 'workflow', runId: originalWorkflowRunId }] },
                { ordinal: 2, state: 'running', runs: [{ kind: 'workflow', runId: nextWorkflowRunId }] },
            ]);
        });
        const reviewIdsFor = async (token: string, workflowRunId: string) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${token}` }, payload: { workflowRunId, limit: 1 } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json()).items.map(item => item.reviewId);
        };
        expect(await reviewIdsFor(ownerToken, originalWorkflowRunId)).toEqual([reviewId]);
        expect(await reviewIdsFor(outsiderToken, originalWorkflowRunId)).toEqual([]);
        expect(await reviewIdsFor(outsiderToken, nextWorkflowRunId)).toEqual([]);
        expect(await reviewIdsFor(ownerToken, nextWorkflowRunId)).toEqual([reviewId]);
    });

    it.each(['own', 'guest'] as const)('admits only the stored Task to an Agent fixing a Review (%s Machine)', async place => {
        const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { kvRoutes } = await import('../api/routes/kv/kvRoutes');
        const fixture = await createSignedDiscussionHttpFixture(undefined, [], false, place === 'guest' ? installed.id : undefined, {
            taskResources: true, artifactReads: true, configureApp: kvRoutes,
        });
        onTestFinished(() => fixture.app.close());
        const serverHttpBaseUrl = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
        const { account: requester, machine, keyPair } = fixture;
        const { installationId } = machine;
        if (!installationId) throw new Error('Expected the installed Machine identity');
        expect(requester.id === machine.accountId).toBe(place === 'own');
        const homeId = await getOrCreateServerIdentityId();
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
            metadata: JSON.stringify({ t: 'plain', v: {} }), encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id,
            sessionId: session.id, data: 'opaque-session-key' } });
        const token = await auth.createToken(requester.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
        });
        const { bindTaskResourcePathV1 } = await import('@happier-dev/protocol/todos/taskResourceClientV1');
        const { writeReviewRoundState } = await import('./reviewRecordService');
        const taskId = randomUUID();
        for (const accountId of [requester.id, installed.id]) {
            await db.userKVStore.create({ data: { accountId, key: `todo.${taskId}`, version: 1,
                value: Buffer.from(JSON.stringify({ t: 'plain', v: { id: taskId, title: accountId, done: false,
                    createdAt: 1, updatedAt: 1 } })) } });
        }
        const owner = createCliActionDeps({ mode: 'plain', ctx: null, sessionId: session.id,
            serverId: homeId, serverIdentityId: homeId, token, credentials: { token, encryption: null }, serverHttpBaseUrl,
            externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: installationId,
        });
        const ownerContext = { surface: 'ui' as const, authority: 'account_automation' as const, serverId: homeId };
        const address = { ownerAccountId: requester.id, taskId };
        const before = await owner.internalTaskAction!({ context: ownerContext, actionId: 'tasks.internal.read', input: address });
        if (before.status !== 'applied') throw new Error(JSON.stringify(before));
        const firstTake = await owner.internalTaskAction!({ context: ownerContext, actionId: 'tasks.internal.transition',
            input: { ...address, expectedVersion: before.todo.version, state: 'started',
                claim: { kind: 'take', takeKey: 'work', attemptBinding: { sessionId: session.id } } } });
        if (firstTake.status !== 'applied' || !('todo' in firstTake)) throw new Error(JSON.stringify(firstTake));
        const returned = await owner.internalTaskAction!({ context: ownerContext, actionId: 'tasks.internal.transition', claimant: { sessionId: session.id },
            input: { ...address, expectedVersion: firstTake.todo.version, state: 'ready_for_review',
                claim: { kind: 'result', results: [{ artifactId: 'guide', bodyVersion: 1 }] } } });
        if (returned.status !== 'applied' || !('todo' in returned) || !returned.todo.lastReturned) throw new Error(JSON.stringify(returned));
        const target = { kind: 'machine', machineId: machine.id } as const;
        const prepare = async (ownerAccountId: string) => {
            const review = await db.artifact.create({ data: {
                id: randomUUID(), accountId: ownerAccountId, kind: 'v1:other:review.v1',
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'review.v1' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            } });
            await inTx(tx => writeReviewRoundState(tx, { isCreate: true, reviewId: review.id, actorAccountId: ownerAccountId,
                metadata: { projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
                    state: 'running', currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, owningTask: { ownerAccountId, taskId } } }));
            const requestId = randomUUID();
            const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 1 },
                sourceTurnId: 'review-fix-turn', callerPermissionMode: 'default', requestId,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
            const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
                actionId: 'review.apply', input: { reviewId: review.id, sessionId: session.id },
                requestId, target, machineId: machine.id, sourceMachineId: machine.id, sessionActionOrigin,
                accountId: requester.id, accountEncryptionMode: 'plain', tokenEpochHint: requester.tokenEpoch,
                token, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl, installationId, privateKey: keyPair.secretKey,
            });
            if (!('authorization' in prepared)) throw new Error(`Session Review Fix admission failed: ${JSON.stringify(prepared)}`);
            const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: prepared.authorization,
                serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl, target, installationId, privateKey: keyPair.secretKey });
            if (!authorization?.requesterHttpProjection) throw new Error('Expected signed requester HTTP transport');
            return { authorization, http: authorization.requesterHttpProjection, reviewId: review.id };
        };
        const read = async ({ http }: Awaited<ReturnType<typeof prepare>>, ownerAccountId: string) => {
            const path = bindTaskResourcePathV1({ ownerAccountId, taskId });
            const headers = await http.createRequestHeaders({ effectActionId: 'tasks.internal.read', method: 'GET', path });
            if (!headers) throw new Error('Expected signed Task read headers');
            return fixture.app.inject({ method: 'GET', url: path, headers });
        };
        // A guest's Agent stays refused on another person's Machine, with a Task as without one.
        if (place === 'guest') {
            await expect(prepare(requester.id)).rejects.toThrow('Session Review Fix admission failed');
            return;
        }
        const own = await prepare(requester.id);
        const opened = await read(own, requester.id);
        expect(opened.statusCode, opened.body).toBe(200);
        expect(opened.json()).toMatchObject({ ownerAccountId: requester.id, taskId, content: { t: 'plain', v: { title: requester.id } } });
        expect((await read(own, installed.id)).statusCode).toBe(401);
        const readArtifact = async (reviewId: string) => {
            const path = `/v1/artifacts/${encodeURIComponent(reviewId)}`;
            const headers = await own.http.createRequestHeaders({ effectActionId: 'review.apply', method: 'GET', path });
            if (!headers) throw new Error('Expected signed Review read headers');
            return fixture.app.inject({ method: 'GET', url: path, headers });
        };
        expect((await readArtifact(own.reviewId)).statusCode).toBe(200);
        // Somebody else's Review names a Task too; it opens nothing of theirs.
        const foreign = await prepare(installed.id);
        for (const ownerAccountId of [installed.id, requester.id]) expect((await read(foreign, ownerAccountId)).statusCode).toBe(401);
        const context = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: homeId,
            externalActionExecutionAuthorization: own.authorization, runtimeAccountId: requester.id };
        const taskRead = await owner.internalTaskAction!({ actionId: 'tasks.internal.read', input: address, context });
        if (taskRead.status !== 'applied' || !taskRead.todo.lastReturned) throw new Error(JSON.stringify(taskRead));
        const returnedBy = taskRead.todo.lastReturned;
        expect(returnedBy).toEqual(returned.todo.lastReturned);
        const take = await owner.internalTaskAction!({ actionId: 'tasks.internal.transition', context, input: {
            ...address, expectedVersion: taskRead.todo.version, state: 'started',
            claim: { kind: 'take', attemptBinding: { sessionId: session.id }, replaceAttempt: returnedBy.by,
                takeKey: 'review-correction', returnVersion: returnedBy.version },
        } });
        expect(take, JSON.stringify(take)).toMatchObject({ status: 'applied', todo: {
            state: 'started', attemptBinding: { sessionId: session.id }, version: (taskRead.todo.version ?? 0) + 1,
        } });
        const { bindDiscussionActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/discussionActionFamily');
        const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/protocol/tasks/entryRefV1');
        const listDiscussion = async (ownerAccountId: string) => {
            const { path } = bindDiscussionActionHttpRequestV1('discussion.list', { anchorTask: {
                source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId),
            } });
            const headers = await own.http.createRequestHeaders({ effectActionId: 'discussion.post', method: 'GET', path });
            if (!headers) throw new Error('Expected signed Task Discussion headers');
            return fixture.app.inject({ method: 'GET', url: path, headers });
        };
        expect((await listDiscussion(requester.id)).statusCode).toBe(200);
        expect((await listDiscussion(installed.id)).statusCode).toBe(401);
        if (take.status !== 'applied' || !('todo' in take)) throw new Error(JSON.stringify(take));
        const { buildDiscussionMutationRequestBodyV1, DISCUSSION_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/discussions/api');
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Correct the returned guide.' }], taskChangeRequest: true as const };
        const post = async (ownerAccountId: string) => {
            const path = DISCUSSION_HTTP_PATHS_V1.collection;
            const body = buildDiscussionMutationRequestBodyV1({
                kind: 'create', creationLocalId: randomUUID(),
                anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(take.todo.id, ownerAccountId) } },
                titleContent: { t: 'plain', v: { v: 1, title: 'Task discussion' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] },
            });
            const headers = await own.http.createRequestHeaders({ effectActionId: 'discussion.post', method: 'POST', path, body });
            if (!headers) throw new Error('Expected signed Task Discussion post headers');
            return fixture.app.inject({ method: 'POST', url: path, headers, payload: body });
        };
        const posted = await post(requester.id);
        expect(posted.statusCode, posted.body).toBe(200);
        expect(posted.json()).toMatchObject({ firstMessage: { content: { t: 'plain', v: content } } });
        expect((await post(installed.id)).statusCode).toBe(401);
    });

    it('uses the Agent Session requester to admit a Review origin through signed Home storage', async () => {
        const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
        const fixture = await createSignedDiscussionHttpFixture(undefined, [], false, installed.id, { artifactReads: true });
        onTestFinished(() => fixture.app.close());
        const signedOrigin = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
        const { account: requester, machine } = fixture;
        const { installationId } = machine;
        if (!installationId) throw new Error('Expected the installed Machine identity');
        expect(machine.accountId).toBe(installed.id);
        expect(requester.id).not.toBe(installed.id);
        const homeId = await getOrCreateServerIdentityId();
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
            metadata: JSON.stringify({ t: 'plain', v: {} }), encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id,
            sessionId: session.id, data: 'opaque-session-key' } });
        const requesterToken = await auth.createToken(requester.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
        });
        const installedToken = await auth.createToken(installed.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const deps = createCliActionDeps({ mode: 'plain', ctx: null, sessionId: session.id, serverId: homeId,
            token: installedToken, credentials: { token: installedToken, encryption: null }, serverHttpBaseUrl: signedOrigin,
            serverIdentityId: homeId, externalActionMachineRequestPrivateKey: fixture.keyPair.secretKey,
            externalActionMachineInstallationId: installationId,
            resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
            }) }),
        });
        const target = { kind: 'machine', machineId: machine.id } as const;
        const endedAt = new Date();
        const createRun = (accountId: string) => db.automationRun.create({ data: { accountId, linkedAccountId: accountId,
            originKind: 'direct', causeKind: null, state: 'succeeded', workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: {} }),
            scheduledAt: endedAt, dueAt: endedAt, finishedAt: endedAt } });
        const requesterRun = await createRun(requester.id);
        const installedRun = await createRun(installed.id);
        const start = async (reviewId: string, originRunId: string) => {
            const requestId = randomUUID();
            const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 1 },
                sourceTurnId: 'review-origin-turn', callerPermissionMode: 'read-only', requestId,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } });
            const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
                actionId: 'review.start', input: { scope: 'repository', instructions: 'Review the selected changes.',
                    reviewers: [{ kind: 'engine', engineId: 'codex' }], originRunId },
                requestId, target, machineId: machine.id, sourceMachineId: machine.id, sessionActionOrigin,
                accountId: requester.id, accountEncryptionMode: 'plain', tokenEpochHint: requester.tokenEpoch,
                token: requesterToken, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: signedOrigin,
                installationId, privateKey: fixture.keyPair.secretKey,
            });
            if (!('authorization' in prepared)) throw new Error(`Session Review admission failed: ${JSON.stringify(prepared)}`);
            const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: prepared.authorization,
                serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: signedOrigin, target,
                installationId, privateKey: fixture.keyPair.secretKey });
            if (!authorization) throw new Error('Expected current signed Session requester authorization');
            expect(authorization.binding).toMatchObject({ accountId: requester.id, sessionActionOrigin });
            const records = deps.reviewRecords?.({ surface: 'agent', authority: 'account_automation',
                runtimeAccountId: requester.id, actionCaller: sessionActionOrigin.caller,
                externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target });
            if (!records) throw new Error('Expected the signed Agent Review record transport');
            return records.start({ reviewId, title: 'Review from the Session', startedAt: endedAt.getTime(),
                sourceKind: 'direct', subjectKind: 'repository', reviewerIds: ['engine-slot'], originRunId });
        };

        const reviewId = randomUUID();
        await start(reviewId, requesterRun.id);
        expect(await db.artifact.findUnique({ where: { id: reviewId }, select: { accountId: true } }))
            .toEqual({ accountId: requester.id });
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId }, select: { originRunId: true } }))
            .toEqual({ originRunId: requesterRun.id });

        const refusedReviewId = randomUUID();
        await expect(start(refusedReviewId, installedRun.id)).rejects.toMatchObject({ errorCode: 'run_not_found' });
        expect(await db.artifact.findUnique({ where: { id: refusedReviewId } })).toBeNull();
    });

    it.each(['linked', 'refused'] as const)('writes a signed requester Review through its own Home result (%s)', async outcome => {
        const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        const workflowRunId = randomUUID();
        const writes: Array<{ status: number; reply: unknown; signed: boolean }> = [];
        const creates: Array<{ status: number; kind: string | null; invalidFields: string[] }> = [];
        const fixture = await createSignedDiscussionHttpFixture(undefined, [], false, installed.id, {
            artifactReads: true,
            configureApp: fixtureApp => {
                fixtureApp.addHook('onSend', async (request, reply, payload) => {
                    if (request.method === 'POST' && request.url === '/v1/artifacts') {
                        const create = ArtifactJsonCreateHttpInputV1Schema.safeParse(request.body);
                        creates.push({ status: reply.statusCode,
                            kind: create.success ? decodeArtifactKindV1(create.data.kind).kindHint : null,
                            invalidFields: create.success ? [] : create.error.issues.map(issue => issue.path.join('.')),
                        });
                    }
                    if (request.method === 'POST' && request.url === `/v1/artifacts/${reviewId}`) {
                        writes.push({ status: reply.statusCode, reply: typeof payload === 'string' ? JSON.parse(payload) : payload,
                            signed: typeof request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'string' });
                    }
                });
            },
        });
        onTestFinished(() => fixture.app.close());
        expect(fixture.account.id).not.toBe(fixture.machine.accountId);
        const signedOrigin = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
        const installedToken = await auth.createToken(installed.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const issued = await fixture.mint('review.start', { scope: 'repository', instructions: 'Review the selected changes.',
            reviewers: [{ kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'claude' }] }, true);
        const homeId = issued.binding.serverIdentityId;
        const installationId = fixture.machine.installationId;
        if (!installationId) throw new Error('Expected the installed Machine identity');
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: issued,
            serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: signedOrigin, target: issued.binding.target,
            installationId, privateKey: fixture.keyPair.secretKey });
        if (!authorization) throw new Error('Expected current signed requester authorization');
        const deps = createCliActionDeps({ mode: 'plain', ctx: null, sessionId: '', serverId: homeId,
            token: installedToken, credentials: { token: installedToken, encryption: null }, serverHttpBaseUrl: signedOrigin,
            serverIdentityId: homeId,
            resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
            }) }),
            externalActionMachineRequestPrivateKey: fixture.keyPair.secretKey,
            externalActionMachineInstallationId: installationId });
        const records = deps.reviewRecords?.({ surface: 'cli', authority: 'present_user', runtimeAccountId: fixture.account.id,
            externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target });
        if (!records) throw new Error('Expected the signed CLI Review record transport');
        const start = { reviewId, title: 'Signed Workflow pairing', startedAt: 1000, sourceKind: 'direct' as const,
            subjectKind: 'repository' as const, reviewerIds: ['engine-slot'], roundWorkflowRunId: workflowRunId };
        const admitted = await records.start(start).catch(error => {
            throw new Error(`Signed Review fixture failed before the link: ${JSON.stringify(creates)}`, { cause: error });
        });
        expect(creates).toEqual([{ status: 200, kind: REVIEW_ARTIFACT_KIND_V1, invalidFields: [] }]);
        expect((await db.artifact.findUniqueOrThrow({ where: { id: reviewId } })).accountId).toBe(fixture.account.id);
        const link = { ...start, ...admitted.reviewRound, workflowRunId, updateHandle: admitted.updateHandle };
        if (outcome === 'linked') {
            await expect(records.linkWorkflowRun(link)).resolves.toBeUndefined();
            expect(writes).toEqual([{ status: 200, reply: { success: true, headerVersion: 2, bodyVersion: 2 }, signed: true }]);
            expect(await db.reviewWorkflowRun.count({ where: { reviewId, runId: workflowRunId } })).toBe(1);
        } else {
            // A stale basis for a different Workflow may not attach it through the receipt-race recovery.
            const otherRun = randomUUID();
            const staleBasis = { ...admitted.updateHandle, revision: { headerVersion: 2, bodyVersion: 2 } };
            await expect(records.linkWorkflowRun({ ...link, workflowRunId: otherRun, updateHandle: staleBasis }))
                .rejects.toMatchObject({ errorCode: 'version_mismatch' });
            expect(writes).toEqual([{ status: 200, reply: { success: false, error: 'version-mismatch', currentHeaderVersion: 1,
                currentHeader: expect.any(String), currentBodyVersion: 1, currentBody: expect.any(String) }, signed: true }]);
            expect(await db.reviewWorkflowRun.count({ where: { reviewId, runId: otherRun } })).toBe(0);
            expect(await db.reviewWorkflowRun.count({ where: { reviewId, runId: workflowRunId } })).toBe(0);
        }
        console.info('[review-workflow-link-signed]', { outcome, statuses: writes.map(write => write.status) });
    });

    it.each(['plain', 'e2ee'] as const)('links a confirmed Workflow without writing Review content again (%s)', async encryptionMode => {
        const rotated = encryptionMode === 'e2ee' ? await createRotatedE2eeAccount() : null;
        const ownerId = rotated?.accountId ?? (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (id: string) => auth.createToken(id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const token = await tokenFor(ownerId);
        const outsiderToken = await tokenFor(outsider.id);
        const reviewId = randomUUID();
        const workflowRunId = randomUUID();
        const writes: { headerBytes: number; bodyBytes: number }[] = [];
        observedArtifactWrites.set(reviewId, writes);
        onTestFinished(() => { observedArtifactWrites.delete(reviewId); });
        const readLinked = async (bearer: string) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${bearer}` }, payload: { workflowRunId, limit: 1 } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json()).items.map(item => item.reviewId);
        };
        const contentRevision = () => db.artifact.findUniqueOrThrow({ where: { id: reviewId },
            select: { headerVersion: true, bodyVersion: true } });

        await runWithServerHttpBaseUrl(origin, async () => {
            const transport = createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore({ token,
                encryption: rotated ? { type: 'dataKey', publicKey: rotated.retiredContent.publicKey,
                    machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot } : null,
            }));
            const records = createReviewRecordPortV1(transport);
            const start = { reviewId, title: 'Mixed Review with an accepted Workflow', startedAt: 1000,
                sourceKind: 'direct' as const, subjectKind: 'repository' as const, reviewerIds: ['engine-slot'],
                roundWorkflowRunId: workflowRunId };
            const admitted = await records.start(start);
            const original = await contentRevision();
            const link = { ...start, ...admitted.reviewRound, workflowRunId, updateHandle: admitted.updateHandle };
            const readArtifactCursor = async () => (await db.accountChange.findUniqueOrThrow({
                where: { accountId_kind_entityId: { accountId: ownerId, kind: 'artifact', entityId: reviewId } },
                select: { cursor: true },
            })).cursor;
            const beforeLink = await readArtifactCursor();
            expect(await readLinked(token)).toEqual([]);

            const refusal = await app.inject({ method: 'POST', url: `/v1/artifacts/${reviewId}`,
                headers: { authorization: `Bearer ${outsiderToken}` }, payload: {
                    expectedHeaderVersion: original.headerVersion, expectedBodyVersion: original.bodyVersion,
                    reviewMetadata: { currentRoundOrdinal: 1, projectSourceId: null, workflowId: null, subjectKind: start.subjectKind,
                        sourceKind: start.sourceKind, state: 'running', startedAt: start.startedAt, finishedAt: null, workflowRunId },
                } });
            expect(refusal.statusCode, refusal.body).toBe(404);
            expect(await readLinked(token)).toEqual([]);
            expect(await readArtifactCursor()).toBe(beforeLink);
            writes.length = 0;

            const countPrisma = async (operation: () => Promise<void>) => {
                let requests = 0;
                const stop = observePrismaRequests(db, { before: () => { requests++; } });
                try { await operation(); } finally { stop(); }
                return requests;
            };
            const firstRequestCount = await countPrisma(() => records.linkWorkflowRun(link));
            const linkedCursor = await readArtifactCursor();
            expect(linkedCursor).toBeGreaterThan(beforeLink);
            const replayRequestCount = await countPrisma(() => records.linkWorkflowRun(link));
            expect(await readArtifactCursor()).toBe(linkedCursor);
            const linkedRevision = await contentRevision();
            const decoded = await records.read(reviewId);
            expect(decoded?.rounds[0]?.runs).toEqual([{ kind: 'workflow', runId: workflowRunId }]);
            expect(await readLinked(token)).toEqual([reviewId]);
            expect(await readLinked(outsiderToken)).toEqual([]);
            expect(await db.reviewWorkflowRun.count({ where: { reviewId, runId: workflowRunId } })).toBe(1);

            console.info('[review-workflow-link-cost]', JSON.stringify({ encryptionMode, writes, original, linkedRevision,
                firstRequestCount, replayRequestCount, publications: linkedCursor > beforeLink ? 1 : 0 }));
            expect(writes).toEqual([{ headerBytes: 0, bodyBytes: 0 }, { headerBytes: 0, bodyBytes: 0 }]);
            expect(linkedRevision).toEqual(original);
            expect(replayRequestCount).toBeLessThan(firstRequestCount);

            const lateReviewId = randomUUID();
            const lateRunId = randomUUID();
            const lateStart = { ...start, reviewId: lateReviewId, roundWorkflowRunId: lateRunId };
            const late = await records.start(lateStart);
            const summary = 'The Workflow settled before its launch acknowledgement';
            await records.settle({ ...late.reviewRound, outcome: 'completed', finishedAt: 2000, summary, runs: [],
                reviewerOutcomes: [{ key: 'engine-slot', outcome: 'completed', materialization: { kind: 'complete' } }] });
            const settled = await transport.read(lateReviewId);
            expect(settled?.revision.bodyVersion).toBeGreaterThan(late.updateHandle.revision.bodyVersion);
            await records.linkWorkflowRun({ ...lateStart, ...late.reviewRound, workflowRunId: lateRunId, updateHandle: late.updateHandle });
            expect(await transport.read(lateReviewId)).toMatchObject({ revision: settled?.revision, body: settled?.body });
            expect((await records.read(lateReviewId))?.rounds[0]).toMatchObject({ state: 'completed', summary });
            expect(await db.reviewWorkflowRun.count({ where: { reviewId: lateReviewId, runId: lateRunId } })).toBe(1);
        });
    });

    it('reopens a round-one Review from both its calling Workflow and its admitted composed child', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const [token, outsiderToken] = await Promise.all([tokenFor(owner.id), tokenFor(outsider.id)]);
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({ accountId: owner.id, machineId, installationId, keyPair });
        const storage = createWorkflowRunStorageClient({ token, machineId, serverHttpBaseUrl: origin,
            createPublisherHeader: async ({ path, body }) => createSignedPluginInstallationPublisherHeader({
                keyPair, machineId, installationId, path, body, nonce: randomUUID(),
            }) });
        const encryption = async () => {
            const witness = await fetchAutomationAccountCurrentnessWitnessTx(db, owner.id);
            if (!witness) throw new Error('Missing actual Account currentness');
            return { kind: 'available' as const, witness };
        };
        const agents = ['codex', 'claude'].map(agentId => buildBackendTargetKeyV2({ kind: 'agent',
            identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } }));
        const project = { machineId, directory: harness.baseDir };
        const runs = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => owner.id,
            resolveEncryption: encryption, definitions: { get: async () => { throw new Error('Expected inline Workflow'); } },
            normalizeAbsolutePath: path => path, randomBytes, storage,
            prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input, inspectLocation: async () => null }),
            resolveMaterializationContext: async () => ({
                roleSelection: { defaultEngine: { agentTargetKey: agents[0]! }, availableAgentTargetKeys: agents },
                effects: {
                    resolveTargetAvailability: async () => true,
                    resolveSessionTarget: async () => { throw new Error('Expected detached Review'); },
                    readActionContract: async actionId => {
                        const parsed = ActionIdSchema.safeParse(actionId);
                        return parsed.success ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(parsed.data))) : null;
                    },
                },
            }),
        });
        const callerRunId = randomUUID();
        const context = { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true,
            callerPermissionMode: 'read-only', externalActionTarget: { kind: 'machine', machineId, project } } as const;
        const reviewers = agents.map(engineId => ({ kind: 'engine' as const, engineId }));
        const inputs = { cwd: harness.baseDir, reviewers, instructions: 'Find repository issues.' };
        await runWithServerHttpBaseUrl(origin, async () => {
            // Both Run starts go through the Workflow owner and signed Home admission.
            const caller = await runs.execute({ actionId: 'workflow.run.start', input: { runId: callerRunId,
                source: { kind: 'inline', definition: REPOSITORY_REVIEW_WORKFLOW_V1 }, inputs }, context });
            expect(caller).toMatchObject({ admission: 'created', run: { id: callerRunId } });
            const storedCaller = await db.automationRun.findUniqueOrThrow({ where: { id: callerRunId },
                select: { workflowAcceptedSnapshotEnvelope: true } });
            const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId: callerRunId },
                envelope: parseWorkflowStoredContentEnvelopeV1(storedCaller.workflowAcceptedSnapshotEnvelope!),
            });
            if (opened.kind !== 'available') throw new Error('Expected the admitted caller snapshot');
            const recordsFor = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null })));
            const executor = createActionExecutor({ workflowAction: args => runs.execute(args), reviewRecords: recordsFor });
            const started = await executor.execute('review.start', { ...inputs, scope: 'repository', target: { kind: 'detached' } }, {
                ...context, ...buildWorkflowActionContext({ ...opened.content, runId: callerRunId, workspace: project }),
                sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                agentStartContext: { caller: { kind: 'originless', runId: callerRunId, runDepth: 0 }, baseline: project,
                    ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'read-only' },
            });
            if (!started.ok) throw new Error(`Review start refused: ${JSON.stringify(started)}`);
            const receipt = readReviewWorkflowStartActionResultV1(started.result);
            if (!receipt?.reviewRound) throw new Error('Expected a composed Review round');
            const { reviewId } = receipt.reviewRound;
            const childRunId = receipt.workflow.runId;
            expect(childRunId).not.toBe(callerRunId);
            expect(await db.automationRun.findUnique({ where: { id: childRunId }, select: { id: true } })).toEqual({ id: childRunId });
            expect((await recordsFor().read(reviewId))?.rounds).toMatchObject([
                { ordinal: 1, runs: [{ kind: 'workflow', runId: childRunId }] },
            ]);
            const reviewsFor = async (bearer: string, workflowRunId: string) => {
                const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                    headers: { authorization: `Bearer ${bearer}` }, payload: { workflowRunId, limit: 1 } });
                expect(response.statusCode, response.body).toBe(200);
                return ReviewListResponseV1Schema.parse(response.json()).items;
            };
            expect(await reviewsFor(token, callerRunId)).toMatchObject([{ reviewId, workflowRunId: callerRunId }]);
            expect(await reviewsFor(outsiderToken, callerRunId)).toEqual([]);
            expect(await reviewsFor(outsiderToken, childRunId)).toEqual([]);
            expect(await reviewsFor(token, childRunId)).toMatchObject([{ reviewId, workflowRunId: callerRunId }]);
            // Home indexed the child without replacing the Review content.
            expect(await db.artifact.findUniqueOrThrow({ where: { id: reviewId },
                select: { headerVersion: true, bodyVersion: true } })).toEqual({ headerVersion: 1, bodyVersion: 1 });
        });
    });

    it.each(['plain', 'e2ee'] as const)('reads the admitted aggregate and refuses another Account (%s)', async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode } });
        const outsider = await db.account.create({ data: { encryptionMode } });
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1000), finishedAt: new Date(2000) } } } });
        const executeFor = async (accountId: string) => {
            const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            return createActionExecutor(createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }))
                .execute('review.get', { reviewId }, { surface: 'cli', authority: 'present_user', serverId: origin, bypassApprovals: true });
        };
        expect(await executeFor(owner.id)).toMatchObject({ ok: true, result: {
            review: { reviewId, currentRoundOrdinal: 1, state: 'completed', counts: { total: 0, needsDecision: 0 } },
            human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { needsYou: false } },
        } });
        expect(await executeFor(outsider.id)).toMatchObject({ ok: false, errorCode: 'review_not_found' });
    });

    it.each(['plain', 'e2ee'] as const)('bundles the same opaque Review Artifact as the exact read only on demand (%s)', async encryptionMode => {
        const artifactReads: unknown[] = [];
        onTestFinished(observePrismaRequests(db, { before: query => {
            if (query.model === 'Artifact' && ['findUnique', 'findFirst', 'findMany'].includes(query.action)) artifactReads.push(query.args);
        } }));
        const owner = await db.account.create({ data: { encryptionMode } });
        const outsider = await db.account.create({ data: { encryptionMode } });
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            header: encryptionMode === 'e2ee' ? randomBytes(32) : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Review' })),
            body: encryptionMode === 'e2ee' ? randomBytes(48) : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Review findings' })),
            dataEncryptionKey: encryptionMode === 'e2ee' ? randomBytes(32) : privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
                currentRoundOrdinal: 1, startedAt: new Date(1000), finishedAt: new Date(2000) } } } });
        const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const outsiderToken = await auth.createToken(outsider.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const read = (token: string, includeContentArtifact = false) => app.inject({
            method: 'POST',
            url: includeContentArtifact ? '/v1/reviews/get?includeContentArtifact=true' : '/v1/reviews/get',
            headers: { authorization: `Bearer ${token}` }, payload: { reviewId },
        });
        const exact = await app.inject({ method: 'GET', url: `/v1/artifacts/${reviewId}`,
            headers: { authorization: `Bearer ${ownerToken}` } });
        expect(exact.statusCode).toBe(200);
        artifactReads.length = 0;
        const summary = await read(ownerToken);
        expect(summary.statusCode).toBe(200);
        expect(summary.json()).not.toHaveProperty('contentArtifact');
        expect(artifactReads).toHaveLength(1);
        expect(artifactReads[0]).not.toHaveProperty('select.body', true);
        expect(artifactReads[0]).not.toHaveProperty('select.header', true);
        const readHeader = (token: string) => app.inject({ method: 'POST', url: '/v1/reviews/get?includeHeaderArtifact=true',
            headers: { authorization: `Bearer ${token}` }, payload: { reviewId } });
        artifactReads.length = 0;
        const header = await readHeader(ownerToken);
        expect(header.statusCode).toBe(200);
        const { body: _body, ...expectedHeader } = exact.json();
        expect(header.json()).toEqual({ ...summary.json(), headerArtifact: expectedHeader });
        expect(artifactReads).toHaveLength(1);
        expect(artifactReads[0]).not.toHaveProperty('select.body', true);
        expect((await readHeader(outsiderToken)).statusCode).toBe(404);
        artifactReads.length = 0;
        const bundled = await read(ownerToken, true);
        expect(bundled.statusCode).toBe(200);
        expect(bundled.json()).toEqual({ ...summary.json(), contentArtifact: exact.json() });
        expect(artifactReads).toHaveLength(1);
        const denied = await read(outsiderToken, true);
        expect(denied.statusCode).toBe(404);
        expect(denied.json()).toEqual({ error: 'review_not_found' });

        // A grant admits the summary; only Plain content is readable without a recipient envelope.
        await db.artifactGrant.create({ data: { artifactId: reviewId, principalKind: 'account',
            accountId: outsider.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const locked = await read(outsiderToken, true);
        expect(locked.statusCode).toBe(200);
        if (encryptionMode === 'e2ee') expect(locked.json()).not.toHaveProperty('contentArtifact');
        else expect(locked.json()).toHaveProperty('contentArtifact.access', 'view');
        const headerGrant = await readHeader(outsiderToken);
        expect(headerGrant.statusCode).toBe(200);
        if (encryptionMode === 'e2ee') expect(headerGrant.json()).toHaveProperty('headerArtifact', null);
        else expect(headerGrant.json()).toHaveProperty('headerArtifact.access', 'view');

        // Match only the exact disclosed Artifact projection, including the key and body revision.
        const tag = computeReviewContentArtifactTagV1(bundled.json().contentArtifact);
        const readRetained = (token: string) => app.inject({ method: 'POST',
            url: `/v1/reviews/get?includeContentArtifact=true&knownContentArtifactTag=${tag}`,
            headers: { authorization: `Bearer ${token}` }, payload: { reviewId } });
        artifactReads.length = 0;
        const retained = await readRetained(ownerToken);
        const retainedReads = artifactReads.length;
        const retainedArtifactRead = artifactReads[0];
        const otherAccount = await readRetained(outsiderToken);
        expect(otherAccount.statusCode).toBe(200);
        expect(otherAccount.json()).not.toHaveProperty('contentArtifactUnchanged');
        if (encryptionMode === 'e2ee') {
            expect(otherAccount.json()).not.toHaveProperty('contentArtifact');
            const newKey = randomBytes(32);
            await db.artifact.update({ where: { id: reviewId }, data: { dataEncryptionKey: newKey } });
            const rekeyed = await readRetained(ownerToken);
            expect(rekeyed.json()).toHaveProperty('contentArtifact.dataEncryptionKey', privacyKit.encodeBase64(newKey));
            expect(rekeyed.json()).not.toHaveProperty('contentArtifactUnchanged');
        }
        const body = encryptionMode === 'e2ee' ? randomBytes(64)
            : privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'New evidence' }));
        await db.artifact.update({ where: { id: reviewId }, data: { body, bodyVersion: { increment: 1 } } });
        artifactReads.length = 0;
        const updated = await readRetained(ownerToken);
        expect(updated.statusCode).toBe(200);
        expect(updated.json()).toHaveProperty('contentArtifact.body', privacyKit.encodeBase64(body));
        expect(updated.json()).not.toHaveProperty('contentArtifactUnchanged');
        console.info('REVIEW_BUNDLED_CONTENT_COST', JSON.stringify({
            mode: encryptionMode, coldBytes: Buffer.byteLength(bundled.body),
            unchangedBytes: Buffer.byteLength(retained.body), changedBytes: Buffer.byteLength(updated.body),
            retainedReads, changedReads: artifactReads.length,
        }));
        expect(retained.statusCode).toBe(200);
        expect(retained.json()).toEqual({ ...summary.json(), contentArtifactUnchanged: true });
        expect(retainedReads).toBe(1);
        expect(retainedArtifactRead).not.toHaveProperty('select.body', true);
        expect(artifactReads).toHaveLength(2);
    });

    it('settles an addressed Goal condition from freshly admitted Review round evidence', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (id: string) => auth.createToken(id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const token = await tokenFor(owner.id);
        const outsiderToken = await tokenFor(outsider.id);
        const reviewId = randomUUID();
        const round = { reviewId, roundOrdinal: 1 };
        const head = 'c'.repeat(40);
        const comparisonId = 'a'.repeat(64);
        const locator = { providerId: 'github', repository: 'example/original', number: 17 };
        const initial = {
            reviewId, title: 'Review evidence', subjectKind: 'repository' as const, sourceKind: 'direct' as const,
            reviewerIds: ['reviewer'], initialState: 'completed' as const, startedAt: 1, reviewedHead: head, comparisonId,
            comparisonCapture: { target: { kind: 'machine' as const, machineId: 'machine' },
                input: { cwd: harness.baseDir, comparisonId, source: { kind: 'pullRequest' as const, locator } } },
        };
        const start = (input: Parameters<ReturnType<typeof createReviewRecordPortV1>['start']>[0]) =>
            runWithServerHttpBaseUrl(origin, () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null }))).start(input));
        await start(initial);
        const condition = { kind: 'qualitative', id: 'review', name: 'Review', words: 'Review is clear',
            mustStay: true, proof: 'independent', source: { kind: 'review', round } } as const;
        const read = async (readerToken = token, observedHead: string | null = head) => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${readerToken}` },
                payload: { reviewIds: [reviewId], includeRoundEvidence: [round] } });
            expect(response.statusCode, response.body).toBe(200);
            const page = ReviewListResponseV1Schema.parse(response.json());
            const opened = page.items[0]?.roundEvidence;
            const envelope = opened?.contentArtifact;
            const body = envelope && decodePlainArtifactStoredContent(envelope.body);
            const record = envelope && body && typeof body === 'object' && 'body' in body && typeof body.body === 'string'
                ? openReviewArtifactV1({ artifactId: envelope.id, body: body.body,
                    header: ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(envelope.header)) })
                : null;
            const subject = observedHead === null ? undefined : {
                source: { kind: 'pullRequest' as const, locator: { ...locator, headOid: observedHead } },
            };
            const reviewRound = !opened ? { admitted: false as const, address: round, reason: 'review_not_found' }
                : { admitted: true as const, address: round, record, facts: opened.rounds[0], subject };
            const revision = 'goal-revision';
            const evidence = [{ conditionId: condition.id, revision, reviewRound }];
            return evaluateWorkflowGoalV1({ conditions: [condition], evidence,
                expected: { revision, basis: { revision, environment: 'workspace', runner: 'worker' }, selections: [] },
            }).conditions[0];
        };
        const reference = [{ kind: 'review', round }];
        expect.soft(await read()).toMatchObject({ status: 'met', evidence: reference });
        expect.soft(await read(token, 'd'.repeat(40))).toMatchObject({ status: 'not_known', reason: 'source_changed' });
        expect.soft(await read(token, null)).toMatchObject({ status: 'not_known' });
        expect.soft(await read(outsiderToken)).toEqual({ conditionId: condition.id, status: 'not_known', reason: 'no_access', detail: 'review_not_found' });

        await db.reviewRequestedReviewer.create({ data: { ...round,
            principalKey: `account:${owner.id}`, principal: { kind: 'account', accountId: owner.id }, required: true,
            eligibleAccounts: { create: { accountId: owner.id } } } });
        expect.soft(await read()).toMatchObject({ status: 'not_known' });
        await db.reviewVerdict.create({ data: { ...round, accountId: owner.id, verdict: 'request_changes' } });
        expect.soft(await read()).toMatchObject({ status: 'not_met', reason: 'review_requested_changes' });
        await db.reviewVerdict.updateMany({ where: round, data: { verdict: 'approve' } });

        const findingId = randomUUID();
        await db.reviewComment.create({ data: { ...round, id: findingId, threadId: findingId, accountId: owner.id,
            findingIdentity: 'finding', findingSeverity: 'blocker', state: 'open', reviewTriageStatus: 'accept',
            flagsJson: '{}', anchorJson: '{}', snapshotEnvelopeJson: '{}', bodyEnvelopeJson: '{}', bodyVersion: 1,
            authorJson: '{}', editsJson: '[]', dispositionsJson: '{}', transitionsJson: '[]',
            serverRevision: 1, createdAt: 1n, updatedAt: 1n } });
        expect.soft(await read()).toMatchObject({ status: 'not_met', evidence: reference });
        await db.reviewComment.update({ where: { id: findingId }, data: { state: 'resolved' } });
        expect.soft(await read()).toMatchObject({ status: 'not_known', evidence: reference });
        await db.reviewComment.update({ where: { id: findingId }, data: { state: 'open' } });
        expect.soft(await read()).toMatchObject({ status: 'not_met', evidence: reference });

        await db.reviewComment.delete({ where: { id: findingId } });
        await start({ ...initial, newRound: true, startedAt: 3, initialState: 'running' });
        expect.soft(await read()).toMatchObject({ status: 'met', evidence: reference });
    });

    it('finishes a Goal on its Review only for the person who asked, wherever the Goal is finished', async () => {
        const person = async () => {
            const { id } = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            return { id, credentials: { token, encryption: null } };
        };
        // The requester's Session runs on a computer that is signed in as somebody else.
        const [installed, requester, stranger] = [await person(), await person(), await person()];
        const machineId = randomUUID();
        const head = 'c'.repeat(40), comparisonId = 'a'.repeat(64);
        const locator = { providerId: 'github', repository: 'example/original', number: 17 };
        const round = { reviewId: randomUUID(), roundOrdinal: 1 };
        const condition = { kind: 'qualitative', id: 'review', name: 'Review', words: 'Review is clear',
            mustStay: true, proof: 'independent', source: { kind: 'review', round } } as const;
        const metadata = { path: harness.baseDir, machineId, host: 'fixture', sessionWorkStateV1: { v: 1, backendId: 'happier', updatedAt: 1,
            items: [{ id: 'goal:happier', kind: 'goal', origin: 'happier', status: 'active', title: 'Ship checkout',
                updatedAt: 1, revision: 'goal-1', conditions: [condition] }] } };
        const createSession = async (active: boolean) => {
            const owned = createSessionOwnerMetadataV1({ metadata });
            if (!owned.ok) throw new Error('Expected canonical Session owner metadata');
            return await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', active,
                metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owned.ownerMetadata)) } });
        };
        const goalNow = async (sessionId: string) => JSON.stringify(await db.session.findUnique({ where: { id: sessionId },
            select: { metadata: true, ownerMetadata: true } }));
        // The computer that reads the pull request, and this computer's own registration, are outside Home.
        const capture = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) throw new Error(`unexpected_machine_effect:${request.method}`);
            return { success: true, observation: { kind: 'pullRequestHead', locator, headOid: head } };
        });
        const registration = vi.spyOn(machineRegistration, 'readMachineRegistration')
            .mockResolvedValue({ machineId, accountId: installed.id });
        onTestFinished(() => { capture.mockRestore(); registration.mockRestore(); });

        const turnOf = (accountId: string, sessionId: string) => ({ requestRef: 'turn', origin: null,
            requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId } });
        const unnamed = 'action_account_scope_changed', anotherPerson = 'permission_denied';
        const said = { [unnamed]: 'it isn\'t clear for whom its Review should be read', [anotherPerson]: 'its Review can\'t be read for the person who asked',
            review_not_found: 'its Review can\'t be found, or the person who asked can\'t open it' };
        const refused = (reason: keyof typeof said) => ({ ok: false, errorCode: 'goal_conditions_open', error: `The Goal stays open. "Review": ${said[reason]}.` });
        const finish = { status: 'complete' as const, expectedRevision: 'goal-1' };

        await runWithServerHttpBaseUrl(origin, async () => {
            await createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(requester.credentials)))
                .start({ reviewId: round.reviewId, title: 'Requested review', subjectKind: 'repository', sourceKind: 'direct',
                    reviewerIds: ['reviewer'], initialState: 'completed', startedAt: 1, reviewedHead: head, comparisonId,
                    comparisonCapture: { target: { kind: 'machine', machineId },
                        input: { cwd: harness.baseDir, comparisonId, source: { kind: 'pullRequest', locator } } } });
            const executorFor = (who: typeof requester) => createCliActionExecutorFromCredentials({ credentials: who.credentials,
                serverId: 'home', serverApiUrl: origin });

            // A Workflow check, whose context of an ordinary Run names no Account.
            const runContext = (cause?: string) => {
                const runOrigin = { originSessionId: 'origin', ...(cause ? { actionRequestAttributionV1: turnOf(cause, 'origin') } : {}) };
                return { runOrigin, context: { ...buildWorkflowActionContext({ runId: 'run', origin: runOrigin,
                    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } }), serverId: 'home' } };
            };
            const workflowCheck = (who: typeof requester, cause?: string) => {
                const { runOrigin, context: runAction } = runContext(cause);
                const read = createWorkflowGoalReviewReader({ accountId: who.id, token: who.credentials.token, credentials: who.credentials,
                    origin: runOrigin, serverHttpBaseUrl: origin,
                    execute: (actionId, input, context) => executorFor(who).execute(actionId, input, context),
                    buildActionContext: () => runAction });
                return read(round, { originSessionId: 'origin' } as Parameters<typeof read>[1]);
            };
            expect.soft(await workflowCheck(requester)).toMatchObject({ admitted: true, facts: { roundOrdinal: 1 } });
            expect.soft(await workflowCheck(requester, requester.id)).toMatchObject({ admitted: true });
            expect.soft(await workflowCheck(requester, stranger.id)).toMatchObject({ admitted: false, reason: unnamed });
            expect.soft(await workflowCheck(installed)).toMatchObject({ admitted: false, reason: 'review_not_found' });

            // A stopped Session's Goal, finished by an Agent Session.
            const stopped = await createSession(false), kept = await createSession(false);
            const stored = await goalNow(stopped.id), keptGoal = await goalNow(kept.id);
            const agent = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
                actionCaller: { kind: 'session' as const, sessionId: stopped.id, starterDepth: 0, turnDepth: 1 } };
            const finishStopped = (context: Record<string, unknown>, sessionId = stopped.id) => createCliActionDeps({ token: requester.credentials.token,
                credentials: requester.credentials, sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: origin,
                stageWorkStateMutation: async () => {},
            }).sessionGoalSet({ sessionId, ...finish, context: { ...agent, ...context } });
            expect.soft(await finishStopped({})).toMatchObject(refused(unnamed));
            expect.soft(await finishStopped({ runtimeAccountId: installed.id })).toMatchObject(refused(unnamed));
            expect.soft(await finishStopped({ runtimeAccountId: requester.id, actionRequestAttributionV1: turnOf(stranger.id, stopped.id) }))
                .toMatchObject(refused(anotherPerson));
            expect.soft(await goalNow(stopped.id)).toBe(stored);
            expect.soft(await finishStopped({ runtimeAccountId: requester.id, actionRequestAttributionV1: turnOf(requester.id, stopped.id) }))
                .toMatchObject({ workState: { items: [{ status: 'complete' }] } });
            expect.soft(await goalNow(stopped.id)).not.toBe(stored);

            // The same Goal, finished by the last step of a Keep going Run.
            const lastStep = (cause?: string) => nameWorkflowGoalAccount(runContext(cause).context, requester.id);
            expect.soft(await finishStopped({ ...runContext().context }, kept.id)).toMatchObject(refused(unnamed));
            expect.soft(await finishStopped(lastStep(stranger.id), kept.id)).toMatchObject(refused(anotherPerson));
            expect.soft(await goalNow(kept.id)).toBe(keptGoal);
            expect.soft(await finishStopped(lastStep(requester.id), kept.id)).toMatchObject({ workState: { items: [{ status: 'complete' }] } });

            // A stopped Session on the requester's other computer. Only the delivery between the two is left out.
            const elsewhere = randomUUID(), farMetadata = { ...metadata, machineId: elsewhere, host: 'elsewhere', homeDir: '/home/elsewhere' };
            const farSession = async (conditions: readonly unknown[] = [condition]) => {
                const farGoalMetadata = { ...farMetadata, sessionWorkStateV1: { ...metadata.sessionWorkStateV1,
                    items: [{ ...metadata.sessionWorkStateV1.items[0]!, conditions }] } };
                const owned = createSessionOwnerMetadataV1({ metadata: farGoalMetadata });
                if (!owned.ok) throw new Error('Expected canonical Session owner metadata');
                return await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', active: false,
                    metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: farGoalMetadata })),
                    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owned.ownerMetadata)) } });
            };
            const farHandlers = new Map<string, (request: unknown, context: unknown) => Promise<unknown>>();
            registerMachineSessionGoalRpcHandlers({
                rpcHandlerManager: { registerHandler: (method: string, handler: never) => { farHandlers.set(method, handler); } } as never,
                deps: { currentMachineId: elsewhere, readStoredCredentials: async () => requester.credentials, stageWorkStateMutation: async () => {},
                    createCliActionDeps: params => createCliActionDeps({ ...params, serverId: 'home', serverHttpBaseUrl: origin }) },
            });
            const relay = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async call => {
                registration.mockResolvedValue({ machineId: elsewhere, accountId: requester.id });
                try {
                    // Home says whose sign-in calls, and that is the requester's for every turn.
                    return await farHandlers.get(call.method)!(call.request, { signal: new AbortController().signal, callerAuthority: 'account_automation',
                        machineAdmission: { actorAccountId: requester.id, custodianAccountId: requester.id, machineId: elsewhere,
                            installationId: 'installation', role: 'manage', encryptionMode: 'plain' } });
                } finally { registration.mockResolvedValue({ machineId, accountId: installed.id }); }
            });
            const far = await farSession(), farGoal = await goalNow(far.id);
            const finishFar = async (context: Record<string, unknown>) => await createCliActionDeps({ token: requester.credentials.token,
                credentials: requester.credentials, sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: origin,
            }).sessionGoalSet({ sessionId: far.id, ...finish, context: { ...agent, ...context } });
            expect.soft(await finishFar({ runtimeAccountId: requester.id, actionRequestAttributionV1: turnOf(stranger.id, far.id) }))
                .toMatchObject(refused(anotherPerson));
            expect.soft(await finishFar({ runtimeAccountId: requester.id })).toMatchObject(refused(unnamed));
            expect.soft(await finishFar({ actionRequestAttributionV1: turnOf(requester.id, far.id) })).toMatchObject({ ok: false });
            expect.soft(await finishFar(lastStep(stranger.id))).toMatchObject(refused(anotherPerson));
            expect.soft(await goalNow(far.id)).toBe(farGoal);
            expect.soft(await finishFar({ runtimeAccountId: requester.id, actionRequestAttributionV1: turnOf(requester.id, far.id) }))
                .toMatchObject({ workState: { items: [{ status: 'complete' }] } });
            const farRun = await farSession();
            expect.soft(await createCliActionDeps({ token: requester.credentials.token, credentials: requester.credentials, sessionId: '', mode: 'plain',
                ctx: null, serverId: 'home', serverHttpBaseUrl: origin }).sessionGoalSet({ sessionId: farRun.id, ...finish, context: lastStep(requester.id) }))
                .toMatchObject({ workState: { items: [{ status: 'complete' }] } });
            relay.mockRestore();

            // The same computer: the daemon hands the call of an Agent in another Session to its own Goal handler.
            registration.mockResolvedValue({ machineId: elsewhere, accountId: requester.id });
            const daemon = new RpcHandlerManager({ scopePrefix: elsewhere, scopeKind: 'machine', localMachineId: elsewhere, encryptionMode: 'plain', logger: () => {} });
            registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: daemon, deps: { currentMachineId: elsewhere,
                readStoredCredentials: async () => requester.credentials, stageWorkStateMutation: async () => {} } });
            const received: unknown[] = [];
            const daemonActions = createCliActionExecutorFromCredentials({ credentials: requester.credentials, serverId: 'home', serverApiUrl: origin,
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
                machineActionDirectTargetTransport: { machineId: elsewhere, invoke: async (method, request, options) => {
                    received.push(method);
                    return await daemon.invokeLocal(method, request, options);
                } } });
            const asking = await farSession();
            const finishHere = async (sessionId: string, context: Record<string, unknown>) => {
                const answer = await daemonActions.execute('session.goal.set', { sessionId, ...finish }, { ...agent, defaultSessionId: asking.id,
                    actionCaller: { ...agent.actionCaller, sessionId: asking.id }, runtimeAccountId: requester.id, ...context });
                return answer.ok ? answer.result : answer;
            };
            // Another person's turn reaches no other Session of this Account at all.
            const outOfReach = { ok: false, errorCode: 'permission_denied' };
            const here = await farSession(), hereGoal = await goalNow(here.id);
            expect.soft(await finishHere(here.id, { actionRequestAttributionV1: turnOf(stranger.id, asking.id) })).toMatchObject(outOfReach);
            expect.soft(await finishHere(here.id, {})).toMatchObject(refused(unnamed));
            expect.soft(received).toEqual([]);
            // The computer that receives the call decides the same for the person it is made for.
            const handOver = async (sessionId: string, localActionContext: Record<string, unknown>) => await daemon.invokeLocal(
                RPC_METHODS.DAEMON_SESSION_GOAL_SET_IF_CURRENT, { sessionId, ...finish }, { localActionContext: { ...agent, ...localActionContext } });
            expect.soft(await handOver(here.id, {})).toMatchObject(refused(unnamed));
            expect.soft(await handOver(here.id, { runtimeAccountId: stranger.id })).toMatchObject(refused(unnamed));
            expect.soft(await handOver(here.id, { runtimeAccountId: requester.id, actionRequestAttributionV1: turnOf(stranger.id, asking.id) }))
                .toMatchObject(outOfReach);
            expect.soft(await goalNow(here.id)).toBe(hereGoal);
            const asked = { actionRequestAttributionV1: turnOf(requester.id, asking.id) };
            expect.soft(await finishHere(here.id, asked)).toMatchObject({ workState: { items: [{ status: 'complete' }] } });
            expect.soft(received).toEqual([RPC_METHODS.DAEMON_SESSION_GOAL_SET_IF_CURRENT]);

            // A Review of somebody else stays out of reach.
            const foreignRound = { reviewId: randomUUID(), roundOrdinal: 1 };
            await createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(stranger.credentials)))
                .start({ reviewId: foreignRound.reviewId, title: 'Another review', subjectKind: 'repository', sourceKind: 'direct',
                    reviewerIds: ['reviewer'], initialState: 'completed', startedAt: 1, reviewedHead: head, comparisonId });
            const foreign = await farSession([{ ...condition, source: { kind: 'review', round: foreignRound } }]), foreignGoal = await goalNow(foreign.id);
            expect.soft(await finishHere(foreign.id, asked)).toMatchObject(refused('review_not_found'));
            expect.soft(await goalNow(foreign.id)).toBe(foreignGoal);
            registration.mockResolvedValue({ machineId, accountId: installed.id });

            // A running Session: its own Goal handlers and Review reader, with the write to Home left out.
            const openRunning = (sessionId: string, initial: Record<string, unknown>, rpc?: RpcHandlerManager) => {
                let live = initial;
                const handlers = new Map<string, (request: unknown, context: RpcHandlerContext) => unknown>();
                const readLive = (accountId: string | undefined) => createLiveGoalReviewReader({ sessionId, accountId,
                    serverId: 'home', serverHttpBaseUrl: origin, readServerIdentityId: () => undefined,
                    readAccountCredentials: async () => requester.credentials });
                registerSessionControlHandlers(rpc ?? { registerHandler: (method: string, handler: never) => { handlers.set(method, handler); } } as never, {
                    getSessionMetadata: () => live as never,
                    sessionRuntimeControls: { setGoal: async () => {}, clearGoal: async () => {} },
                    readGoalReviewRound: readLive(requester.id),
                    goalConditionWriter: { canWriteOwnerMetadata: () => true, canWriteGoalConditions: () => true,
                        updateGoalConditions: async request => {
                            const saved = 'metReviewConditionIds' in request
                                ? completeSessionGoalWithReviewsV1(live, request.expectedRevision, request.metReviewConditionIds, 2)
                                : 'conditions' in request ? writeSessionGoalConditionFieldsV1(live, request, 2) : null;
                            if (!saved) throw new Error('Unexpected Goal write');
                            if (!saved.ok) return saved;
                            live = saved.metadata;
                            return { workState: saved.workState };
                        } },
                });
                return { handlers, readLive, current: () => live };
            };

            // Its Goal, finished by its own Agent.
            const running = await createSession(true);
            const { handlers, readLive, current } = openRunning(running.id, metadata);
            const finishLive = (context: Partial<RpcHandlerContext>) => handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT)!(finish,
                { signal: new AbortController().signal, callerAuthority: 'account_automation', ...context } as RpcHandlerContext);
            const turn = (accountId?: string, sessionId = running.id) => ({ sessionActionOrigin: SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 1 }, sourceTurnId: 'turn', callerPermissionMode: 'read-only',
                requestId: randomUUID(), causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
                ...(accountId ? { actionRequestAttributionV1: turnOf(accountId, sessionId) } : {}) }) });
            expect.soft(await finishLive({})).toMatchObject(refused(unnamed));
            expect.soft(await finishLive(turn(undefined, stopped.id))).toMatchObject(refused(unnamed));
            expect.soft(await finishLive({ actingAccountId: stranger.id })).toMatchObject(refused(unnamed));
            expect.soft(await finishLive(turn(stranger.id))).toMatchObject(refused(anotherPerson));
            expect.soft(current()).toBe(metadata);
            expect.soft(await readLive(undefined)(round, { signal: new AbortController().signal }))
                .toMatchObject({ admitted: false, reason: 'not_authenticated' });
            expect.soft(await finishLive(turn(requester.id))).toMatchObject({ workState: { items: [{ status: 'complete' }] } });

            // Another one, reached through Home by its owner and by somebody it is shared with.
            const shared = await createSession(true);
            const machine = await db.machine.create({ data: { id: machineId, accountId: installed.id, installationId: randomUUID(), active: true,
                metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2, 3] } } } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: installed.id, machineId,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id, machineId, sessionId: shared.id, data: 'opaque-session-key' })))
                .toMatchObject({ ok: true });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: shared.id, createdByAccountId: requester.id, accountId: stranger.id, accessLevel: 'edit' } });
            const rpc = new RpcHandlerManager({ scopePrefix: shared.id, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
                authorizeRequest: createSessionRpcAuthorization({ sessionId: shared.id, localMachineId: machineId, serverUrl: origin,
                    isClosed: () => false, readHomeServerIdentityId: () => undefined }) });
            const { conditions: _none, ...plainGoal } = metadata.sessionWorkStateV1.items[0]!;
            const sharedGoal = openRunning(shared.id, { ...metadata, sessionWorkStateV1: { ...metadata.sessionWorkStateV1, items: [plainGoal] } }, rpc);
            // Socket.IO's delivery is left out; what Home sends goes to the Session's own receiver.
            const binding = await resolveSessionScopedSocketBinding({ userId: requester.id, machineId, sessionId: shared.id });
            if (!binding.ok) throw new Error('Session binding refused');
            const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
            const sent: Record<string, unknown>[] = [];
            const target = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'session-scoped', userId: requester.id,
                accountStoredContentCompatibility, sessionScopedBinding: binding.binding }, timeout: () => ({ emitWithAck: async (_event: string, request: Record<string, unknown>) => {
                    sent.push(request);
                    return await rpc.handleRequest(request as never, undefined, 'authenticated_home_socket');
                } }) });
            const io = new Server(), presence = createSessionPublisherPresence();
            onTestFinished(() => { io.sockets.sockets.clear(); });
            io.sockets.sockets.set(target.id, target as unknown as Socket);
            io.sockets.adapter.rooms.set(getAccountSessionSocketRoom(requester.id, shared.id), new Set([target.id]));
            expect(await presence.registerPublisher({ socket: target, binding: { accountId: requester.id, machineId: machine.id, sessionId: shared.id },
                completeActivitySnapshot: { state: 'unknown', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            const through = async (who: typeof requester, authority: 'present_user' | 'account_automation') => {
                const kind = authority === 'present_user' ? 'account' : 'terminal';
                const token = await auth.createToken(who.id, undefined, { signIn: { none: 'readiness' }, kind, authority });
                const caller = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: { userId: who.id, clientType: 'user-scoped', authTokenKind: kind,
                    authAuthority: authority, accountStoredContentCompatibility } }), { handshake: { auth: { token } } });
                registerSocketRpcHandlers({ userId: who.id, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
                return async (rpcMethod: string, params: Record<string, unknown>) => {
                    const method = `${shared.id}:${rpcMethod}`;
                    io.sockets.adapter.rooms.set(buildRpcMethodRoom({ userId: requester.id, method }), new Set([target.id]));
                    const callback = vi.fn();
                    const expectedRevision = readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(sharedGoal.current()))?.revision;
                    await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: { ...params, expectedRevision } }, callback);
                    return callback.mock.calls[0]?.[0] as unknown;
                };
            };
            const save = SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS, end = SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT;
            const ownerStamp = { kind: 'session.write', sessionId: shared.id, authority: 'sessionOwner' };
            const saved = (conditions: unknown[]) => ({ ok: true, result: { workState: { items: [{ conditions }] } } });
            const accountChange = { ok: true, result: { ok: false, errorCode: 'permission_denied' } };
            const [guest, owner] = [await through(stranger, 'present_user'), await through(requester, 'present_user')];
            // What the Review says would be read with the owner's sign-in, so only the owner names one.
            const untouched = sharedGoal.current();
            expect.soft(await guest(save, { conditions: [condition] })).toMatchObject(accountChange);
            expect.soft(sent.at(-1)).toMatchObject({ authorization: { kind: 'session.write', sessionId: shared.id } });
            expect.soft(sent.at(-1)).not.toHaveProperty('authorization.authority');
            expect.soft(sharedGoal.current()).toBe(untouched);
            expect.soft(await owner(save, { conditions: [condition] })).toMatchObject(saved([condition]));
            const otherRound = { ...condition, source: { kind: 'review', round: { ...round, roundOrdinal: 2 } } };
            expect.soft(await guest(save, { conditions: [otherRound] })).toMatchObject(accountChange);
            expect.soft(await guest(save, { conditions: [{ ...condition, id: 'copied' }] })).toMatchObject(accountChange);
            const reworded = { ...condition, words: 'Nothing is open' };
            expect.soft(await guest(save, { conditions: [reworded] })).toMatchObject(saved([reworded]));

            // Finished by a program: Home says which call is the owner's, and only that one reads the Review.
            const beforeEnd = sharedGoal.current();
            expect.soft(await (await through(stranger, 'account_automation'))(end, { status: 'complete' })).toMatchObject({ ok: true, result: refused(unnamed) });
            expect.soft(sent.at(-1)).not.toHaveProperty('authorization.authority');
            expect.soft(sharedGoal.current()).toBe(beforeEnd);
            expect.soft(await (await through(requester, 'account_automation'))(end, { status: 'complete' }))
                .toMatchObject({ ok: true, result: { workState: { items: [{ status: 'complete' }] } } });
            expect.soft(sent.at(-1)).toMatchObject({ callerAuthority: 'account_automation', authorization: ownerStamp });
        });
    });

    it.each([
        { firstReports: false, appearances: [2] },
        { firstReports: true, appearances: [1, 2] },
    ])('reads findings in the rounds that reported them ($appearances)', async ({ firstReports, appearances }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const tokenFor = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const token = await tokenFor(owner.id);
        const machineId = randomUUID(), installationId = randomUUID(), sessionId = randomUUID();
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({ accountId: owner.id, machineId, installationId, keyPair });
        await db.session.create({ data: { id: sessionId, accountId: owner.id, tag: sessionId, metadata: '{}', encryptionMode: 'plain' } });
        await runWithServerHttpBaseUrl(origin, async () => {
            const reviewId = randomUUID(), artifactId = randomUUID();
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null })));
            const execute = createCliReviewCommentActionExecutorFromCredentials({ credentials: { token, encryption: null },
                resolvePrincipalSigningContext: async () => ({ machineId, installationId,
                    privateKeyBase64Url: Buffer.from(keyPair.secretKey).toString('base64url') }) });
            const comments = createReviewRunCommentService({ cwd: harness.baseDir,
                scope: { workspace: { machineId, path: harness.baseDir } }, execute, reviewRecords: records });
            const finding = { id: 'missing-date', title: 'The notice has no date', summary: 'Give readers a deadline.',
                severity: 'medium', category: 'correctness' } as const;

            for (const bodyVersion of [1, 2]) {
                const subject = { kind: 'document', artifactId, bodyVersion } as const;
                const { reviewRound } = await records.start({ reviewId, title: 'Notice review', subjectKind: 'document',
                    subject, sourceKind: 'direct', reviewerIds: ['reviewer'], startedAt: Date.now(), newRound: bodyVersion === 2 });
                const runId = randomUUID();
                const run: ExecutionRunState = { runId, callId: runId, sidechainId: runId, sessionId, depth: 0, intent: 'review',
                    backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Review the notice.',
                    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
                    status: 'running', startedAtMs: Date.now(),
                    intentInput: { subject, reviewRound, reviewReviewerId: 'reviewer', reviewRoundSettlement: 'execution' } };
                const findings = bodyVersion === 2 || firstReports ? [finding] : [];
                const saved = await comments.materialize({ run, reviewedFingerprint: null, findings });
                expect(saved, JSON.stringify(saved)).toMatchObject({ status: 'materialized', failures: [] });
                expect(saved.comments).toHaveLength(findings.length);
                await comments.settleRound({ ...run, status: 'succeeded', finishedAtMs: Date.now() });
            }

            const roots = await db.reviewComment.findMany({ where: { reviewId, parentCommentId: null },
                select: { id: true, roundOrdinal: true } });
            expect(roots).toEqual([{ id: expect.any(String), roundOrdinal: null }]);
            const { id: commentId } = roots[0]!;
            expect(await db.reviewCommentAppearance.findMany({ where: { reviewId, commentId },
                orderBy: { roundOrdinal: 'asc' }, select: { roundOrdinal: true } }))
                .toEqual(appearances.map(roundOrdinal => ({ roundOrdinal })));
            const list = (accountToken = token) => app.inject({ method: 'POST', url: '/v1/reviews/list',
                headers: { authorization: `Bearer ${accountToken}` }, payload: { reviewIds: [reviewId],
                    includeRoundEvidence: [1, 2].map(roundOrdinal => ({ reviewId, roundOrdinal })) } });
            const readList = async () => {
                const response = await list();
                expect(response.statusCode, response.body).toBe(200);
                const [item] = ReviewListResponseV1Schema.parse(response.json()).items;
                expect(item?.counts.total).toBe(1);
                return item?.roundEvidence?.rounds;
            };
            const get = (roundOrdinal: number, accountToken = token) => app.inject({ method: 'POST',
                url: '/v1/reviews/get?includeRoundEvidence=true', headers: { authorization: `Bearer ${accountToken}` },
                payload: { reviewId, roundOrdinal } });
            const expected = [
                { roundOrdinal: 1, hasOpenFinding: firstReports, hasFinding: firstReports },
                { roundOrdinal: 2, hasOpenFinding: true, hasFinding: true },
            ];
            expect.soft(await readList()).toMatchObject(expected);
            for (const fact of expected) {
                const response = await get(fact.roundOrdinal);
                expect(response.statusCode, response.body).toBe(200);
                expect.soft(ReviewGetHttpResponseV1Schema.parse(response.json()).roundFacts).toMatchObject(fact);
            }
            const outsiderToken = await tokenFor(outsider.id);
            const hidden = await list(outsiderToken);
            expect(hidden.statusCode, hidden.body).toBe(200);
            expect(ReviewListResponseV1Schema.parse(hidden.json()).items).toEqual([]);
            expect((await get(1, outsiderToken)).statusCode).toBe(404);

            if (!firstReports) {
                // A finding stored in round 1 itself stays that round's finding when round 2 reports it again.
                await db.reviewComment.update({ where: { id: commentId }, data: { roundOrdinal: 1 } });
                expect.soft(await readList()).toMatchObject(expected.map(fact => ({ ...fact, hasOpenFinding: true, hasFinding: true })));
                await db.reviewComment.update({ where: { id: commentId }, data: { roundOrdinal: null } });
            }
            const getComment = async () => ReviewCommentGetResponseV1Schema.parse(
                await execute('reviews.comments.get', { reviewId, commentId })).comment;
            await execute('reviews.comments.reply', { reviewId, parentCommentId: commentId,
                expectedParentServerRevision: (await getComment()).serverRevision, body: 'Which date should we use?',
                clientMutationId: randomUUID() });
            expect.soft(await readList()).toMatchObject(expected);
            await execute('reviews.comments.transition', buildReviewTriageTransitionRequestV1({
                comment: await getComment(), decision: 'reject', clientMutationId: randomUUID(),
            }));
            expect(await readList()).toMatchObject(expected.map(fact => ({ ...fact, hasOpenFinding: false })));
        });
    });

    it('reads persisted findings beyond one page and only the current requested-person verdict', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId: owner.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
            reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'workflow', state: 'completed',
                currentRoundOrdinal: 2, startedAt: new Date(1000), finishedAt: new Date(2000) } } } });
        // Persisted boundary fixtures: this read must count roots, independently of body paging and appearances.
        const findings = Array.from({ length: 51 }, (_, index) => {
            const id = randomUUID();
            return { id, accountId: owner.id, reviewId, findingIdentity: `finding-${index}`,
                findingSeverity: index === 50 ? 'blocker' : 'medium',
                threadId: id, roundOrdinal: 1, state: 'open', reviewTriageStatus: index === 50 ? null : 'reject',
                flagsJson: '{}', anchorJson: '{}', snapshotEnvelopeJson: '{}', bodyEnvelopeJson: '{}',
                bodyVersion: 1, authorJson: '{}', editsJson: '[]', dispositionsJson: '{}', transitionsJson: '[]',
                serverRevision: 1, createdAt: BigInt(index), updatedAt: BigInt(index) };
        });
        await db.reviewComment.createMany({ data: findings });
        const pending = findings[50]!;
        await db.reviewCommentAppearance.createMany({ data: ['first', 'second'].map(reviewerId => ({
            reviewId, commentId: pending.id, roundOrdinal: 2, runId: 'review-run', reviewerId, sourceKey: reviewerId,
        })) });
        await db.reviewRequestedReviewer.create({ data: { reviewId, roundOrdinal: 2,
            principalKey: `account:${owner.id}`, principal: { kind: 'account', accountId: owner.id }, required: true,
            eligibleAccounts: { create: { accountId: owner.id } } } });
        await db.reviewVerdict.create({ data: { reviewId, roundOrdinal: 1, accountId: owner.id, verdict: 'approve' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        // A genuine Account-owned body keeps old rounds readable without using synthetic header or body bytes.
        const evidenceReviewId = randomUUID();
        await runWithServerHttpBaseUrl(origin, async () => {
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
                createCredentialedAccountArtifactStore({ token, encryption: null })));
            const initial = { reviewId: evidenceReviewId, title: 'Review evidence', subjectKind: 'repository' as const,
                sourceKind: 'direct' as const, reviewerIds: ['reviewer'], initialState: 'completed' as const, startedAt: 1 };
            await records.start({ ...initial, reviewedHead: '1'.repeat(40) });
            await records.start({ ...initial, newRound: true, startedAt: 3, reviewedHead: '2'.repeat(40) });
        });
        // An accepted finding remains open on the later round even when no reviewer reports it again.
        const accepted = { ...pending, id: randomUUID(), findingIdentity: 'accepted', reviewId: evidenceReviewId,
            findingSeverity: 'medium', reviewTriageStatus: 'accept' };
        await db.reviewComment.create({ data: { ...accepted, threadId: accepted.id } });
        await db.reviewRequestedReviewer.create({ data: { reviewId: evidenceReviewId, roundOrdinal: 2,
            principalKey: `account:${owner.id}`, principal: { kind: 'account', accountId: owner.id }, required: true,
            eligibleAccounts: { create: { accountId: owner.id } } } });
        const includeRoundEvidence = [1, ...Array.from({ length: 510 }, (_, i) => i + 3), 2]
            .map(roundOrdinal => ({ reviewId: evidenceReviewId, roundOrdinal }));
        const readEvidence = async () => {
            const response = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: { authorization: `Bearer ${token}` },
                payload: { reviewIds: [evidenceReviewId], includeRoundEvidence } });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewListResponseV1Schema.parse(response.json()).items[0]?.roundEvidence?.rounds;
        };
        expect(await readEvidence()).toMatchObject(expect.arrayContaining([
            { roundOrdinal: 1, hasOpenFinding: true, hasFinding: true, requiredRepliesSettled: true, changesRequested: false },
            { roundOrdinal: 2, hasOpenFinding: true, hasFinding: false, requiredRepliesSettled: false, changesRequested: false },
        ]));
        await db.reviewComment.update({ where: { id: accepted.id }, data: { roundOrdinal: null } });
        const unknown = await readEvidence();
        for (const roundOrdinal of [1, 2]) {
            const facts = unknown?.find(fact => fact.roundOrdinal === roundOrdinal);
            expect(facts).toMatchObject({ hasOpenFinding: true });
            expect(facts).not.toHaveProperty('hasFinding');
        }
        await db.reviewVerdict.create({ data: { reviewId: evidenceReviewId, roundOrdinal: 2, accountId: owner.id, verdict: 'request_changes' } });
        await db.reviewComment.update({ where: { id: accepted.id }, data: { state: 'resolved',
            evidenceJson: JSON.stringify([{ kind: 'commit', sha: '2'.repeat(40) }]) } });
        expect(await readEvidence()).toMatchObject(expect.arrayContaining([
            { roundOrdinal: 1, hasOpenFinding: null, requiredRepliesSettled: true, changesRequested: false },
            { roundOrdinal: 2, hasOpenFinding: null, requiredRepliesSettled: true, changesRequested: true },
        ]));
        const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: 'home', serverHttpBaseUrl: origin }));
        const read = (roundOrdinal?: number) => executor.execute('review.get',
            { reviewId, ...(roundOrdinal === undefined ? {} : { roundOrdinal }) },
            { surface: 'cli', authority: 'present_user', serverId: 'home', bypassApprovals: true });
        const opened = await read();
        expect(opened).toMatchObject({ ok: true, result: {
            review: { state: 'completed', currentRoundOrdinal: 2, counts: {
                total: 51, needsDecision: 1, findingsBySeverity: { blocker: 1, medium: 50 }, blockingCount: 1,
            } },
            human: { roundOrdinal: 2, requests: [{ required: true, roundOrdinal: 2 }],
                verdicts: [{ roundOrdinal: 1, verdict: 'approve' }], needsYou: { requestedVerdict: true, needsYou: true } },
        } });
        expect(opened).not.toHaveProperty('result.reviewFindings');
        await db.reviewVerdict.create({ data: { reviewId, roundOrdinal: 2, accountId: owner.id, verdict: 'request_changes' } });
        expect(await read(1)).toMatchObject({ ok: true, result: {
            review: { currentRoundOrdinal: 2 },
            human: { roundOrdinal: 1, requests: [], verdicts: [{ roundOrdinal: 1, verdict: 'approve' }],
                needsYou: { needsYou: false, pendingDecisions: false } },
        } });
        expect(await read(3)).toMatchObject({ ok: false, errorCode: 'review_round_not_admitted' });
        await db.reviewComment.update({ where: { id: pending.id }, data: { reviewTriageStatus: 'reject' } });
        expect(await read()).toMatchObject({ ok: true, result: {
            review: { state: 'completed', counts: {
                total: 51, needsDecision: 0, findingsBySeverity: { blocker: 1, medium: 50 }, blockingCount: 0,
            } },
            human: { verdicts: [{ roundOrdinal: 1, verdict: 'approve' }, { roundOrdinal: 2, verdict: 'request_changes' }],
                needsYou: { requestedVerdict: false, needsYou: false } },
        } });
    });

    it.each(['plain', 'e2ee'] as const)('reads only the caller’s demanded metadata page and authorized history (%s)', async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode } });
        const outsider = await db.account.create({ data: { encryptionMode } });
        const workflowId = randomUUID();
        const make = async (accountId: string, sequence: number) => {
            const id = randomUUID();
            const at = new Date(sequence * 1000);
            await db.artifact.create({ data: { id, accountId, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(), createdAt: at, updatedAt: at } });
            await db.reviewMetadata.create({ data: { artifactId: id, workflowId, subjectKind: 'repository',
                sourceKind: 'workflow', state: 'completed', currentRoundOrdinal: 1, startedAt: at } });
            return id;
        };
        const previous = await make(owner.id, 1);
        const current = await make(owner.id, 2);
        const hidden = await make(outsider.id, 3);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: 'home', serverHttpBaseUrl: origin }));
        const context = { surface: 'cli', authority: 'present_user', serverId: 'home', bypassApprovals: true } as const;
        const first = await executor.execute('reviews.list', { limit: 1, workflowId }, context);
        expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { items: [{ reviewId: current, counts: { total: 0, needsDecision: 0 } }], cursor: expect.any(String) } });
        if (!first.ok) throw new Error('Expected owner read');
        const page = ReviewListResponseV1Schema.parse(first.result);
        expect(page.items).toHaveLength(1);
        const second = await executor.execute('reviews.list', { limit: 1, workflowId, cursor: page.cursor }, context);
        expect(second).toMatchObject({ ok: true, result: { items: [{ reviewId: previous }], cursor: null } });
        expect(await executor.execute('review.history.list', { workflowId, reviewId: current }, context))
            .toMatchObject({ ok: true, result: { previousReviewId: previous, items: [] } });
        expect(await executor.execute('review.history.list', { workflowId, reviewId: hidden }, context))
            .toMatchObject({ ok: true, result: { previousReviewId: null, items: [] } });
        const unauthenticated = await app.inject({ method: 'POST', url: '/v1/reviews/list', payload: { limit: 1 } });
        expect(unauthenticated.statusCode).toBe(401);
        const invalid = await app.inject({ method: 'POST', url: '/v1/reviews/list', headers: { authorization: `Bearer ${token}` },
            payload: { limit: 1, actorAccountId: outsider.id } });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json()).toEqual({ error: 'review_comment_invalid_request' });
    });
});
