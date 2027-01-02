import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionRequesterInvocationContextV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { prepareApiTokenDeploymentAccountProjection, prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as installationStore from '@/daemon/identity/store';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { randomBytes } from 'node:crypto';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDeferred } from '@/testkit/async/deferred';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { z } from 'zod/mini';
import fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import tweetnacl from 'tweetnacl';
import {
  API_TOKEN_FULL_GRANT_V1,
  ApiTokenGrantV1Schema,
  createActionExecutor,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
} from '@happier-dev/protocol';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { projectUsageAnalyticsSummary } from '@happier-dev/protocol/usage/usageSummary';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { enforceExternalActionResponseEnvelopeLimitV1, ExternalActionHttpErrorSchema, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectUsageAccountingSessionIds, projectUsageAccountingSessionMembership } from '@happier-dev/protocol/usage/usageAccountingMembership';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { usageAppCallsSourceId } from '@happier-dev/plugin-sdk/usage';
import { USAGE_CALENDAR_EXPORT_ACTION_ID_V1, USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID, USAGE_PRICE_ACTION_IDS, USAGE_PRIVATE_RECAP_ACTION_IDS, USAGE_PUBLIC_RECAP_ACTION_IDS, USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { USAGE_SESSION_EVIDENCE_PATH, UsageSessionEvidenceRequestSchema, UsageSessionEvidenceResponseSchema } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { UsageFileResultSchema } from '@happier-dev/protocol/usage/usageExport';
import { bindExternalActionExecutionAuthorizationHttpPathV1, bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { mintExternalActionExecutionAuthorization } from './externalActionAuthorizationHttp';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createCompactSessionListQueryResponseFixture, createCompactSessionListRowFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import { decodeExternalActionHttpBodyV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ScmPullRequestWorkEvidenceSchema, ScmWorkEvidenceReadResponseSchema } from '@happier-dev/protocol/scm';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TaskResourceSelectionV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { digestTodoWorkerSessionIdV1, TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/listing/cursor';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { handleActionsCommand } from '@/cli/commands/actions';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliSettingsDeclarationAction } from '@/session/actions/settingsDeclarationAction';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema, openMcpServerCatalogContentV1, sealMcpServerCatalogContentV1, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { UsageCoachApplyResultSchema, UsageCoachSuppressionStateV1Schema, USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { StoredJsonContentEnvelopeSchema } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { UsageMcpBindingUsageSchema } from '@happier-dev/protocol/usage/coach/usageMcpBindingUsage';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createCliMcpServerActionExecuteV1 } from '@/session/actions/cliActionDeps/createCliMcpServerActionDeps';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, QualifiedConnectedServiceUsageSourceV4Schema, QualifiedProviderAccountUsageRecordResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProviderAccountUsageDaySummaryBatchReadV1Schema, type ProviderAccountUsageDaySummaryBatchFrameV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { ConnectedServiceQuotaGetResultV1Schema, QualifiedProviderAccountUsageHistoryRequestV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { createCliConnectedServiceAction } from '@/session/actions/connectedServiceActionDeps';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createAccountEncryptionCurrentnessObservation } from '@happier-dev/sync-client';
import { registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveActiveHomeHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const socketBoundary = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', () => ({ io: socketBoundary }));

const response: Pick<UsageAnalyticsQueryResponse, 'v' | 'totals'> = { v: 1, totals: { eventCount: 1,
  tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
  cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } };
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; vi.restoreAllMocks(); socketBoundary.mockReset(); resetActiveAccountSettingsSnapshotForTests(); process.exitCode = undefined; });

/** The HTTP boundary serves the same fixture facts through scalar and batch contracts. */
function registerAccountingRoutes(app: FastifyInstance,
  handler: (request: FastifyRequest, reply: FastifyReply) => unknown | Promise<unknown>,
  options?: Readonly<{ compactBatch: true }>) {
  const read = async (request: FastifyRequest, reply: FastifyReply) => {
    const value = await handler(request, reply);
    if (reply.sent || reply.statusCode >= 400) return value;
    const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
    const parsed = UsageAnalyticsQueryResponseSchema.parse(value);
    // Home's accounting boundary publishes admission separately from raw row delivery.
    const membership = parsed.contributions ? {
      sessionIds: parsed.sessionIds ?? projectUsageAccountingSessionIds(parsed.contributions),
      sessionMembership: parsed.sessionMembership ?? projectUsageAccountingSessionMembership(parsed.contributions),
    } : {};
    return { ...parsed, ...membership, coverage: parsed.coverage ?? { status: 'complete', reasons: [],
      sources: [{ source: 'runtime', path: 'runtime', status: 'available', eventCount: parsed.totals.eventCount,
        ...(query.dateRange?.endMs === undefined ? {} : { asOfMs: query.dateRange.endMs }) }],
      missingDimensions: [], range: { ...query.dateRange, complete: true }, ranked: [] } };
  };
  app.post('/v2/usage/query', read);
  app.post('/v2/usage/query-batch', async (request, reply) => {
    const body = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
    const results = [];
    for (const query of body.queries) {
      const value = await read({ ...request, headers: request.headers, body: query }, reply);
      if (reply.sent || reply.statusCode >= 400) return value;
      results.push({ query, value: UsageAnalyticsQueryResponseSchema.parse(value) });
    }
    const batch = { v: 1 as const, priceCatalog: results.find(row => row.value.priceCatalog)?.value.priceCatalog,
      results: results.map(({ query, value: { priceCatalog: _catalog, ...facts } }) => ({ query, value: facts })) };
    return options?.compactBatch
      ? collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, body, false))
      : batch;
  });
}

describe('Work spending admission Usage read', () => {
  it.each(['session', 'workflowRun', 'sharedSession'] as const)('checks Task spending under the captured Account for %s', async callerKind => {
    const app = fastify();
    const origin = 'http://run-work-spending.test';
    const scope = { serverId: 'task-home', accountId: 'requester' };
    const leadSessionId = 'c111111111111111111111111';
    const report = { ...createSessionNotificationContextFixture('c222222222222222222222222'), manager: { sessionId: leadSessionId } };
    const workerSessionId = 'c333333333333333333333333';
    const formerSessionId = 'c444444444444444444444444';
    const runSessionId = 'run-session';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`, encryption: null,
      ...(callerKind === 'sharedSession' && { requesterSessionCredentialScope: {
        serverId: scope.serverId, serverHttpBaseUrl: origin, requesterSession: {
          sessionId: runSessionId, attribution: { ...scope, machineId: 'shared-machine', installationId: 'installed-identity' },
          machineAdmission: { custodianAccountId: 'another-account', role: 'use' as const },
        },
      } }),
    };
    const features = registerAccountHomeHttp(app, scope);
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' };
    const job = TaskResourceV1Schema.parse({
      ownerAccountId: scope.accountId, taskId: 'job', version: 1, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
      content: { t: 'plain', v: { id: 'job', title: 'Saved job', done: false, group: true, workSpendingLimit: limit, createdAt: 1, updatedAt: 1,
        planOrigin: { sessionId: leadSessionId, source: { kind: 'message', id: 'job-offer' }, digest: 'saved-offer' } } },
    });
    const piece = TaskResourceV1Schema.parse({
      ...job, taskId: 'piece',
      content: { t: 'plain', v: { id: 'piece', title: 'Piece', done: false, parentId: 'job', createdAt: 1, updatedAt: 1,
        linkedSessions: { [workerSessionId]: { linkedAt: 1, title: 'Worker' } },
        formerWorkers: [digestTodoWorkerSessionIdV1(formerSessionId)] } },
    });
    const queries: string[][] = [];
    const reportReads: string[] = [];
    let installedJob = job;
    let installedPiece = piece;
    let nextPiece = TaskResourceV1Schema.parse({ ...piece, taskId: 'next',
      content: { t: 'plain', v: { id: 'next', title: 'Next', done: false, parentId: 'job', createdAt: 1, updatedAt: 1 } },
    });
    let totalTokens = 12;
    let usageCredentialIsCurrent = false;
    app.get<{ Querystring: { selection?: string } }>('/v1/tasks', async request => {
      const tasks = [installedJob, installedPiece, nextPiece];
      if (request.query.selection === undefined) return { tasks };
      const selection = TaskResourceSelectionV1Schema.parse(JSON.parse(request.query.selection));
      if (selection.kind !== 'ids') throw new Error('Expected Task graph selection by address');
      return { tasks: tasks.filter(task => selection.tasks.some(address =>
        task.taskId === address.taskId && task.ownerAccountId === address.ownerAccountId)), selectionApplied: true };
    });
    app.get(`/v1/tasks/${scope.accountId}/job`, async () => installedJob);
    app.get(`/v1/tasks/${scope.accountId}/piece`, async () => installedPiece);
    app.put(`/v1/tasks/${scope.accountId}/piece`, async request => {
      installedPiece = TaskResourceV1Schema.parse({ ...piece, version: 2, content: TaskResourceMutateRequestV1Schema.parse(request.body).content });
      return installedPiece;
    });
    app.get(`/v1/tasks/${scope.accountId}/next`, async () => nextPiece);
    app.put(`/v1/tasks/${scope.accountId}/next`, async request => {
      nextPiece = TaskResourceV1Schema.parse({ ...nextPiece, version: nextPiece.version + 1,
        content: TaskResourceMutateRequestV1Schema.parse(request.body).content });
      return nextPiece;
    });
    app.put(`/v1/tasks/${scope.accountId}/job`, async request => {
      installedJob = TaskResourceV1Schema.parse({ ...installedJob, version: installedJob.version + 1, content: TaskResourceMutateRequestV1Schema.parse(request.body).content });
      return installedJob;
    });
    app.get(`/v1/kv/${TODO_LABEL_CATALOG_KEY_V1}`, async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
    app.post('/v2/sessions/query', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
      const query = SessionListQueryV1Schema.parse(request.body);
      expect(query.underSessionId).toBe(leadSessionId);
      reportReads.push(query.storage);
      return createCompactSessionListQueryResponseFixture({ sessions: query.storage === 'active' ? [report] : [],
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
    });
    registerAccountingRoutes(app, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
      const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
      const ids = query.filters?.sessionIds ?? [];
      queries.push(ids);
      const scopedResponse = { ...response, totals: { ...response.totals,
        tokens: { ...response.totals.tokens, input: totalTokens - 2, total: totalTokens },
      } };
      if (query.breakdowns?.includes('session')) {
        const keys = [leadSessionId, report.id, workerSessionId, formerSessionId];
        return { ...response, breakdowns: { session: keys.map(key => ({
          key, ...response.totals,
          tokens: { ...response.totals.tokens, input: key === formerSessionId ? totalTokens : 0,
            output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: key === formerSessionId ? totalTokens : 0 },
        })) },
          coverage: { status: 'complete', reasons: [], missingDimensions: [], sources: [],
            range: { ...query.dateRange, complete: true },
            ranked: [{ dimension: 'session', totalEntries: keys.length, returnedEntries: keys.length, complete: true }] } };
      }
      return ids.includes(formerSessionId) ? scopedResponse : {
        ...response, totals: { ...response.totals, tokens: { ...response.totals.tokens, input: 1, output: 1, total: 2 } },
      };
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    const account = createAccountServerActionDeps({ credentials, token: credentials.token,
      serverId: scope.serverId, serverHttpBaseUrl: origin, isCredentialCurrent: () => usageCredentialIsCurrent });
    const executor = createActionExecutor({
      ...createCliActionDeps({ token: credentials.token, credentials, sessionId: runSessionId, mode: 'plain', ctx: null,
        serverId: scope.serverId, serverHttpBaseUrl: origin }, () => ({ ...createUnavailableActionTransportDeps(), ...account })),
      ...account,
    });
    try {
      const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', bypassApprovals: true, defaultSessionId: runSessionId,
        serverId: scope.serverId, runtimeAccountId: scope.accountId, runtimeRunId: 'background-run', approvalProfileId: null,
        actionCaller: callerKind === 'workflowRun' ? { kind: 'workflowRun', runId: 'background-run',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }
          : { kind: 'session', sessionId: runSessionId, starterDepth: 0, turnDepth: 0 },
      };
      const attribution = { requestRef: 'request', requester: scope, persona: { serverId: scope.serverId, sessionId: runSessionId }, origin: null };
      const guest = await executor.execute('tasks.internal.list', { ready: true }, {
        ...context, actionRequestAttributionV1: { ...attribution, requester: { ...scope, accountId: 'guest' } },
      });
      expect(guest, JSON.stringify(guest)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect(reportReads).toEqual([]);
      expect(queries).toEqual([]);
      expect(installedJob.version).toBe(1);

      const admittedContext = { ...context, actionRequestAttributionV1: attribution };
      const unavailable = await executor.execute('tasks.internal.list', { ready: true }, admittedContext);
      expect.soft(unavailable, JSON.stringify(unavailable)).toMatchObject({ ok: true, result: { status: 'ok', unknownSpendingLimits: [
        { ownerAccountId: scope.accountId, taskId: 'job' },
      ] } });
      expect(reportReads).toEqual([]);
      expect(queries).toEqual([]);
      expect(installedJob.version).toBe(1);

      usageCredentialIsCurrent = true;
      if (callerKind === 'sharedSession') {
        const take = await executor.execute('tasks.internal.transition', {
          taskId: 'piece', expectedVersion: 1, state: 'started', claim: { kind: 'take' },
        }, admittedContext);
        expect(take, JSON.stringify(take)).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'started' },
          unknownSpendingLimits: [{ ownerAccountId: scope.accountId, taskId: 'job' }],
        } });
        expect(reportReads).toEqual([]);
        expect(queries).toEqual([]);
        expect(installedJob.version).toBe(1);
        return;
      }
      if (callerKind === 'workflowRun') {
        const take = await executor.execute('tasks.internal.transition', {
          taskId: 'piece', expectedVersion: 1, state: 'started', claim: { kind: 'take' },
        }, admittedContext);
        expect(take, JSON.stringify(take)).toMatchObject({ ok: false, errorCode: 'task_not_ready' });
        expect(installedPiece.version).toBe(1);
      } else {
        const result = await executor.execute('tasks.internal.list', { ready: true }, admittedContext);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'ok', todos: [], notReadyTasks: expect.arrayContaining([
          { ownerAccountId: scope.accountId, taskId: 'piece', reason: 'on_hold' },
        ]) } });
      }
      expect(reportReads.sort()).toEqual(['active', 'archived']);
      expect(queries).toEqual([[]]);
      expect(installedJob).toMatchObject({ version: 2, content: { v: { hold: { by: { accountId: scope.accountId } } } } });
      if (callerKind === 'workflowRun') {
        const allow = await executor.execute('tasks.internal.edit', { taskId: 'job', expectedVersion: 2,
          fields: { hold: null },
        }, { ...admittedContext, surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
        expect(allow, JSON.stringify(allow)).toMatchObject({ ok: true, result: { status: 'applied' } });
        const take = (taskId: string) => executor.execute('tasks.internal.transition', {
          taskId, expectedVersion: 1, state: 'started', claim: { kind: 'take' },
        }, admittedContext);
        expect(await take('piece')).toMatchObject({ ok: true, result: { todo: { state: 'started' } } });
        expect(installedJob).toHaveProperty('content.v.workSpendingAllowedAmount', 12);
        totalTokens = 13;
        expect(await take('next')).toMatchObject({ ok: false, errorCode: 'task_not_ready' });
        expect(installedJob).toHaveProperty('content.v.hold');
      }
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it('counts owned rows from one compact page per lead and storage, marking a continuation incomplete', async () => {
    const app = fastify();
    const origin = resolveActiveHomeHttpBaseUrl();
    const serverId = configuration.activeServerId;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'installed' })).toString('base64url')}.signature`;
    const leadSessionId = 'c111111111111111111111111';
    const child = { ...createSessionNotificationContextFixture('c222222222222222222222222'), manager: { sessionId: leadSessionId } };
    const grandchild = { ...createSessionNotificationContextFixture('c333333333333333333333333'), manager: { sessionId: child.id } };
    const archived = { ...createSessionNotificationContextFixture('c444444444444444444444444'), manager: { sessionId: leadSessionId }, archivedAt: 5 };
    const cursor = encodeV2SessionListCursorV1(child.id);
    const share = { accessLevel: 'view' as const, canApprovePermissions: false };
    const foreign = { ...createSessionNotificationContextFixture('c555555555555555555555555'), manager: { sessionId: leadSessionId }, share,
      viewer: { ...child.viewer!, relevance: { relevant: true, reasons: ['shared_directly_with_me' as const] },
        notification: { level: 'none' as const, source: 'none' as const } },
      effectiveAccess: { v: 1 as const, level: 'view' as const, sources: [{ kind: 'direct' as const, shareId: 'foreign-share' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [share] }) },
    };
    const reads: string[] = [];
    const accountingFilters: string[][] = [];
    app.post('/v2/sessions/query', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const query = SessionListQueryV1Schema.parse(request.body);
      expect(query).toMatchObject({ underSessionId: leadSessionId, includeInactive: true, scope: 'all_accessible' });
      reads.push(`${query.storage}:${query.cursor ?? ''}`);
      const nextCursor = query.storage === 'active' && !query.cursor ? cursor : null;
      const sessions = query.storage === 'archived' ? [archived] : query.cursor ? [grandchild] : [child, foreign];
      return createCompactSessionListQueryResponseFixture({ sessions, nextCursor, hasNext: nextCursor !== null,
        attentionNextCursor: null, attentionHasNext: false });
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    registerAccountingRoutes(app, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      accountingFilters.push(UsageAnalyticsQueryRequestSchema.parse(request.body).filters?.sessionIds ?? []);
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const input = {
      limit: { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' },
      members: [{ kind: 'session', sessionId: leadSessionId }, { kind: 'session', sessionId: child.id }],
      leadSessionIds: [leadSessionId], omitsOtherAccounts: false, requester: { serverId, accountId: 'installed' },
    } as const;
    const usage = createAccountServerActionDeps({ token, serverId, serverHttpBaseUrl: origin }).usageActions;
    try {
      expect(await usage.checkWorkSpendingLimitV1(input, { surface: 'agent', runtimeAccountId: 'installed' }))
        .toEqual({ status: 'reached', response: 'pause', amount: 12, bound: 'at_least' });
      expect(reads.sort()).toEqual(['active:', 'archived:']);
      expect(accountingFilters).toEqual([[leadSessionId, child.id, archived.id]]);
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it('uses one scoped Usage query and reads neither Usage nor Settings for another requester', async () => {
    const app = fastify();
    const origin = resolveActiveHomeHttpBaseUrl();
    const serverId = configuration.activeServerId;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'installed' })).toString('base64url')}.signature`;
    const reads: string[] = [];
    app.addHook('onRequest', async request => {
      reads.push(request.url.split('?')[0]);
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    registerAccountingRoutes(app, async request => {
      const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
      expect(query.filters?.sessionIds).toEqual(['lead', 'worker']);
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const usage = createAccountServerActionDeps({ token, serverId, serverHttpBaseUrl: origin }).usageActions;
    const input = {
      limit: { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' },
      members: [{ kind: 'session', sessionId: 'lead' }, { kind: 'session', sessionId: 'worker' }],
      omitsOtherAccounts: false,
      requester: { serverId, accountId: 'installed' },
    } as const;
    try {
      expect(await usage.checkWorkSpendingLimitV1(input, { surface: 'cli', runtimeAccountId: 'installed' }))
        .toEqual({ status: 'reached', response: 'pause', amount: 12, bound: 'exact' });
      expect(reads.filter(path => path.startsWith('/v2/usage/'))).toEqual(['/v2/usage/query-batch']);
      reads.length = 0;
      expect(await usage.checkWorkSpendingLimitV1({ ...input, requester: { serverId, accountId: 'guest' } },
        { surface: 'cli', runtimeAccountId: 'guest' })).toEqual({ status: 'limit_not_known_here' });
      expect(await usage.checkWorkSpendingLimitV1(input,
        { surface: 'cli', runtimeAccountId: 'guest' })).toEqual({ status: 'limit_not_known_here' });
      expect(reads).toEqual([]);
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });
});

describe('CLI and MCP personal usage Account transport', () => {
  it('uses the connected Account Settings revision and reads only when it changes', async () => {
    const app = fastify();
    const requests: string[] = [];
    app.addHook('onRequest', async request => { requests.push(request.method + ' ' + request.url.split('?')[0]); });
    const origin = resolveActiveHomeHttpBaseUrl();
    const credentials = { token: 'usage-owned-settings-token', encryption: null };
    const currentness = createAccountEncryptionCurrentnessFixture({ settingsVersion: 7 });
    const held = createAccountEncryptionCurrentnessObservation({ accountId: 'account',
      accountE2eeCustody: () => 'absent',
      readFresh: async () => { throw new Error('Currentness is already held'); },
      unavailable: () => new Error('Currentness is unavailable'),
    });
    held.connected({ refresh: false });
    held.receiveWitness(currentness);
    const release = registerConnectedAccountEncryptionCurrentness({
      token: credentials.token, accountId: 'account', serverBaseUrl: origin,
    }, held, { pushOnly: true });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      scopeKey: resolveAccountSettingsScopeKey(credentials), settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    app.get('/v1/account/encryption/currentness', async () => currentness);
    app.get('/v2/account/settings', async () => ({ version: 8, content: { t: 'plain', v: {} } }));
    registerAccountingRoutes(app, async () => response);
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: credentials.token, credentials, serverId: configuration.activeServerId, serverHttpBaseUrl: origin,
        resolveServerFeaturesSnapshot: () => undefined }),
    });
    const run = () => executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
      includeAccounting: true, includeComparison: false, includeQuota: false, includeWorkEvidence: false,
      includeSessionEvidence: false, includeTranscriptEvidence: false, includeCoach: false,
    }] }, { surface: 'cli', serverId: configuration.activeServerId });
    try {
      expect(await run()).toMatchObject({ ok: true, result: { results: [{ accounting: { totals: response.totals } }] } });
      expect(requests.splice(0)).toEqual(['POST /v2/usage/query-batch']);
      held.receiveWitness({ ...currentness, settingsVersion: 8 });
      expect(await run()).toMatchObject({ ok: true });
      expect(requests.sort()).toEqual(['GET /v2/account/settings', 'POST /v2/usage/query-batch']);
    } finally { release(); held.dispose(); cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it('reads the requesting Account when another Account has active Settings and currentness', async () => {
    const app = fastify();
    const origin = resolveActiveHomeHttpBaseUrl();
    const tokenFor = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
    const requester = { token: tokenFor('account-a'), encryption: null };
    const incumbent = { token: tokenFor('account-b'), encryption: null };
    const currentness = createAccountEncryptionCurrentnessFixture({ settingsVersion: 7 });
    const held = createAccountEncryptionCurrentnessObservation({
      accountId: 'account-b',
      accountE2eeCustody: () => 'absent',
      readFresh: async () => { throw new Error('Currentness is already held for Account B'); },
      unavailable: () => new Error('Currentness is unavailable'),
    });
    held.connected({ refresh: false });
    held.receiveWitness(currentness);
    const release = registerConnectedAccountEncryptionCurrentness({
      token: incumbent.token, accountId: 'account-b', serverBaseUrl: origin,
    }, held, { pushOnly: true });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      scopeKey: resolveAccountSettingsScopeKey(incumbent), settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });

    const reads = { currentness: 0, settings: 0, accounting: 0 };
    app.addHook('preHandler', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${requester.token}`);
      expect(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBeUndefined();
    });
    app.get('/v1/account/encryption/currentness', async () => {
      reads.currentness++;
      return currentness;
    });
    app.get('/v2/account/settings', async () => {
      reads.settings++;
      return { version: 7, content: { t: 'plain', v: {} } };
    });
    registerAccountingRoutes(app, async () => {
      reads.accounting++;
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: requester.token, credentials: requester,
        serverId: configuration.activeServerId, serverHttpBaseUrl: origin, resolveServerFeaturesSnapshot: () => undefined }),
    });
    try {
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
        includeAccounting: true, includeComparison: false, includeQuota: false, includeWorkEvidence: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeCoach: false,
      }] }, { surface: 'cli', serverId: configuration.activeServerId });
      expect(result).toMatchObject({ ok: true, result: { results: [{ accounting: { totals: response.totals } }] } });
      expect(reads).toEqual({ currentness: 1, settings: 1, accounting: 1 });
    } finally { release(); held.dispose(); cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it('does not read private Account settings for public personal accounting', async () => {
    const app = fastify();
    const counts = { currentness: 0, settings: 0, accounting: 0 };
    app.get('/v1/account/encryption/currentness', async () => {
      counts.currentness++;
      return createAccountEncryptionCurrentnessFixture();
    });
    app.get('/v2/account/settings', async () => {
      counts.settings++;
      return { version: 1, content: { t: 'plain', v: {} } };
    });
    registerAccountingRoutes(app, async () => {
      counts.accounting++;
      return response;
    });
    const origin = 'http://usage-public-accounting.test';
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'fixture', serverId: 'home', serverHttpBaseUrl: origin,
        resolveServerFeaturesSnapshot: () => undefined }),
    });
    try {
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
        population: 'public_eligible_personal', includeAccounting: true,
        includeComparison: false, includeQuota: false, includeWorkEvidence: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeCoach: false,
      }] }, { surface: 'cli', serverId: 'home' });
      expect(result).toMatchObject({ ok: true, result: { results: [{ accounting: { totals: response.totals } }] } });
      expect(counts).toEqual({ currentness: 0, settings: 0, accounting: 1 });
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });


  it('does not acquire Account storage or Settings for a query with all sources disabled', async () => {
    const app = fastify();
    const requests: string[] = [];
    app.addHook('onRequest', async request => { requests.push(request.method + ' ' + request.url); });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    const serverHttpBaseUrl = 'http://usage-without-sources.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl }),
    });
    try {
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
        includeAccounting: false, includeQuota: false, includeWorkEvidence: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeCoach: false,
      }] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(requests).toEqual([]);
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it('returns the Accounting refusal and retires held Settings before Coach can start', async () => {
    const app = fastify();
    const settingsEntered = createDeferred();
    const releaseSettings = createDeferred();
    const settingsReplied = createDeferred();
    const caller = new AbortController();
    let settingsSignal: Readonly<{ aborted: boolean }> | undefined;
    let coachReads = 0;
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v1/account/profile', async () => ({ id: 'account' }));
    app.get('/v2/account/settings', async () => {
      settingsEntered.resolve();
      await releaseSettings.promise;
      return { version: 1, content: { t: 'plain', v: {} } };
    });
    app.addHook('onResponse', async request => {
      if (request.url === '/v2/account/settings') settingsReplied.resolve();
    });
    app.get(`/v1/kv/${encodeURIComponent(USAGE_COACH_SUPPRESSIONS_KV_KEY)}`, async (_request, reply) => {
      coachReads++;
      return reply.code(404).send({ error: 'not_found' });
    });
    registerAccountingRoutes(app, async (_request, reply) => {
      await settingsEntered.promise;
      return reply.code(401).send({ error: 'not_authenticated' });
    });
    const serverHttpBaseUrl = 'http://usage-accounting-refusal.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const send = axios.request.bind(axios);
    vi.spyOn(axios, 'request').mockImplementation(config => {
      if (config.url === `${serverHttpBaseUrl}/v2/account/settings`) settingsSignal = config.signal;
      return send(config);
    });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl }),
    });
    const pending = executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
      period: { startMs: 100, endMs: 200 }, includeAccounting: true, includeComparison: false,
      includeSessionEvidence: true, includeCoach: true,
    }] }, { surface: 'cli', serverId: 'home', signal: caller.signal });
    try {
      expect(await pending).toEqual({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' });
      expect(caller.signal.aborted).toBe(false);
      expect.soft(settingsSignal?.aborted).toBe(true);
      releaseSettings.resolve();
      await settingsReplied.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(coachReads).toBe(0);
    } finally {
      releaseSettings.resolve();
      await app.close();
    }
  });

  it.each(['today', 'year'] as const)('names the failure of a %s read while the Home fails accounting and Coach dismissals alike', async relative => {
    const app = fastify();
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v1/account/profile', async () => ({ id: 'account' }));
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    app.get('/v1/kv/:key', async (_request, reply) => reply.code(503).send({ error: 'unavailable' }));
    registerAccountingRoutes(app, async (_request, reply) => reply.code(503).send({ error: 'usage_query_failed' }));
    const serverHttpBaseUrl = 'http://usage-failed-home.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl }),
    });
    try {
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{ period: { relative } }] },
        { surface: 'cli', serverId: 'home' });
      expect(result).toMatchObject({ ok: true, result: { results: [{ sources: expect.arrayContaining([
        expect.objectContaining({ source: 'accounting', status: 'error', errorCode: 'usage_query_failed' }),
      ]) }] } });
    } finally {
      await app.close();
    }
  });

  it('starts no more cold quota registry reads after returning a terminal Accounting refusal', async () => {
    const fs = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { reloadConfiguration } = await import('@/configuration');
    const { resolvePluginStorePaths } = await import('@/plugins/store/paths');
    const home = await fs.mkdtemp(join(tmpdir(), 'happier-usage-quota-refusal-'));
    const { registryCurrentFilePath } = resolvePluginStorePaths({ happyHomeDir: home });
    const app = fastify();
    const profileReplied = createDeferred();
    const settingsReplied = createDeferred();
    const releaseRegistry = createDeferred();
    const missingRegistry = Object.assign(new Error('Empty local plugin registry'), { code: 'ENOENT' });
    let refuseAccounting = true;
    let registryReads = 0;
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    const readFile = fs.readFile;
    const registryBoundary = vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      if (args[0] !== registryCurrentFilePath) return readFile(...args);
      registryReads++;
      if (registryReads === 1 && refuseAccounting) await releaseRegistry.promise;
      throw missingRegistry;
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v1/account/profile', async () => ({
      id: 'account', connectedAccountsV4: [{
        ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'work' },
        status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: '1', scopes: [],
      }],
    }));
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    app.addHook('onResponse', async request => {
      if (request.url === '/v1/account/profile') profileReplied.resolve();
      if (request.url === '/v2/account/settings') settingsReplied.resolve();
    });
    registerAccountingRoutes(app, async (_request, reply) => {
      if (!refuseAccounting) return response;
      await Promise.all([profileReplied.promise, settingsReplied.promise]);
      // Allow speculative imports to settle while the first registry read is held.
      await vi.dynamicImportSettled();
      return reply.code(401).send({ error: 'not_authenticated' });
    });
    const serverHttpBaseUrl = 'http://usage-cold-quota-refusal.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({
        token: 'owner-token', serverId: 'home', serverHttpBaseUrl,
        resolveServerFeaturesSnapshot: () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
      }),
    });
    const query = () => executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
      period: { startMs: 100, endMs: 200 }, includeAccounting: true, includeComparison: false,
      includeQuota: true, includeSessionEvidence: false, includeWorkEvidence: false, includeCoach: false,
    }] }, { surface: 'cli', serverId: 'home' });
    try {
      expect(await query()).toEqual({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' });
      const readsAtReturn = registryReads;
      releaseRegistry.resolve();
      await vi.dynamicImportSettled();
      const readsAfterRefusal = registryReads - readsAtReturn;
      const readsBeforeControl = registryReads;
      refuseAccounting = false;
      const admitted = await query();
      const [slice] = UsageQueryBatchResultSchema.parse(admitted.ok ? admitted.result : undefined).results;
      expect(slice?.accounting?.totals.tokens.total).toBe(response.totals.tokens.total);
      expect(registryReads).toBeGreaterThan(readsBeforeControl);
      expect(readsAfterRefusal).toBe(0);
    } finally {
      releaseRegistry.resolve();
      registryBoundary.mockRestore();
      cleanup?.();
      cleanup = undefined;
      vi.unstubAllEnvs();
      reloadConfiguration();
      await app.close();
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it('returns the typed Settings partial result while Profile is held', async () => {
    const app = fastify();
    const profileEntered = createDeferred();
    const releaseProfile = createDeferred();
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v1/account/profile', async () => {
      profileEntered.resolve();
      await releaseProfile.promise;
      return { id: 'account' };
    });
    app.get('/v2/account/settings', async (_request, reply) => {
      await profileEntered.promise;
      return reply.code(404).send({ error: 'not_found' });
    });
    registerAccountingRoutes(app, async () => response);
    const serverHttpBaseUrl = 'http://usage-settings-refusal.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl }),
    });
    const pending = executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
      period: { startMs: 100, endMs: 200 }, includeAccounting: true, includeComparison: false,
      includeQuota: true, includeSessionEvidence: false,
    }] }, { surface: 'cli', serverId: 'home' });
    try {
      let completed: Awaited<typeof pending> | undefined;
      void pending.then(result => { completed = result; });
      await vi.waitFor(() => expect(completed?.ok).toBe(true));
      const { results: [slice] } = UsageQueryBatchResultSchema.parse(completed?.ok ? completed.result : undefined);
      expect(slice?.accounting?.totals.tokens.total).toBe(response.totals.tokens.total);
      expect(slice?.sources).toContainEqual({ source: 'quota', status: 'unsupported', errorCode: 'unsupported' });
    } finally {
      releaseProfile.resolve();
      await pending;
      await app.close();
    }
  });

  it('returns the recipient pool windows through the existing MCP Usage Action', async () => {
    const app = fastify();
    const machineId = 'recipient-machine';
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, groupId: 'borrowed' },
      incarnation: 'fixture-pool', displayName: null, policy: {}, activeConnectedAccountId: null,
      generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 100, updatedAt: 150,
      members: ['first', 'second'].map(memberKey => ({ v: 1, memberKey,
        teamCredential: { teamId: 'team', resourceId: memberKey }, state: {}, createdAt: 100, updatedAt: 150 })),
    });
    const now = Date.now();
    const borrowedQuota = [100, 31].map((remainingPct, index) => ({
      profileId: index === 0 ? 'team:first' : 'team:second',
      freshness: { capturedAtMs: now, staleAfterMs: 1_000 },
      windows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000, remainingPct, resetsAt: now + 60_000 }],
    }));
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    app.get('/v1/account/profile', async () => ({ id: 'recipient', connectedAccountsV4: [], connectedAccountGroupsV4: [group] }));
    app.get(`/v1/machines/${machineId}`, async () => ({
      machine: { ...createAvailableSessionSpawnMachineSnapshot(machineId), storageMode: 'plain',
        activeAt: Date.now(), presenceProtocolVersion: 1 },
    }));
    let responseGroup = group.ref;
    socketBoundary.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
      expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
      expect(payload).toMatchObject({ method: `${machineId}:${CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD}` });
      return { ok: true, result: { group: responseGroup, observedAtMs: now, borrowedQuota, selection: {
        selected: null, reason: 'manual_strategy', excluded: [],
        decisionTrace: { activeProfileId: null, reason: 'manual_strategy', strategy: 'manual', selectionBasis: 'manual_strategy',
          sticky: false, orderedEligibleCandidates: [], candidates: [] },
      } } };
    } }));
    const serverHttpBaseUrl = 'http://recipient-usage.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'recipient-token', serverId: 'home', serverHttpBaseUrl,
    }) });
    const parseSelection = vi.spyOn(ConnectedServicePoolSelectionGetResponseV1Schema, 'parse');
    try {
      const readPool = () => executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{ machines: [machineId],
        includeAccounting: false, includeComparison: false, includeQuota: true, includeQuotaHistory: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false,
      }] }, { surface: 'mcp', serverId: 'home' });
      const result = await readPool();
      expect.soft(parseSelection).toHaveBeenCalledTimes(1);
      expect(result.ok).toBe(true);
      const { results } = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined);
      expect(results[0]?.pooledHeadline).toEqual({ kind: 'member_count', accountCount: 2 });
      expect(results[0]?.pools).toMatchObject([{ group: group.ref, memberAccountIds: borrowedQuota.map(row => row.profileId),
        selection: { status: 'available', machineId, value: { borrowedQuota } } }]);
      responseGroup = { ...group.ref, groupId: 'other-pool' };
      const mismatched = await readPool();
      const mismatchedPool = UsageQueryBatchResultSchema.parse(mismatched.ok ? mismatched.result : undefined).results[0]?.pools?.[0];
      expect(mismatchedPool?.selection).toEqual({ status: 'unknown', machineId, errorCode: 'pool_selection_unavailable' });
    } finally {
      parseSelection.mockRestore();
      await app.close();
    }
  });

  it('starts pool selection alongside Accounting and reads Session evidence before pools settle', async () => {
    const app = fastify();
    const releaseAccounting = createDeferred();
    const releaseSettings = createDeferred();
    const releasePools = createDeferred();
    const enteredAccounting = createDeferred();
    const machineIds = ['first-machine', 'second-machine'];
    const groups = Array.from({ length: 3 }, (_, index) => QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, groupId: `pool-${index}` },
      incarnation: `pool-lifetime-${index}`, displayName: null, policy: {}, activeConnectedAccountId: null,
      generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 100, updatedAt: 150, members: [],
    }));
    let accountingRequests = 0;
    let evidenceRequests = 0;
    let machineReads = 0;
    const poolRequests: string[] = [];
    app.post('/v2/usage/query-batch', async request => {
      accountingRequests++;
      enteredAccounting.resolve();
      await releaseAccounting.promise;
      const body = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
      return { v: 1, results: body.queries.map(query => ({ query, value: response })) };
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => {
      await releaseSettings.promise;
      return { version: 1, content: { t: 'plain', v: {} } };
    });
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: groups }));
    app.get<{ Params: { id: string } }>('/v1/machines/:id', async ({ params }) => {
      machineReads++;
      return { machine: { ...createAvailableSessionSpawnMachineSnapshot(params.id), storageMode: 'plain',
        activeAt: Date.now(), presenceProtocolVersion: 1 } };
    });
    app.post(USAGE_SESSION_EVIDENCE_PATH, async request => {
      evidenceRequests++;
      const body = UsageSessionEvidenceRequestSchema.parse(request.body);
      return UsageSessionEvidenceResponseSchema.parse({
        requests: body.requests.map(({ query }) => ({ query, sessionIds: [] })), results: [],
      });
    });
    socketBoundary.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
      expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
      const packet = z.object({ method: z.string() }).parse(payload);
      expect(machineIds.some(machineId => packet.method === `${machineId}:${CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD}`)).toBe(true);
      poolRequests.push(packet.method);
      await releasePools.promise;
      return { ok: true, result: { status: 'unavailable', code: 'unsupported' } };
    } }));
    const serverHttpBaseUrl = 'http://usage-read-depth.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl }),
    });
    const base = { includeAccounting: true, includeComparison: false, includeQuota: false, includeQuotaHistory: false,
      includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false };
    const queries = [
      ...Array.from({ length: 50 }, (_, index) => ({ ...base, includeQuota: true, period: { startMs: 100 + index, endMs: 200 },
        machines: [machineIds[index % machineIds.length]!] })),
      { ...base, period: { startMs: 100, endMs: 200 }, includeSessionEvidence: true },
    ];
    const result = executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries }, { surface: 'cli', serverId: 'home' });
    // The boundary holds the two replies independently, so each dependency
    // assertion measures which reads have started, regardless of RTT.
    const entered = (readCount: () => number) => vi.waitFor(() => expect(readCount()).toBeGreaterThan(0))
      .then(() => true, () => false);
    try {
      await Promise.race([enteredAccounting.promise, result.then(() => {
        throw new Error('Usage completed without requesting the Accounting batch');
      })]);
      const poolsBeforeAccounting = await entered(() => poolRequests.length);
      expect.soft(evidenceRequests).toBe(0);
      releaseSettings.resolve();
      releaseAccounting.resolve();
      const evidenceBeforePools = await entered(() => evidenceRequests);
      releasePools.resolve();
      const completed = await result;
      const slices = UsageQueryBatchResultSchema.parse(completed.ok ? completed.result : undefined).results;
      expect.soft(slices).toHaveLength(51);
      expect.soft(slices.every(slice => slice.accounting?.totals.tokens.total === response.totals.tokens.total)).toBe(true);
      expect.soft(slices.filter(slice => slice.requestedQuery.machines.length === 1).every(slice =>
        slice.pools?.length === groups.length && slice.pools.every(pool => pool.selection.status === 'unsupported'
          && pool.selection.errorCode === 'unsupported' && pool.selection.machineId === slice.requestedQuery.machines[0]))).toBe(true);
      expect.soft({ accountingRequests, evidenceRequests, poolRequests: poolRequests.length })
        .toEqual({ accountingRequests: 1, evidenceRequests: 1, poolRequests: machineIds.length * groups.length });
      expect.soft(socketBoundary).toHaveBeenCalledTimes(1);
      expect.soft(machineReads).toBe(machineIds.length);
      expect({ poolsBeforeAccounting, evidenceBeforePools }).toEqual({ poolsBeforeAccounting: true, evidenceBeforePools: true });
    } finally {
      releaseAccounting.resolve();
      releaseSettings.resolve();
      releasePools.resolve();
      await result;
      cleanup?.();
      cleanup = undefined;
      await app.close();
    }
  });

  it('returns only granted App calls when an Environment API token asks for quota, Work and Session evidence', async () => {
    const app = fastify();
    const ref = { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'work' };
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service: ref.service, groupId: 'private-pool' }, incarnation: 'pool-lifetime', displayName: null,
      policy: {}, activeConnectedAccountId: ref.accountId, generation: 1, runtimeStateRevision: 1, state: {},
      createdAt: 100, updatedAt: 150, members: [{ v: 1, connectedAccountId: ref.accountId, state: {}, createdAt: 100, updatedAt: 150 }],
    });
    const requests: string[] = [];
    app.addHook('onRequest', async request => { requests.push(request.url.split('?')[0]!); });
    // The signed HTTP transport sends logical GETs as framed POSTs.
    app.post('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.post('/v1/account/profile', async () => ({
      id: 'account', connectedAccountGroupsV4: [group], connectedAccountsV4: [{
        ref, status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: '1', scopes: [],
      }],
    }));
    app.post('/v1/account/usage/prices', async () => bundledUsageModelPriceCatalog);
    const refusals = [
      { status: 403, body: { error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission', details: { reason: 'target_not_granted' } } },
      { status: 403, body: { error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission', details: { reason: 'environment_not_granted' } } },
      { status: 401, body: { error: 'invalid_token', authorizationRefusal: 'principal' } },
    ] as const;
    let homeRefusal: (typeof refusals)[number] | undefined;
    app.post(bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), async (_request, reply) => {
      if (!homeRefusal) throw new Error('Expected a collector refusal');
      return reply.code(homeRefusal.status).send(homeRefusal.body);
    });
    registerAccountingRoutes(app, async () => response);
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });

    const target = { kind: 'machine' as const, machineId: 'collector' };
    const grant = ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: ['usage'], ids: [] },
      targets: { sessions: [], machines: [target.machineId], environments: ['staging'] },
    });
    const externalActionCredential = { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'home-minted-invocation', binding: {
        ...externalActionCredential, serverIdentityId: 'home', custodianAccountId: 'account',
        installationId: 'installation', machineId: target.machineId, actionId: USAGE_QUERY_ACTION_ID_V1,
        requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target,
      },
    });
    const accountAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...authorization, token: 'home-minted-account-usage-invocation',
      binding: { ...authorization.binding, grant: { ...grant, targets: null } },
    });
    const ownedEnvironmentCalls = new Map([['staging', 3], ['production', 5]]);
    let collectorMachineId = target.machineId;
    const listEnvironments = vi.fn(async (environmentIds: string[]) => ({ ok: true as const, nextCursor: null,
      items: environmentIds.filter(id => ownedEnvironmentCalls.has(id)).map(id =>
        createDeploymentEnvironmentHeaderV1({ id, serverId: 'home', telemetryMachineId: collectorMachineId })) }));
    const keys = installationKeyPairFixture();
    app.post('/v1/deployments/environments', async request => {
      const framed = decodeExternalActionHttpBodyV1(request.body);
      if (!framed) throw new Error('The signed Environment request must be framed');
      const path = new URL(request.url, 'http://usage.test');
      expect(path.searchParams.get('serverId')).toBe('home');
      const signedAuthorization = framed.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === accountAuthorization.token
        ? accountAuthorization : authorization;
      expect(framed.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1);
      expect(framed.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(signedAuthorization.token);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: signedAuthorization.token,
        effectActionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, requestId: signedAuthorization.binding.requestId,
        target, installationId: 'installation', method: 'GET', path: request.url,
        signature: String(framed.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
      return listEnvironments(path.searchParams.getAll('environmentIds'));
    });
    const deploymentDeps = createCliActionDeps({
      token: 'daemon-token', credentials: { token: 'daemon-token', encryption: null },
      sessionId: 'test-session', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'http://usage.test',
      externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation',
    });
    const routeCollector = vi.fn();
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({
        token: 'daemon-token', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'http://usage.test',
        externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey,
        externalActionMachineInstallationId: 'installation',
      }),
      deploymentAction: deploymentDeps.deploymentAction,
      deploymentReadArtifactHeaders: deploymentDeps.deploymentReadArtifactHeaders,
      routeHostChildAction: async ({ input, context }) => {
        routeCollector(input);
        expect(context.externalActionTarget).toEqual({ kind: 'machine', machineId: collectorMachineId });
        const { input: { source, since, until } } = z.object({ input: z.object({
          source: z.object({ kind: z.literal('environment'), serverId: z.literal('home'), environmentId: z.string() }),
          since: z.literal(100), until: z.literal(200),
        }) }).parse(input);
        const callCount = ownedEnvironmentCalls.get(source.environmentId);
        if (!callCount) throw new Error('Expected an Account-owned Environment');
        if (homeRefusal) {
          const minted = await mintExternalActionExecutionAuthorization({
            actionId: ACTION_INVOKE_ACTION_ID_V1, serverHttpBaseUrl: 'http://usage.test',
            signRequest: async () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token }),
            machineId: collectorMachineId,
            envelope: { v: 1, requestId: context.actionRequestId!, target: { kind: 'machine', machineId: collectorMachineId },
              input: null },
          });
          if (minted.ok) throw new Error('Expected Home to refuse the collector');
          return { ok: false, errorCode: minted.code, error: minted.code, details: minted.details };
        }
        return { ok: true, result: { ok: true, source, since, until,
          items: [{ bucketStartMs: 0, provider: null, modelId: null, requestedModel: null, operation: null, callCount,
            tokens: response.totals.tokens, tokenCategories: response.totals.tokens, reportedCost: { amount: 3, currency: 'USD' },
            firstSeenMs: 150, lastSeenMs: 150 }],
          coverage: { callCount, tokenCategoryCallCount: callCount, reportedCostCallCount: callCount, lostObservations: 0, reason: null },
        } };
      },
    });
    const requested = {
      period: { startMs: 100, endMs: 200 }, sources: [], includeComparison: false,
      includeQuota: true, includeQuotaHistory: true, includeSessionEvidence: true, includeWorkEvidence: true, includeActivity: true,
    };
    try {
      const context = {
        surface: 'api' as const, serverId: 'home', externalActionTarget: target, externalActionCredential,
        externalActionExecutionAuthorization: authorization,
      };
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [requested] }, context);
      if (!result.ok) throw new Error(JSON.stringify(result));
      const { results } = UsageQueryBatchResultSchema.parse(result.result);
      expect(results).toHaveLength(1);
      const slice = results[0]!;
      expect(slice, JSON.stringify({ sources: slice.sources, requests })).toMatchObject({
        shownQuery: { sources: [usageAppCallsSourceId('staging')] },
        accounting: { totals: { eventCount: 3 } },
      });
      for (const key of ['quota', 'pools', 'work', 'workSummary', 'mergedOutcomes', 'coach'] as const) {
        expect(slice[key], key).toBeUndefined();
      }
      // The footprint can derive from App accounting alone. Session facts cannot.
      if (slice.howYouWork) {
        expect(slice.howYouWork).toMatchObject({
          activity: null, collaboration: null, inputs: null, intervals: null, nightShift: null,
          permissions: null, runLengths: null, steering: null, todayInParallel: null,
        });
      }
      expect(slice.accounting?.activity).toBeUndefined();
      expect(slice.accounting?.messageStats).toBeUndefined();
      expect(slice.accounting?.sessionIds).toBeUndefined();
      expect(slice.accounting?.sessionMembership).toBeUndefined();
      expect(slice.sources.filter(row => row.source === 'work' || row.source === 'how_you_work')).toEqual([
        { source: 'work', status: 'not_loaded' }, { source: 'how_you_work', status: 'not_loaded' },
      ]);
      expect(slice.sources.filter(row => /^(quota|selection)(:|$)/.test(row.source))).toEqual([]);
      // App accounting has no connected quota or pool operand.
      expect(requests).not.toContain('/v1/account/profile');
      expect(requests.filter(path => path === USAGE_SESSION_EVIDENCE_PATH || path.startsWith('/v2/usage/')
        || path.includes('/provider-account-usage/'))).toEqual([]);
      expect(socketBoundary).not.toHaveBeenCalled();
      const recapAction = USAGE_PRIVATE_RECAP_ACTION_IDS.compose;
      const recapContext = { ...context, externalActionExecutionAuthorization: {
        ...authorization, binding: { ...authorization.binding, actionId: recapAction },
      } };
      expect(await executor.execute(recapAction, { query: normalizeUsageQuery(requested), selectedFields: ['tokens'] }, recapContext))
        .toMatchObject({ ok: true, result: { kind: 'composed', facts: { tokens: { total: 12 } } } });
      const foreign = { ...requested, sources: [usageAppCallsSourceId('production')] };
      const outOfScope = { ok: false, errorCode: 'credential_scope_denied', details: { reason: 'environment_not_granted' } };
      expect(await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [foreign] }, context)).toMatchObject(outOfScope);
      expect(await executor.execute(recapAction, { query: normalizeUsageQuery(foreign), selectedFields: ['tokens'] }, recapContext))
        .toMatchObject(outOfScope);
      expect(listEnvironments.mock.calls).toEqual([[['staging']], [['staging']]]);
      expect(requests).not.toContain('/v1/artifacts/read');
      const accountContext = { ...context,
        externalActionCredential: { ...externalActionCredential, grant: { ...grant, targets: null } },
        externalActionExecutionAuthorization: accountAuthorization,
      };
      const accountQuery = normalizeUsageQuery({
        ...requested, sources: [...ownedEnvironmentCalls.keys()].map(usageAppCallsSourceId),
        includeQuota: false, includeQuotaHistory: false, includeSessionEvidence: false, includeWorkEvidence: false,
      });
      const accountResult = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [accountQuery] }, accountContext);
      expect(accountResult).toMatchObject({ ok: true, result: { results: [{
        shownQuery: { sources: accountQuery.sources },
        accounting: { totals: { eventCount: [...ownedEnvironmentCalls.values()].reduce((sum, calls) => sum + calls, 0) } },
      }] } });
      expect(requests).not.toContain('/v1/artifacts/read');
      const before = routeCollector.mock.calls.length;
      for (const refusal of refusals) {
        collectorMachineId = refusal === refusals[0] ? 'foreign-machine' : target.machineId;
        homeRefusal = refusal;
        const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [requested] }, context);
        expect.soft(result).toMatchObject({ ok: true, result: { results: [{ sources: expect.arrayContaining([
          expect.objectContaining({ source: 'accounting', status: 'error', errorCode: refusal.body.error,
            details: 'details' in refusal.body ? refusal.body.details : refusal.body }),
        ]) }] } });
      }
      expect(routeCollector).toHaveBeenCalledTimes(before + refusals.length);
      expect(await executor.execute('deployments.environments.list', { serverId: 'home' }, context))
        .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    } finally { await app.close(); }
  });

  it.each([
    { state: 'absent', encryption: null },
    { state: 'invalid', encryption: { type: 'legacy' as const, secret: new Uint8Array(1) } },
    { state: 'inconsistent', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(3) } },
  ])('returns the typed Account Activity refusal for $state local material without reading private evidence', async ({ encryption }) => {
    const app = fastify();
    const credentials = { token: 'owner-token', encryption };
    const accounting = { ...response, contributions: [{
      id: 'contribution', observedAtMs: 150, sessionId: 'session', turnId: 'turn', agentId: 'codex',
      modelId: null, machineId: 'machine', projectKey: 'project', workspaceId: null, source: 'session',
      tokens: response.totals.tokens, cost: response.totals.cost,
    }] };
    registerAccountingRoutes(app, async () => accounting);
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'current',
    }));
    const readPrivateEvidence = vi.fn(async () => ({ results: [] }));
    app.post(USAGE_SESSION_EVIDENCE_PATH, readPrivateEvidence);
    const origin = 'http://usage-account-crypto.test';
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: origin,
    }) });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeQuota: false,
      includeQuotaHistory: false, includeComparison: false, includeSessionEvidence: true, includeWorkEvidence: true });
    try {
      const result = await executor.execute('usage.query', { queries: [query] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok).toBe(true);
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      expect.soft(slice.accounting?.totals).toEqual(response.totals);
      expect.soft(slice.sources).toContainEqual(expect.objectContaining({
        source: 'work', status: 'unknown', unreadSessions: { failed: 1 },
      }));
      expect.soft(slice.workSummary?.mergedPrCount).toBeUndefined();
      expect.soft(slice.howYouWork?.intervals).toBeNull();
      expect.soft(readPrivateEvidence).not.toHaveBeenCalled();
      expect(slice.sources).toContainEqual(expect.objectContaining({
        source: 'how_you_work', status: 'error', errorCode: 'account_storage_currentness_unavailable',
      }));
    } finally { await app.close(); }
  });

  it('distinguishes a missing Session from a missing Usage operation without re-polling or retaining values', async () => {
    const app = fastify();
    let state: 'available' | 'not_found' | 'Session not found' | 'missing_operation' = 'available';
    let reads = 0;
    registerAccountingRoutes(app, async (_request, reply) => {
      reads += 1;
      if (state === 'available') return response;
      return reply.code(404).send(state === 'missing_operation'
        ? { message: 'Route POST:/v2/usage/query not found', error: 'Not Found', statusCode: 404 }
        : { error: state });
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-retired-session.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-retired-session.test' }) });
    const read = async () => {
      const result = await executor.execute('usage.query', { queries: [{ session: ['owned-session'],
        includeQuotaHistory: false, includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false }] },
      { surface: 'cli', serverId: 'home' });
      expect(result.ok).toBe(true);
      return UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
    };
    try {
      expect((await read()).accounting?.totals.tokens.total).toBe(12);
      for (const next of ['not_found', 'Session not found', 'missing_operation'] as const) {
        state = next;
        const before = reads;
        const slice = await read();
        expect(slice.sources.find(source => source.source === 'accounting')).toMatchObject(next === 'missing_operation'
          ? { status: 'unsupported', errorCode: 'unsupported' } : { status: 'error', errorCode: 'denied' });
        expect(slice.accounting).toBeUndefined();
        expect(slice.pending).toBe(false);
        expect(reads - before).toBe(1);
      }
    } finally { await app.close(); }
  });
  it.each([
    { status: null, expected: { status: 'unsupported', errorCode: 'no_connected_accounts' } },
    { status: 'needs_reauth' as const, expected: { status: 'error', errorCode: 'connected_account_needs_reauth' } },
    { status: 'connected' as const, expected: { status: 'unsupported', errorCode: 'no_quota_capable_accounts' } },
  ])('reports the Account quota availability through standalone Usage ($status)', async ({ status, expected }) => {
    const app = fastify();
    const keys = tweetnacl.box.keyPair();
    const credentials = { token: 'owner-token', encryption: {
      type: 'dataKey' as const, machineKey: keys.secretKey, publicKey: keys.publicKey,
    } };
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(keys.publicKey),
    }));
    app.get('/v2/account/settings', async () => ({ version: 1, content: sealAccountSettingsV2RawContent({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials, raw: {}, envelopeKind: 'encrypted', randomBytes,
    }) }));
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: status ? [{
      ref: { service: status === 'connected'
        ? { pluginId: 'happier.review.coderabbit', localId: 'coderabbit-account' }
        : { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'fixture-account' },
      status, authenticationModeId: status === 'connected' ? 'native-login' : 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
    }] : [] }));
    let quotaResolutions = 0;
    app.get('/v4/connect/qualified/provider-account-usage/sources/resolve', async (_request, reply) => {
      quotaResolutions++;
      return reply.code(404).send({ error: 'not_found' });
    });
    registerAccountingRoutes(app, async () => response);
    const serverHttpBaseUrl = 'http://usage-quota-availability.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl,
    }) });
    const period = { relative: 'today' } as const;
    try {
      const control = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{ period,
        includeQuota: false, includeComparison: false, includeSessionEvidence: false,
        includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false,
      }] }, { surface: 'cli', serverId: 'home' });
      expect(UsageQueryBatchResultSchema.parse(control.ok ? control.result : undefined).results[0]?.accounting?.totals)
        .toEqual(response.totals);

      const query = normalizeUsageQuery({ period, includeAccounting: false, includeComparison: false,
        includeQuota: true, includeQuotaHistory: status !== 'connected', includeQuotaExactHistory: false, includeSessionEvidence: false,
        includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false });
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [query] }, { surface: 'cli', serverId: 'home' });
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      expect(slice.key).toBe(getUsageQueryKey(query));
      expect(slice.sources.find(source => source.source === 'quota')).toEqual({ source: 'quota', ...expected });
      expect(slice.quota).toBeUndefined();
      expect(slice.pending).toBe(false);
      expect(quotaResolutions).toBe(0);
    } finally { await app.close(); }
  });

  it('keeps the Profile authority refusal on Usage quota while Accounting still lands', async () => {
    const app = fastify();
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/account/profile', async (_request, reply) => reply.code(403).send({ error: 'present_user_required' }));
    registerAccountingRoutes(app, async () => response);
    const serverHttpBaseUrl = 'http://usage-quota-profile-refusal.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl }) });
    try {
      const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [{
        includeQuota: true, includeQuotaHistory: false, includeComparison: false, includeSessionEvidence: false,
        includeTranscriptEvidence: false, includeWorkEvidence: false,
      }] }, { surface: 'cli', serverId: 'home' });
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      expect(slice.accounting?.totals).toEqual(response.totals);
      expect(slice.sources).toContainEqual(expect.objectContaining({ source: 'quota', errorCode: 'present_user_required' }));
    } finally { await app.close(); }
  });

  it('surfaces a typed scalar Usage server failure instead of collapsing it to usage_query_failed', async () => {
    const app = fastify();
    registerAccountingRoutes(app, async (_request, reply) => reply.code(503).send({
      error: 'database_transaction_timeout', statusCode: 503,
    }));
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-typed-failure.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-typed-failure.test' }) });
    try {
      const result = await executor.execute('usage.query', { queries: [{ session: ['owned-session'],
        includeQuotaHistory: false, includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false }] },
      { surface: 'cli', serverId: 'home' });
      expect(result.ok).toBe(true);
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      expect(slice.sources.find(source => source.source === 'accounting')).toMatchObject({
        status: 'error', errorCode: 'database_transaction_timeout',
      });
    } finally { await app.close(); }
  });
  it.each(['scope', 'present-user', 'database', 'eligibility-unavailable', 'expired-bearer', 'bare'] as const)('keeps whole-response Home refusals in Usage Actions (%s)', async refusal => {
    const cases = {
      scope: { status: 403, body: { error: 'credential_scope_denied', details: { reason: 'environment_not_granted' } } },
      'present-user': { status: 403, body: { error: 'present_user_required' } },
      database: { status: 503, body: { error: 'database_transaction_timeout', statusCode: 503 } },
      'eligibility-unavailable': { status: 503, body: { error: 'upstream_error' } },
      'expired-bearer': { status: 401, body: { error: 'invalid_token' } },
      bare: { status: 403, body: {} },
    };
    const { status, body } = cases[refusal];
    const app = fastify();
    const refuse = async (_request: FastifyRequest, reply: FastifyReply) => reply.code(status).send(body);
    app.get('/v1/account/usage/prices', refuse);
    app.post(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${USAGE_PRICE_ACTION_IDS.get}`, refuse);
    app.post('/v1/account/usage/prices/refresh', refuse);
    app.get('/v1/account/public-profile/view', refuse);
    app.post('/v2/usage/query', refuse);
    app.post('/v2/usage/query-batch', refuse);
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-whole-http.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-whole-http.test',
    }) });
    const caller = { surface: 'cli', serverId: 'home' } as const;
    const authenticationFailed = status === 401 || refusal === 'bare';
    const expected = status !== 401 && 'error' in body ? body.error : 'not_authenticated';
    const metadata = 'details' in body ? { details: body.details } : {};
    try {
      for (const actionId of Object.values(USAGE_PRICE_ACTION_IDS)) {
        expect.soft(await executor.execute(actionId, {}, caller), actionId).toMatchObject({ ok: false, errorCode: expected, ...metadata });
      }
      expect.soft(await executor.execute(USAGE_PUBLIC_RECAP_ACTION_IDS.compose, { source: { kind: 'public_profile' } }, caller))
        .toMatchObject({ ok: false, errorCode: expected, ...metadata });
      const query = { includeQuotaHistory: false, includeSessionEvidence: false, includeTranscriptEvidence: false,
        includeWorkEvidence: false, includeComparison: false };
      for (const queries of [[query], [{ ...query, period: { startMs: 100, endMs: 200 } },
        { ...query, period: { startMs: 200, endMs: 300 } }]]) {
        const result = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries }, caller);
        if (authenticationFailed) expect.soft(result).toMatchObject({ ok: false, errorCode: expected });
        else {
          expect(result.ok).toBe(true);
          if (!result.ok) continue;
          const slices = UsageQueryBatchResultSchema.parse(result.result).results;
          expect(slices).toHaveLength(queries.length);
          for (const slice of slices) {
            expect.soft(slice.sources.find(source => source.source === 'accounting'))
              .toMatchObject({ status: 'error', errorCode: expected, ...metadata });
            expect(slice.accounting).toBeUndefined();
          }
        }
      }
    } finally { await app.close(); }
  });

  it('carries a typed Home Accounting refusal through signed private Recap Compose, Export and approved Deliver', async () => {
    const refusal = { error: 'credential_scope_denied',
      details: { reason: 'environment_not_granted' }, failureCause: {
        phase: USAGE_QUERY_ACTION_ID_V1, errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
      },
    } as const;
    expect(ExternalActionHttpErrorSchema.parse(refusal)).toEqual(refusal);
    const app = fastify();
    const origin = 'http://usage-recap-refusal.test';
    const keys = installationKeyPairFixture();
    const installationId = 'installation';
    const target = { kind: 'machine', machineId: 'machine' } as const;
    const externalActionCredential = { accountId: 'account', principalId: 'principal', credentialId: 'credential',
      grant: API_TOKEN_FULL_GRANT_V1 };
    const invocations = Object.values(USAGE_PRIVATE_RECAP_ACTION_IDS).map(actionId => ({
      actionId,
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-minted-${actionId}`, binding: {
        ...externalActionCredential, serverIdentityId: 'home', custodianAccountId: 'account', installationId,
        machineId: target.machineId, actionId, requestId: actionId, requestEnvelopeDigest: 'A'.repeat(43), target,
      } }),
    }));
    const signedAccounting = new Set<string>();
    registerAccountingRoutes(app, async (_request, reply) => reply.code(403).send(refusal));
    app.addHook('preValidation', async (request, reply) => {
      if (request.routeOptions.url !== '/v2/usage/query' && request.routeOptions.url !== '/v2/usage/query-batch') return;
      const framed = decodeExternalActionHttpBodyV1(request.body);
      const invocation = invocations.find(({ authorization }) =>
        authorization.token === framed?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
      const signature = framed?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      if (request.headers.authorization || !framed || !invocation || !signature
        || framed.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] !== USAGE_QUERY_ACTION_ID_V1
        || !verifyExternalActionMachineRequestV1({ authorizationToken: invocation.authorization.token,
          effectActionId: USAGE_QUERY_ACTION_ID_V1, requestId: invocation.authorization.binding.requestId, target, installationId,
          method: request.method, path: request.url, body: framed.body, signature, publicKey: keys.publicKey })) {
        return reply.code(401).send({ error: 'invalid_token' });
      }
      request.body = framed.body;
      signedAccounting.add(invocation.actionId);
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({
        token: 'daemon-token', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin,
        externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installationId,
      }),
      actionAutomations: createEmptyActionAutomationPort(externalActionCredential.accountId),
    });
    const baseInput = { query: { period: { startMs: 100, endMs: 200 } }, selectedFields: ['tokens'] };
    const approvals = normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { [USAGE_PRIVATE_RECAP_ACTION_IDS.deliver]: ['cli'] },
    });
    try {
      for (const { actionId, authorization } of invocations) {
        const { requestId } = authorization.binding;
        const context = { surface: 'cli', serverId: 'home', externalActionTarget: target, externalActionCredential,
          externalActionExecutionAuthorization: authorization, actionRequestId: requestId } as const;
        const deliver = actionId === USAGE_PRIVATE_RECAP_ACTION_IDS.deliver;
        const input = deliver ? { ...baseInput, intent: 'save' } : baseInput;
        if (deliver) {
          expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
          expect(signedAccounting.has(actionId)).toBe(false);
        }
        const result = await executor.execute(actionId, input, { ...context, actionsSettings: approvals });
        expect.soft(signedAccounting.has(actionId), `${actionId} reached signed Accounting`).toBe(true);
        expect.soft(result, actionId).toMatchObject({ ok: false, errorCode: refusal.error,
          details: refusal.details, failureCause: refusal.failureCause });
      }
    } finally { await app.close(); }
  });

  it('reads an installed quota manifest once across the head and history slices', async () => {
    const fs = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { readCliUsageQuota } = await import('@/usage/readCliUsageQuota');
    const { reloadConfiguration } = await import('@/configuration');
    const { seedCurrentLocalPathPluginFixture } = await import('@/plugins/store/registry/currentState.testkit');
    const { createPluginManifestV2Fixture } = await import('@/plugins/testkit/manifestV2Fixture');
    const directory = await fs.mkdtemp(join(tmpdir(), 'happier-usage-manifest-'));
    const pluginId = 'acme.quota-scan';
    const home = join(directory, 'home');
    const plugin = join(directory, 'plugin');
    const manifest = join(plugin, '.happier-plugin', 'plugin.json');
    let restoreReadFile: (() => void) | undefined;
    try {
      await fs.mkdir(join(plugin, '.happier-plugin'), { recursive: true });
      await fs.writeFile(join(plugin, 'daemon.mjs'), 'export function activate() {}');
      const authentication = { defaultModeId: 'manual', modes: [{
        id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
        fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
      }] };
      await fs.writeFile(manifest, JSON.stringify(createPluginManifestV2Fixture({ id: pluginId,
        contributes: { connectedAccountDescriptors: [
          { id: 'usage', title: 'Usage', capabilities: ['usage'], authentication },
          { id: 'other', title: 'Other', authentication },
        ] },
      })));
      await seedCurrentLocalPathPluginFixture({ happyHomeDir: home, pluginId, pluginRoot: plugin, manifestVersion: '1.0.0' });
      vi.stubEnv('HAPPIER_HOME_DIR', home);
      reloadConfiguration();
      const boundary = vi.spyOn(fs, 'readFile');
      restoreReadFile = () => boundary.mockRestore();
      const readQuota = vi.fn(async () => ({ ok: false as const, errorCode: 'unsupported', error: 'unsupported' }));
      const results = await readCliUsageQuota({
        nowMs: 500, context: { surface: 'cli' }, readQuota,
        accounts: ['usage', 'other'].map(localId => ({ ref: { service: { pluginId, localId }, accountId: localId },
          status: 'connected' as const, authenticationModeId: 'manual',
          revisionSemantics: 'legacy_unfenced' as const, credentialRevision: null, configurationReady: true, configurationRevision: null, scopes: [] })),
        queries: [
          normalizeUsageQuery({ includeAccounting: false, includeQuota: true }),
          normalizeUsageQuery({ includeAccounting: false, includeQuota: true, includeQuotaHistory: true, period: { startMs: 100, endMs: 200 } }),
          normalizeUsageQuery({ includeAccounting: false, includeQuota: true, includeQuotaHistory: true, period: { startMs: 200, endMs: 300 } }),
        ],
      });
      expect(results.size).toBe(3);
      expect(readQuota).toHaveBeenCalledTimes(3);
      expect(boundary.mock.calls.filter(([path]) => String(path).startsWith(home) && String(path).endsWith(join('.happier-plugin', 'plugin.json')))).toHaveLength(1);
    } finally {
      restoreReadFile?.();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['dictionary', 'dictionary-v2'] as const)('reads selected detail via a %s compact accounting batch', async encoding => {
    const app = fastify();
    let batches = 0;
    let featureReads = 0;
    const fetchFeatures = vi.fn(async () => {
      featureReads++;
      return Response.json({ features: { usage: { compactBatch: { enabled: true } } }, capabilities: {} });
    });
    vi.stubGlobal('fetch', fetchFeatures);
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v2/usage/query-batch', async (request, reply) => {
      batches++;
      const body = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
      if (!body.contributionQueries) return { v: 1, results: body.queries.map(query => ({ query, value: response })) };
      if (body.contributionQueries.length === 0) {
        expect(body.includeContributions).toBe(false);
        return { v: 1, results: body.queries.map(query => ({ query, value: response })) };
      }
      expect(body.contributionQueries).toHaveLength(1);
      expect(body.sessionQueries).toEqual([]);
      expect(request.headers.accept?.split(',').map(media => media.trim()))
        .toContain(`application/x-ndjson; contribution-encoding=${encoding}`);
      const { projectUsageAnalyticsBatchDelivery, encodeUsageAnalyticsBatchDelivery } =
        await import('@happier-dev/protocol/usage/usageAnalyticsBatchDelivery');
      const rows = Array.from({ length: 3 }, (_, index) => ({ id: `row-${index}`, observedAtMs: index,
        eventCount: 1, modelId: 'test-model', sessionId: null, turnId: null, agentId: 'codex', machineId: null,
        projectKey: null, workspaceId: null, source: 'runtime', tokens: response.totals.tokens, cost: response.totals.cost }));
      const value = { ...response, v: 1 as const, contributions: rows };
      const chunks = projectUsageAnalyticsBatchDelivery({ v: 1, results: body.queries.map(query => ({ query, value })) }, body, true);
      return reply.type('application/x-ndjson').send([...chunks].map(chunk => JSON.stringify(encodeUsageAnalyticsBatchDelivery(chunk, encoding))).join('\n'));
    });
    const origin = `http://usage-compact-${encoding}.test`;
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const deps = createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl: origin });
    const query = { includeAccounting: true, includeComparison: false, includeQuota: false, includeSessionEvidence: false,
      includeTranscriptEvidence: false, includeWorkEvidence: false, topLimit: 1 };
    try {
      const result = await deps.usageActions!.query({ queries: [
        normalizeUsageQuery({ ...query, period: { startMs: 0, endMs: 100 }, includeContributions: true }),
        normalizeUsageQuery({ ...query, period: { startMs: 100, endMs: 200 } }),
      ] }, { surface: 'cli', serverId: 'home' });
      expect({ batches, featureReads }).toEqual({ batches: 1, featureReads: 0 });
      const slices = UsageQueryBatchResultSchema.parse(result).results;
      expect(slices[0]?.accounting?.contributions).toHaveLength(3);
      expect(slices[1]?.accounting?.contributions).toBeUndefined();
      const single = await deps.usageActions!.query({ queries: [
        normalizeUsageQuery({ ...query, period: { startMs: 100, endMs: 200 } }),
      ] }, { surface: 'cli', serverId: 'home' });
      expect(batches).toBe(2);
      expect(UsageQueryBatchResultSchema.parse(single).results[0]?.accounting?.totals).toEqual(response.totals);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
  it('acquires 51 accounting slices through one Usage batch request while its Home snapshot is unready', async () => {
    const app = fastify();
    let scalarReads = 0;
    let batchReads = 0;
    let saturated = false;
    const fetchFeatures = vi.fn(async () => Response.json({ features: {}, capabilities: {} }));
    vi.stubGlobal('fetch', fetchFeatures);
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v2/usage/query', async () => { scalarReads += 1; return response; });
    app.post('/v2/usage/query-batch', async (request, reply) => {
      batchReads += 1;
      if (saturated) return reply.code(503).send({ error: 'database_transaction_timeout', statusCode: 503 });
      const body = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
      return { v: 1, results: body.queries.map(query => ({ query, value: response })) };
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-batch-count.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-batch-count.test',
      resolveServerFeaturesSnapshot: async () => undefined, }) });
    const query = (startMs: number) => ({ period: { startMs, endMs: startMs + 100 }, session: ['owned-session'],
      includeAccounting: true, includeComparison: false, includeQuotaHistory: false, includeSessionEvidence: false,
      includeTranscriptEvidence: false, includeWorkEvidence: false });
    try {
      const result = await executor.execute('usage.query', { queries: Array.from({ length: 51 }, (_, index) => query(index * 100)) },
        { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results).toHaveLength(51);
      expect({ batchReads, scalarReads }).toEqual({ batchReads: 1, scalarReads: 0 });
      const slices = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results;
      expect(slices.every(slice => slice.accounting?.totals.tokens.total === response.totals.tokens.total)).toBe(true);
      saturated = true;
      const failure = await executor.execute('usage.query', { queries: Array.from({ length: 51 }, (_, index) => query(index * 100)) },
        { surface: 'mcp', serverId: 'home' });
      expect(failure.ok).toBe(true);
      const failedSlices = UsageQueryBatchResultSchema.parse(failure.ok ? failure.result : undefined).results;
      expect(failedSlices).toHaveLength(51);
      expect(failedSlices.every(slice => slice.accounting === undefined && slice.sources.some(source =>
        source.source === 'accounting' && source.errorCode === 'database_transaction_timeout'))).toBe(true);
      expect({ batchReads, scalarReads }).toEqual({ batchReads: 2, scalarReads: 0 });
      const empty = await executor.execute('usage.query', { queries: [{ ...query(0), includeAccounting: false }] },
        { surface: 'cli', serverId: 'home' });
      expect(empty.ok).toBe(true);
      expect({ batchReads, scalarReads }).toEqual({ batchReads: 2, scalarReads: 0 });
      expect(fetchFeatures).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
  it('settles the QA-ACCT exact empty model/Machine filter shape as zero through the canonical query Action', async () => {
    // Exact clauses from qa-usage-acct-1030/fixture-query-input.json; the
    // authenticated HTTP owner returns its valid empty accounting projection.
    const machine = 'ae694c29-6fe7-4324-b7d3-0bff5a8961e0';
    const common = { machines: [machine], breakdown: ['model'], includeQuotaHistory: false,
      includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, timeZoneOffsetMinutes: 0 };
    const counters = ['qa-usage-acct-1030-counter-a', 'qa-usage-acct-1030-counter-b'];
    const input = { queries: [{ ...common, period: { relative: 'today' }, modelIds: counters },
      { ...common, period: {}, modelIds: counters },
      { ...common, period: { relative: 'today' }, modelIds: ['qa-usage-acct-1030-model-a', 'qa-usage-acct-1030-model-b'] }] };
    const app = fastify();
    const paths: string[] = [];
    app.addHook('onRequest', async request => { paths.push(request.url.split('?')[0]!); });
    registerAccountingRoutes(app, async request => {
      const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
      expect(query.filters?.machineIds).toEqual([machine]);
      expect(query.filters?.modelIds).toHaveLength(2);
      return UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }, series: [], breakdowns: { model: [] },
        contributions: [], priceCatalog: bundledUsageModelPriceCatalog });
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-empty-filter.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-empty-filter.test' }) });
    try {
      const result = await executor.execute('usage.query', input, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const batch = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined);
      expect(batch.results).toHaveLength(3);
      for (const slice of batch.results) {
        expect(slice.accounting?.totals).toMatchObject({ eventCount: 0, tokens: { total: 0 } });
        expect(slice.sources.find(source => source.source === 'accounting')).toMatchObject({ status: 'available' });
      }
      expect(paths.some(path => path.includes('/sessions'))).toBe(false);
    } finally { await app.close(); }
  });

  it('delivers only grouped accounting for evidence-free Usage slices without copying raw populations or the tariff inventory', async () => {
    // EXPORT-C observed 20 accounting contributions and a complete tariff
    // inventory even on empty comparison reads. Keep that boundary shape.
    const count = 20;
    const now = Date.UTC(2026, 9, 30, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const contributions = Array.from({ length: count }, (_, index) => ({ id: `cost-${index}`, observedAtMs: now - 1000,
      sessionId: `session-${index}`, turnId: `turn-${index}`, agentId: 'codex', modelId: 'model', machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', tokens: response.totals.tokens, cost: response.totals.cost }));
    const catalog = { ...bundledUsageModelPriceCatalog, models: { ...bundledUsageModelPriceCatalog.models,
      model: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 } } };
    const app = fastify();
    const paths: string[] = [];
    app.addHook('onRequest', async request => { paths.push(request.url.split('?')[0]!); });
    registerAccountingRoutes(app, async request => {
      const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
      const rows = contributions.filter(row => row.observedAtMs >= (query.dateRange?.startMs ?? 0)
        && row.observedAtMs <= (query.dateRange?.endMs ?? now));
      const totals = { eventCount: rows.length, tokens: { input: rows.length * 10, output: rows.length * 2,
        reasoning: 0, cacheRead: 0, cacheWrite: 0, total: rows.length * 12 },
        cost: { reportedUsd: rows.length, estimatedUsd: 0, currency: 'USD' } };
      return UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals, contributions: rows, priceCatalog: catalog,
        breakdowns: Object.fromEntries((query.breakdowns ?? []).map(dimension => [dimension,
          rows.length ? [{ key: dimension === 'agent' ? 'codex' : 'model', ...totals }] : []])) });
    });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-grouped.test' });
    const credentials = { token: 'owner-token', encryption: null };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage-grouped.test' }) });
    const noEvidence = { includeQuotaHistory: false, includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false };
    const today = { period: { relative: 'today' }, costBasis: 'auto', metric: 'tokens', breakdown: ['agent'], ...noEvidence };
    try {
      const result = await executor.execute('usage.query', { queries: [today,
        { period: { relative: '7days' }, costBasis: 'api_equivalent', metric: 'cost', breakdown: ['model'], ...noEvidence }, today,
      ] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const batch = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined);
      const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
      console.info('USAGE-A03 delivery composition', JSON.stringify({ bytes: bytes(batch), slices: batch.results.map(slice => ({
        metric: slice.requestedQuery.metric, accountingBytes: bytes(slice.accounting),
        rows: slice.accounting?.contributions?.length ?? 0, rowBytes: bytes(slice.accounting?.contributions),
        catalogBytes: bytes(slice.accounting?.priceCatalog), factsBytes: bytes(slice.accounting?.costFacts),
        comparisonBytes: bytes(slice.comparison?.accounting), comparisonCatalogBytes: bytes(slice.comparison?.accounting?.priceCatalog),
      })) }));
      expect(batch.results).toHaveLength(2);
      expect(enforceExternalActionResponseEnvelopeLimitV1({ v: 1, actionId: 'usage.query', requestId: 'grouped-read', execution: result }))
        .toMatchObject({ execution: { ok: true } });
      for (const slice of batch.results) {
        expect(slice.accounting?.totals.tokens.total).toBe(count * 12);
        expect(slice.accounting?.breakdowns?.[slice.requestedQuery.breakdown[0]!]).toHaveLength(1);
        expect(slice.costFactTotals?.length).toBeGreaterThan(0);
        for (const accounting of [slice.accounting, slice.comparison?.accounting]) {
          expect(accounting).toBeDefined();
          expect(accounting).not.toHaveProperty('contributions');
          expect(accounting).not.toHaveProperty('priceCatalog');
        }
      }
      expect(bytes(batch)).toBeLessThan(bytes(catalog));
      expect(paths.some(path => path === '/v2/sessions/read-batch' || path.endsWith('/messages'))).toBe(false);
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it.each([true, false])('keeps a missing Usage Session evidence update requirement on public Usage detail (Session evidence=%s)', async includeSessionEvidence => {
    const app = fastify();
    const paths: string[] = [];
    app.addHook('onRequest', async request => { paths.push(request.url.split('?')[0]!); });
    const sessionId = 'old-server-session';
    const accounting = { ...response, contributions: [{ id: 'turn-cost', observedAtMs: 150, sessionId,
      turnId: 'turn', agentId: 'claude', modelId: null, machineId: 'machine', projectKey: null, workspaceId: null,
      source: 'session', tokens: response.totals.tokens, cost: response.totals.cost }] };
    registerAccountingRoutes(app, async () => accounting);
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
    // No batch route: exercise Fastify's real missing-route response, not a domain stub.
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-old-server.test' });
    const credentials = { token: 'owner-token', encryption: null };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage-old-server.test' }) });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, session: sessionId,
      includeQuotaHistory: false, includeSessionEvidence, includeWorkEvidence: true });
    try {
      const result = await executor.execute('usage.query', { queries: [query] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      expect(slice.accounting?.totals).toMatchObject(accounting.totals);
      expect(paths.filter(path => path === USAGE_SESSION_EVIDENCE_PATH)).toHaveLength(1);
      expect(paths).not.toContain('/v2/sessions/read-batch');
      expect(paths.some(path => /^\/v[12]\/sessions\/[^/]+(?:\/(?:turns|messages))?$/.test(path)
        && path !== '/v2/sessions/read-batch')).toBe(false);
      const requirement = { kind: 'update_required', operation: 'usage.query', component: 'server', reason: 'usage_session_evidence_unsupported' };
      expect(slice.sources).toContainEqual(expect.objectContaining({ source: 'work', errorCode: 'update_required', updateRequired: requirement }));
      if (includeSessionEvidence) expect(slice.sources).toContainEqual(expect.objectContaining({
        source: 'how_you_work', errorCode: 'update_required', updateRequired: requirement }));
      const before = paths.length;
      const unaffected = await executor.execute('usage.query', { queries: [{ ...query,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false }] }, { surface: 'cli', serverId: 'home' });
      expect(unaffected.ok, JSON.stringify(unaffected)).toBe(true);
      expect(UsageQueryBatchResultSchema.parse(unaffected.ok ? unaffected.result : undefined).results[0]?.accounting?.totals)
        .toMatchObject(accounting.totals);
      expect(paths.slice(before)).not.toContain('/v2/sessions/read-batch');
    } finally { cleanup?.(); cleanup = undefined; await app.close(); }
  });

  it.each([
    { first: 'read', second: 'read', state: 'partial', counts: undefined, links: 2, merged: 2 },
    { first: 'read', second: 'offline', state: 'partial', counts: { machine_unavailable: 1 }, links: 1 },
    { first: 'read', second: 'timeout', state: 'partial', counts: { timed_out: 1 }, links: 1 },
    { first: 'offline', second: 'offline', state: 'unknown', counts: { machine_unavailable: 2 }, links: 0 },
    { first: 'timeout', second: 'timeout', state: 'error', counts: { timed_out: 2 }, links: 0 },
    { first: 'read', second: 'denied', state: 'partial', counts: { not_entitled: 1 }, links: 1 },
    { first: 'read', second: 'backend', state: 'partial', counts: { failed: 1 }, links: 1 },
  ])('delivers Work evidence through the standalone Action ($first, $second)', async ({ first, second, state, counts, links, merged }) => {
    const app = fastify();
    const sessions = [first, second].map((answer, index) => ({
      answer, sessionId: `work-session-${index}`, machineId: `work-machine-${index}`, pr: index + 1,
    }));
    const calls: string[] = [];
    const accounting = { ...response, contributions: sessions.map(target => ({
      id: `contribution-${target.sessionId}`, observedAtMs: 150, sessionId: target.sessionId,
      turnId: 'turn', agentId: 'codex', modelId: null, machineId: target.machineId,
      projectKey: 'project', workspaceId: null, source: 'session', tokens: response.totals.tokens, cost: response.totals.cost,
    })) };
    registerAccountingRoutes(app, async () => accounting);
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
    app.post(USAGE_SESSION_EVIDENCE_PATH, async request => {
      const body = UsageSessionEvidenceRequestSchema.parse(request.body);
      return UsageSessionEvidenceResponseSchema.parse({ requests: body.requests.map(read => ({
        query: read.query, sessionIds: read.sessionIds ?? sessions.map(target => target.sessionId),
      })), results: sessions.map(target => ({ sessionId: target.sessionId,
        detail: { status: 200, body: { session: createSessionRecordFixture({ id: target.sessionId, encryptionMode: 'plain',
          metadata: JSON.stringify({ path: '/repo', machineId: target.machineId, agent: 'codex' }), share: null }) } },
      })) });
    });
    app.get<{ Params: { id: string } }>('/v1/machines/:id', async request => {
      const target = sessions.find(candidate => candidate.machineId === request.params.id)!;
      return { machine: { ...createAvailableSessionSpawnMachineSnapshot(target.machineId), storageMode: 'plain',
        active: target.answer !== 'offline', activeAt: Date.now(), presenceProtocolVersion: 1 } };
    });
    socketBoundary.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: (event, payload) => {
      if (event !== SOCKET_RPC_EVENTS.CALL) throw new Error('Unexpected socket event');
      const packet = z.object({ method: z.string() }).parse(payload);
      const target = sessions.find(candidate => packet.method.startsWith(`${candidate.machineId}:`))!;
      calls.push(target.machineId);
      if (target.answer === 'offline') return { ok: false, error: 'No target', errorCode: 'target_unavailable' };
      if (target.answer === 'timeout') return { ok: false, error: 'Deadline', errorCode: 'MACHINE_RPC_TIMEOUT' };
      if (target.answer === 'denied') return { ok: false, error: 'Denied', errorCode: 'RPC_FORBIDDEN' };
      if (target.answer === 'backend') return { ok: true, result: { sessions: [{
        sessionId: target.sessionId, status: 'error', errorCode: 'BACKEND_UNAVAILABLE',
      }] } };
      const checkpoint = { sessionId: target.sessionId, turnId: 'turn', repositoryKey: 'repo', checkpointRef: 'checkpoint/turn',
        checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed' };
      return { ok: true, result: ScmWorkEvidenceReadResponseSchema.parse({ sessions: [{
        sessionId: target.sessionId, status: 'partial', pullRequestsRead: true,
        branchEvidence: [{ ...checkpoint, branch: { ref: 'refs/heads/feature', headSha: 'b'.repeat(40) } }],
        evidence: [{ ...checkpoint, pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge',
          baseUrl: 'https://github.com', nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
          number: target.pr, title: 'Linked', url: `https://github.com/owner/repo/pull/${target.pr}`, baseBranch: 'main',
          headBranch: 'feature', state: 'merged' } }],
      }] }) };
    } }));
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-work.test' });
    const credentials = { token: 'owner-token', encryption: null };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage-work.test' }) });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeQuota: false, includeQuotaHistory: false,
      includeComparison: false, includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: true });
    try {
      const result = await executor.execute('usage.query', { queries: [query] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
      const work = slice.sources.find(source => source.source === 'work');
      expect.soft(work?.status).toBe(state);
      expect.soft(work?.unreadSessions).toEqual(counts);
      expect.soft(work?.errorCode === 'machine_offline').toBe(sessions.some(target => target.answer === 'offline'));
      expect.soft(slice.work?.outcomes.length ?? 0).toBe(links);
      expect.soft(slice.workSummary?.mergedPrCount).toBe(merged);
      expect(calls.sort()).toEqual(sessions.filter(target => target.answer !== 'offline').map(target => target.machineId));
    } finally {
      cleanup?.();
      cleanup = undefined;
      await app.close();
    }
  });

  it('reads the captured Account public view without private Usage and refuses a retired result', async () => {
    const app = fastify();
    let current = true;
    let retireOnRead = false;
    let reads = 0;
    app.get('/v1/account/public-profile/view', async () => {
      reads += 1;
      if (retireOnRead) current = false;
      return { kind: 'unavailable' };
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage.test',
        isCredentialCurrent: async () => current }),
    });
    const request = { source: { kind: 'public_profile' } };
    expect(await executor.execute('usage.recap.compose', request, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { kind: 'unavailable', reason: 'public_profile_unavailable' } });
    expect(reads).toBe(1);
    retireOnRead = true;
    expect(await executor.execute('usage.recap.compose', request, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
  });
  it.each(['full', 'summary', 'full with an intervening Coach edit', 'signed encrypted Coach',
    'signed encrypted Coach without content access', 'signed encrypted Coach from a foreign agent Session',
    'signed encrypted Coach from its own agent Session'] as const)('opens admitted Session intervals and mixed Claude tools through the real HTTP owners and denies keyless E2EE (%s)', async detail => {
    const app = fastify();
    const sessionId = 'c111111111111111111111111';
    const signedCoach = detail.startsWith('signed encrypted Coach');
    let mode: 'plain' | 'e2ee' = signedCoach ? 'e2ee' : 'plain';
    const keyPair = tweetnacl.box.keyPair();
    const encryption = { type: 'dataKey' as const, publicKey: keyPair.publicKey, machineKey: keyPair.secretKey };
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: signedCoach ? encryption : null };
    const sessionKey = signedCoach ? randomBytes(32) : undefined;
    const dataEncryptionKey = sessionKey && encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session',
      dataKey: sessionKey, recipientPublicKey: keyPair.publicKey, randomBytes }));
    const seal = (payload: unknown) => sessionKey
      ? encryptSessionPayload({ ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' }, payload }) : JSON.stringify(payload);
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
    let sessionReads = 0;
    let malformed = false;
    let accountingAvailable = true;
    let evidencePresent = true;
    const reads: string[] = [];
    app.addHook('preHandler', async request => { reads.push(request.url.split('?')[0]!); });
    const witness = ScmPullRequestWorkEvidenceSchema.parse({ sessionId, turnId: 'turn', repositoryKey: 'repo',
      checkpointRef: 'checkpoint/session/turn', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed', pullRequest: { provider: { id: 'forge', kind: 'github',
        displayName: 'Forge', baseUrl: 'https://github.com', nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
        number: 7, title: 'Observed outcome', url: 'https://github.com/owner/repo/pull/7', baseBranch: 'main', headBranch: 'feature', state: 'merged' } });
    const { pullRequest: _pullRequest, ...checkpoint } = witness;
    const mcpUsage = UsageMcpBindingUsageSchema.parse({ v: 2, evidenceId: 'mcp-window', sessionId, turnId: 'turn', observedAtMs: 150,
      window: { startMs: 100, endMs: 150 }, coverage: 'complete', bindings: [{ serverId: 'docs', bindingId: 'docs-binding',
        serverRevision: 10, bindingRevision: 20, catalogRevision: 40, toolCallCount: 0, schemaBytes: null }] });
    const composition = { v: 1, evidenceId: 'composition', sessionId, turnId: 'turn', inputId: 'input', observedAtMs: 150,
      boundary: 'host_pre_dispatch', deliveryKind: 'newTurn', coverage: 'host_only', components: ['a', 'c'].map(source => ({
        sourceId: source.repeat(64), digest: 'b'.repeat(64), kind: 'instructions', location: 'user', byteLength: 200,
        tokenCount: null, tokenizerId: null, cacheClass: 'unknown', overlap: 'none' })), nativePrefix: null, contextWindowTokens: null };
    const workPackets: unknown[] = [];
    socketBoundary.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: (event, payload) => {
      if (event !== SOCKET_RPC_EVENTS.CALL) throw new Error('Unexpected socket event');
      workPackets.push(payload);
      const packet = z.object({ method: z.string(), params: z.unknown(), authorization: z.optional(z.unknown()) }).parse(payload);
      expect(packet.method).toBe('machine:scm.workEvidence.read');
      expect(packet.params).toEqual({ sessions: [{ sessionId, cwd: '/repo', turnIds: ['turn'] }] });
      expect(packet.authorization).toEqual({ kind: 'scm.workEvidence', sessionIds: [sessionId] });
      return { ok: true, result: ScmWorkEvidenceReadResponseSchema.parse({ sessions: [{ sessionId, status: 'partial', evidence: [witness],
        branchEvidence: [{ ...checkpoint, branch: { ref: 'refs/heads/feature', headSha: 'b'.repeat(40) } }] }] }) };
    } }));
    const accounting = { ...response, contributions: [{ id: 'turn-cost', observedAtMs: 150, sessionId,
      turnId: 'turn', agentId: 'claude', modelId: null, machineId: 'machine', projectKey: null, workspaceId: null,
      source: 'session', tokens: response.totals.tokens, cost: response.totals.cost }] };
    registerAccountingRoutes(app, async (request, reply) => {
      UsageAnalyticsQueryRequestSchema.parse(request.body);
      return accountingAvailable ? accounting : reply.code(503).send({ error: 'unavailable' });
    });
    const currentness = signedCoach ? (await createAccountEncryptionCurrentnessRequestFixture(credentials)()).data : undefined;
    const getCurrentness = async () => currentness ?? createAccountEncryptionCurrentnessFixture({ mode, version: 1 });
    const getSettings = async () => ({ content: sealAccountSettingsV2RawContent({ credentials, raw: {}, writePolicy,
      envelopeKind: signedCoach ? 'encrypted' : 'plain', randomBytes }), version: 1 });
    app.get('/v1/account/encryption/currentness', getCurrentness);
    app.get('/v2/account/settings', getSettings);
    app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
    let revision = 40;
    let catalog: McpServerCatalogV1 = { v: 1, servers: [{ id: 'docs', name: 'docs', transport: 'stdio', stdio: { command: 'docs', args: [] },
        env: {}, createdAt: 1, updatedAt: 10 }], bindings: [{ id: 'docs-binding', serverId: 'docs', enabled: true,
        target: { t: 'allMachines' }, createdAt: 1, updatedAt: 20 }] };
    const releaseBroker = createDeferred();
    let holdBroker = detail === 'full';
    let brokerRequests = 0;
    app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, async (_request, reply) => {
      brokerRequests++;
      if (holdBroker) await releaseBroker.promise;
      return reply.code(404).send({ error: 'not_found' });
    });
    const getCatalog = async () => ({ status: 'present', revision, content: sealMcpServerCatalogContentV1({
      mode, catalog, writePolicy, material: credentials.encryption,
    }) });
    app.get(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, getCatalog);
    app.post(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, async (request, reply) => {
      if (signedCoach && request.body === undefined) return getCatalog();
      const mutation = McpServerCatalogRowMutationV1Schema.parse(request.body);
      if (mutation.expectedRevision !== revision) return reply.code(409).send({ status: 'conflict', revision });
      const opened = openMcpServerCatalogContentV1({ mode, material: credentials.encryption, content: mutation.content });
      if (opened.status !== 'opened') throw new Error('Expected the signed requester catalog');
      catalog = opened.catalog;
      return { status: 'updated', revision: ++revision, cursor: revision };
    });
    app.get('/v1/account/entity-rows/profiles/transfer', async () => ({ status: 'absent' }));
    app.get('/v2/account/settings/history', async () => ({ snapshots: [] }));
    app.get('/v1/machines/machine', async () => ({ machine: { ...createAvailableSessionSpawnMachineSnapshot('machine'), storageMode: 'plain' } }));
    app.get('/v2/sessions', async () => ({ sessions: [createCompactSessionListRowFixture(
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', share: null }))], hasNext: false }));
    app.get('/v2/sessions/archived', async () => ({ sessions: [], hasNext: false }));
    const readSession = () => {
      sessionReads += 1;
      return { session: createSessionRecordFixture({ id: sessionId, encryptionMode: signedCoach ? 'e2ee' : 'plain',
        ...(sessionKey ? { dataEncryptionKey } : {}),
        ...(detail === 'summary' ? { agentState: JSON.stringify({ completedRequests: { permission: { tool: 'Read', arguments: {},
          turnId: 'turn', createdAt: 100, completedAt: 110, status: 'approved', answeringClientCategory: 'web' } } }) } : {}),
        metadata: seal({ path: '/repo', machineId: 'machine', agent: 'claude' }), share: null }) };
    };
    app.get(`/v2/sessions/${sessionId}`, async () => readSession());
    const readTurns = () => ({ v: 1, sessionId, updatedAt: 180,
      turns: [{ turnId: 'turn', agentId: 'claude', status: 'completed', startedAt: 120, terminalAt: 180, updatedAt: 180 }] });
    app.get(`/v1/sessions/${sessionId}/turns`, async () => readTurns());
    const readMessages = (roles: readonly string[]) => {
      if (malformed) return { messages: [{ content: 'invalid' }], hasMore: false };
      const fixture = { hasMore: false, messages: roles.includes('agent') ? [{ id: 'mixed', seq: 1, createdAt: 140,
        messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'output',
          data: { type: 'assistant', message: { role: 'assistant', content: [
            { type: 'text', text: 'private prose must never be disclosed' }, { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/secret' } },
            { type: 'tool_use', id: 'review-call', name: 'SubAgentRun', input: { runId: 'run-review', sidechainId: 'review-side', intent: 'review',
              backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, launchOrigin: { kind: 'session', sessionId }, label: 'private reviewer' } },
          ] } } } } } }, { id: 'mcp', seq: 2, createdAt: 150, messageRole: 'event', content: { t: 'plain', v: {
            role: 'agent', content: { type: 'event', id: 'mcp-event', data: { type: 'mcp-binding-usage', usage: mcpUsage } },
          } } }, { id: 'composition', seq: 3, createdAt: 150, messageRole: 'event', content: { t: 'plain', v: {
            role: 'agent', content: { type: 'event', id: 'composition-event', data: { type: 'prompt-composition', composition } },
          } } }] : [] };
      return { ...fixture, messages: fixture.messages.filter(row => evidencePresent || row.id !== 'mcp')
        .map(row => sessionKey ? { ...row, content: { t: 'encrypted', c: seal(row.content.v) } } : row) };
    };
    app.get(`/v1/sessions/${sessionId}/messages`, async request => readMessages(String((request.query as { roles?: string }).roles).split(',')));
    app.post(USAGE_SESSION_EVIDENCE_PATH, async request => {
      const body = UsageSessionEvidenceRequestSchema.parse(request.body);
      // The Home fixture's Session census also serves accounting-unavailable discovery.
      const requests = body.requests.map(read => ({ query: read.query, sessionIds: read.sessionIds ?? [sessionId] }));
      const ids = [...new Set(requests.flatMap(read => read.sessionIds))];
      return UsageSessionEvidenceResponseSchema.parse({ requests,
        results: ids.map(id => ({ sessionId: id, detail: { status: 200, body: readSession() },
          ...(body.requests.some(read => read.query.includeSessionEvidence) ? { turns: { status: 200, body: readTurns() } } : {}),
          ...(body.requests.some(read => read.query.includeSessionEvidence && read.query.includeTranscriptEvidence)
            ? { messages: { status: 200, body: readMessages(['user', 'agent', 'event']) } } : {}),
        })),
      });
    });
    const origin = 'http://usage.test';
    const keys = installationKeyPairFixture();
    if (signedCoach) {
      app.post('/v1/account/encryption/currentness', getCurrentness);
      app.post('/v2/account/settings', getSettings);
      for (const actionId of [USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID]) {
        app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async () => ({ ok: true }));
      }
      app.addHook('preValidation', async request => {
        const framed = decodeExternalActionHttpBodyV1(request.body);
        if (framed) request.body = framed.body;
      });
    }
    cleanup = installAxiosFastifyAdapter({ app, origin });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: credentials.token, credentials,
      serverId: 'home', serverHttpBaseUrl: origin, serverIdentityId: 'home',
      externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation' }),
      mcpServerAction: createCliMcpServerActionExecuteV1({ credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage.test',
        callMachineAction: async () => { throw new Error('Binding mutation has no Machine effect'); } }),
    });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, session: sessionId,
      ...(signedCoach ? { includeWorkEvidence: false, includeQuota: false } : {}),
      ...(detail === 'summary' ? { includeTranscriptEvidence: false } : {}) });
    const read = async (selected = query) => {
      const result = await executor.execute('usage.query', { queries: [selected] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
    };
    const opening = read();
    if (holdBroker) {
      let overlap = false;
      try {
        overlap = await vi.waitFor(() => {
          expect(brokerRequests).toBe(1);
          expect(reads.filter(path => path === '/v1/account/entity-rows/mcp')).toHaveLength(1);
        }).then(() => true, () => false);
      } finally {
        holdBroker = false;
        releaseBroker.resolve();
      }
      expect.soft(overlap, 'Coach MCP and broker quota should overlap').toBe(true);
    }
    const opened = await opening;
    if (signedCoach) {
      const nativeFinding = opened.coach?.findings.find(row => row.detectorId === 'mcp_overhead');
      expect(nativeFinding).toMatchObject({ currentness: 'current', remedy: { kind: 'mcp_binding', bindingId: 'docs-binding' } });
      const credentialId = '11111111-1111-4111-8111-111111111111';
      const target = { kind: 'machine', machineId: 'machine' } as const;
      const foreignAgent = detail === 'signed encrypted Coach from a foreign agent Session';
      const ownAgent = detail === 'signed encrypted Coach from its own agent Session';
      const sessionCaller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
      const makeAuthorization = (actionId: typeof USAGE_COACH_APPLY_ACTION_ID | typeof USAGE_COACH_UNDO_ACTION_ID) => {
        const requestId = actionId === USAGE_COACH_APPLY_ACTION_ID ? 'approved-coach' : 'approved-coach-undo';
        return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token, binding: {
          accountId: 'account', custodianAccountId: foreignAgent ? 'installed-owner' : 'account',
          ...(ownAgent || foreignAgent ? { authentication: { kind: 'account', tokenEpoch: 1 },
            sessionActionSource: ownAgent ? { machineId: target.machineId, installationId: 'installation' }
              : { machineId: 'agent-source', installationId: 'agent-installation' },
            sessionActionOrigin: { v: 1, caller: sessionCaller,
              sourceTurnId: 'agent-turn', callerPermissionMode: null, requestId },
          } : { principalId: 'account', credentialId, grant: API_TOKEN_FULL_GRANT_V1 }),
          accountEncryptionMode: 'e2ee', serverIdentityId: 'srv_home', machineId: target.machineId, installationId: 'installation',
          actionId, requestId, requestEnvelopeDigest: 'A'.repeat(43), target,
        } });
      };
      if (ownAgent) {
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
          installationId: 'installation', createdAt: 1, publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
          privateKey: Buffer.from(keys.secretKey).toString('base64url') });
        const execute = async (actionId: typeof USAGE_COACH_APPLY_ACTION_ID | typeof USAGE_COACH_UNDO_ACTION_ID, input: unknown) => {
          const prepared = await prepareInstalledRequesterAccountActionContext({
            authorization: makeAuthorization(actionId), purpose: { kind: 'external_action' },
            machineId: target.machineId, serverId: 'home', serverHttpBaseUrl: origin,
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId: 'srv_home' }),
            resolveRequesterSessionBootstrap: async (id, attribution) => id === sessionId ? {
              attribution, credentials, serverHttpBaseUrl: origin, getBoundSessionId: () => sessionId,
              isCurrent: async () => true, release: async () => {},
            } : null,
            createExecutor: admitted => createActionExecutor({
              ...createUnavailableActionTransportDeps(),
              actionAutomations: createEmptyActionAutomationPort(admitted.authorization.binding.accountId),
              ...createAccountServerActionDeps({ credentials: admitted.credentials, token, serverId: 'home',
                serverIdentityId: 'srv_home', serverHttpBaseUrl: origin,
                externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation' }),
              mcpServerAction: createCliMcpServerActionExecuteV1({ credentials: admitted.credentials, serverId: 'home',
                serverHttpBaseUrl: origin, callMachineAction: async () => { throw new Error('Binding mutation has no Machine effect'); } }),
            }),
          });
          if (!prepared) throw new Error('The original agent Session did not carry its admitted requester context');
          try {
            // Exercise the approved effect. The approval lifecycle itself has a live internal-MCP witness.
            return await prepared.executor.execute(actionId, input, { surface: 'agent', serverId: 'home', serverIdentityId: 'srv_home',
              authority: 'account_automation', actionCaller: sessionCaller, defaultSessionId: sessionId,
              runtimeAccountId: 'account', bypassApprovals: true, externalActionTarget: target,
              externalActionExecutionAuthorization: prepared.authorization });
          } finally { await prepared.dispose(); }
        };
        try {
          const reference = { query, evidenceKey: nativeFinding!.evidenceKey };
          const applied = await execute(USAGE_COACH_APPLY_ACTION_ID, reference);
          expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true, result: { kind: 'applied', reversal: { kind: 'mcp_binding', appliedRevision: 41 } } });
          expect(catalog.bindings[0]?.enabled).toBe(false);
          const receipt = UsageCoachApplyResultSchema.parse(applied.ok ? applied.result : undefined);
          expect(await execute(USAGE_COACH_UNDO_ACTION_ID, { ...reference, reversal: receipt.reversal }))
            .toMatchObject({ ok: true, result: { kind: 'undone' } });
          expect(catalog.bindings[0]?.enabled).toBe(true);
          expect(revision).toBe(42);
        } finally { await app.close(); }
        return;
      }
      const authorization = makeAuthorization(USAGE_COACH_APPLY_ACTION_ID);
      Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
        accountId: 'account', serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: origin, accountEncryptionMode: 'e2ee',
        isCurrent: async () => true, createRequestHeaders: async (request: {
          effectActionId: string; method: string; path: string; body?: unknown;
        }) => createExternalActionAuthorizedRequestHeaders({ ...request, authorization, target, privateKey: keys.secretKey,
          installationId: 'installation' }),
      } });
      const usage = createAccountServerActionDeps({ token: 'installed-custodian', serverId: 'home', serverIdentityId: 'srv_home',
        serverHttpBaseUrl: origin, externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation' });
      const signedContext = { surface: foreignAgent ? 'agent' : 'api', serverId: 'home', externalActionTarget: target,
        externalActionExecutionAuthorization: authorization, usageQueryReadiness: 'coach_evidence' } as const;
      const readCoachEvidence = () => usage.usageActions!.query!({ queries: [query] }, signedContext);
      const mcp = createCliMcpServerActionExecuteV1({ credentials: { token: 'installed-custodian', encryption: null },
        serverId: 'home', serverHttpBaseUrl: origin,
        callMachineAction: async () => { throw new Error('Binding mutation has no Machine effect'); } });
      const setBinding = (expectedRevision: number) => mcp({ actionId: 'mcp.rules.set',
        context: signedContext,
        input: { expectedRevision, items: [{ serverId: 'docs' }],
          change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'off' } } } });
      if (detail === 'signed encrypted Coach without content access') {
        const metadataOnly = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        try {
          const priorReads = reads.length;
          expect(await readCoachEvidence()).toEqual({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' });
          expect(reads.slice(priorReads)).toEqual([]);
          expect(catalog.bindings[0]?.enabled).toBe(true);
        } finally { metadataOnly?.dispose(); await app.close(); }
        return;
      }
      if (foreignAgent) {
        try {
          const priorReads = reads.length;
          expect(await setBinding(40)).toEqual({ ok: false, errorCode: 'requester_account_context_unavailable',
            error: 'requester_account_context_unavailable' });
          expect(await readCoachEvidence()).toEqual({ ok: false, errorCode: 'requester_account_context_unavailable',
            error: 'requester_account_context_unavailable' });
          expect(reads.slice(priorReads)).toEqual([]);
          expect(catalog.bindings[0]?.enabled).toBe(true);
        } finally { await app.close(); }
        return;
      }
      const wrappingSecret = randomBytes(32);
      const contentPublicKey = encodeBase64(keyPair.publicKey);
      const release = retainApiTokenDeploymentContentAccess(authorization, {
        contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      });
      const encryptionAccess = wrapApiTokenEncryptionAccessV1({
        context: { accountId: 'account', tokenId: credentialId, serverIdentityId: 'srv_home', contentPublicKey },
        wrappingSecret, contentPrivateKey: keyPair.secretKey, randomBytes,
      });
      const request = axios.request.bind(axios);
      vi.spyOn(axios, 'request').mockImplementation(config => config.url === `${origin}/v1/auth/api-tokens/encryption-access`
        ? Promise.resolve({ status: 200, data: { v: 1, accountId: 'account', tokenId: credentialId, encryptionAccess } }) : request(config));
      const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
      try {
        expect(custody).not.toBeNull();
        const signedEvidence = await readCoachEvidence();
        expect(signedEvidence, JSON.stringify({ reads, sources: UsageQueryBatchResultSchema.safeParse(signedEvidence).data?.results[0]?.sources }))
          .toMatchObject({ results: [{ coach: { currentness: 'current', findings: expect.arrayContaining([
          expect.objectContaining({ evidenceKey: nativeFinding?.evidenceKey, remedy: { kind: 'mcp_binding', bindingId: 'docs-binding',
            serverId: 'docs', target: { t: 'allMachines' }, expectedRevision: 40, enabled: false } }),
        ]) } }] });
        evidencePresent = false;
        const staleEvidence = UsageQueryBatchResultSchema.parse(await readCoachEvidence()).results[0];
        expect(staleEvidence?.key).toBe(getUsageQueryKey(query));
        expect(staleEvidence?.coach?.findings).toBeDefined();
        expect(staleEvidence?.coach?.findings).not.toContainEqual(expect.objectContaining({ evidenceKey: nativeFinding?.evidenceKey }));
        expect(catalog.bindings[0]?.enabled).toBe(true);

        expect(await setBinding(39)).toMatchObject({ ok: true, result: { ok: false, code: 'conflict' } });
        expect(catalog.bindings[0]?.enabled).toBe(true);
        const ordinaryCatalog = catalog;
        catalog = { ...catalog, servers: catalog.servers.map(server => ({ ...server,
          env: { ...server.env, EXAMPLE: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:fixture-shared' } },
        })) };
        expect(await setBinding(40)).toEqual({ ok: false, errorCode: 'reference_unavailable',
          error: 'A shared Saved Secret is unavailable for this MCP change.' });
        expect(catalog.bindings[0]?.enabled).toBe(true);
        catalog = ordinaryCatalog;
        expect(await setBinding(40)).toMatchObject({ ok: true, result: { ok: true, revision: 41 } });
        expect(catalog.bindings[0]?.enabled).toBe(false);
      } finally { custody?.dispose(); release(); await app.close(); }
      return;
    }
    expect(workPackets).toHaveLength(1);
    if (detail === 'summary') {
      expect(opened.howYouWork).toMatchObject({ intervals: { agentTimeMs: 60, elapsedWaitMs: 10 }, detailStatus: 'partial',
        permissions: { requestCount: 1, pairedDecisionCount: 1, decisionLatencyMs: 10, byAnsweringClient: { web: 1 } } });
      expect(opened.requestedQuery.period).toEqual(query.period);
      const coverage = { selected: 1, admitted: 1, notRead: 0 };
      expect(opened.howYouWork?.sessionCoverage).toEqual(coverage);
      const coachCoverage = { selected: 1, admitted: 1, notRead: 1 };
      expect(opened.coach?.sessionCoverage).toEqual(coachCoverage);
      expect(opened.sources).toContainEqual({ source: 'how_you_work:transcripts', status: 'not_loaded' });
      expect(opened.howYouWork?.autopsy).toBeUndefined();
      expect(opened.howYouWork?.inputs).toBeNull();
      expect(opened.work?.allocations[0]?.reason).toBe('allocated');
      expect(reads).toContain(USAGE_SESSION_EVIDENCE_PATH);
      expect(reads).not.toContain('/v2/sessions/read-batch');
      expect(reads).not.toContain(`/v1/sessions/${sessionId}/messages`);
      const fullQuery = { ...query, includeTranscriptEvidence: true };
      const mixed = await executor.execute('usage.query', { queries: [query, fullQuery] }, { surface: 'cli', serverId: 'home' });
      expect(mixed.ok, JSON.stringify(mixed)).toBe(true);
      const slices = UsageQueryBatchResultSchema.parse(mixed.ok ? mixed.result : undefined).results;
      const summary = slices.find(slice => slice.key === getUsageQueryKey(query));
      expect(summary?.howYouWork?.autopsy).toBeUndefined();
      expect(summary?.howYouWork?.sessionCoverage).toEqual(coverage);
      expect(summary?.coach?.sessionCoverage).toEqual(coachCoverage);
      expect(slices.find(slice => slice.key === getUsageQueryKey(fullQuery))?.howYouWork?.autopsy?.events)
        .toEqual(expect.arrayContaining([expect.objectContaining({ evidenceId: 'read' })]));
      reads.length = 0;
      expect((await read({ ...query, includeSessionEvidence: false })).work?.allocations[0]?.reason).toBe('allocated');
      expect(reads).not.toContain(`/v1/sessions/${sessionId}/turns`);
      expect(reads).not.toContain(`/v1/sessions/${sessionId}/messages`);
      mode = 'e2ee';
      const denied = await read();
      expect(denied.howYouWork?.detailStatus).toBe('unknown');
      expect(denied.howYouWork?.intervals).toBeNull();
      await app.close();
      return;
    }
    expect(opened.howYouWork).toMatchObject({ intervals: { agentTimeMs: 60 },
      collaboration: { edges: [{ sourceAgentId: 'claude', targetAgentId: 'codex', relation: 'review', count: 1 }] },
      autopsy: { events: expect.arrayContaining([expect.objectContaining({ sessionId, kind: 'read', evidenceId: 'read' })]) } });
    expect(opened.work, JSON.stringify({ sources: opened.sources, socketReads: socketBoundary.mock.calls.length, reads })).toMatchObject({ allocations: [{ reason: 'allocated', outcome: { pullRequest: { number: 7 } } }],
      branchAllocations: [{ reason: 'allocated', branch: { branch: { ref: 'refs/heads/feature' } } }] });
    expect(opened.coach?.findings.find(finding => finding.detectorId === 'mcp_overhead')).toMatchObject({
      remedy: { kind: 'mcp_binding', bindingId: 'docs-binding', serverId: 'docs', target: { t: 'allMachines' }, enabled: false, expectedRevision: 40 },
      action: { actionId: 'usage.coach.apply' },
    });
    expect(opened.coach?.findings.find(finding => finding.detectorId === 'duplicated_instructions')).toMatchObject({
      remedy: { kind: 'prepared_session', input: { executionTarget: { serverId: 'home', machineId: 'machine' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } },
      action: { actionId: 'usage.coach.apply' },
    });
    const finding = opened.coach!.findings.find(finding => finding.detectorId === 'mcp_overhead')!;
    const actionContext = { surface: 'cli', serverId: 'home', authority: 'present_user', actionCaller: { kind: 'host' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'usage.coach.apply': ['cli'], 'usage.coach.undo': ['cli'], 'mcp.rules.set': ['cli'],
      } }) } as const;
    const previousBindings = catalog.bindings;
    const applied = await executor.execute('usage.coach.apply', { query, evidenceKey: finding.evidenceKey }, actionContext);
    expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true, result: { kind: 'applied', reversal: { kind: 'mcp_binding',
      owner: { rules: [{ enabled: false }], previous: [{ enabled: true }] } } } });
    expect(catalog.bindings[0]?.enabled).toBe(false);
    const receipt = UsageCoachApplyResultSchema.parse(applied.ok ? applied.result : undefined);
    const undo = () => executor.execute('usage.coach.undo', { query, evidenceKey: finding.evidenceKey, reversal: receipt.reversal }, actionContext);
    if (detail === 'full with an intervening Coach edit') {
      expect(await executor.execute('mcp.rules.set', { items: [{ serverId: 'docs' }],
        change: { kind: 'write', write: { place: { t: 'machine', machineId: 'machine' }, state: 'on' } },
      }, actionContext)).toMatchObject({ ok: true, result: { ok: true } });
      const editedCatalog = catalog;
      expect(await undo()).toMatchObject({ ok: false, errorCode: 'conflict' });
      expect(catalog).toEqual(editedCatalog);
    } else {
      expect(await undo()).toMatchObject({ ok: true, result: { kind: 'undone' } });
      expect(catalog.bindings).toEqual(previousBindings.map(binding => ({ ...binding, updatedAt: expect.any(Number) })));
    }
    expect(JSON.stringify(opened)).not.toContain('private prose');
    expect(JSON.stringify(opened)).not.toContain('/secret');
    expect(JSON.stringify(opened)).not.toContain('private reviewer');
    expect(sessionReads).toBeGreaterThan(0);
    reads.length = 0;
    expect((await read({ ...query, includeSessionEvidence: false })).work?.allocations[0]?.reason).toBe('allocated');
    expect(reads).not.toContain(`/v1/sessions/${sessionId}/messages`);
    expect(reads).not.toContain(`/v1/sessions/${sessionId}/turns`);
    const beforeScm = socketBoundary.mock.calls.length;
    expect((await read({ ...query, includeWorkEvidence: false })).howYouWork?.intervals?.agentTimeMs).toBe(60);
    expect(socketBoundary.mock.calls.length).toBe(beforeScm);
    accountingAvailable = false;
    expect((await read({ ...query, session: null, includeWorkEvidence: false })).howYouWork?.intervals?.agentTimeMs).toBe(60);
    accountingAvailable = true;
    malformed = true;
    expect((await read()).howYouWork?.detailStatus).toBe('unknown');
    malformed = false;
    mode = 'e2ee';
    const denied = await read();
    expect(denied.howYouWork?.detailStatus).toBe('unknown');
    expect(denied.howYouWork?.autopsy).toBeUndefined();
    await app.close();
  });
  it.each([
    { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
    { pluginId: 'acme.sleeping', localId: 'usage' },
  ])('composes retained quota/history/targets for $pluginId and persists Coach suppressions through Account KV', async service => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const app = fastify();
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const source = { bindingKind: 'account' as const, ref: { service, accountId: 'work' } };
    const key = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(key), recordKey: key,
      providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'subject' }, observedAtMs: 150, fetchedAtMs: 150,
      staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [
        { meterId: 'weekly', label: 'Weekly', used: 20, limit: 100, unit: 'requests', utilizationPct: 20,
          resetsAt: null, status: 'ok', details: {} },
      ] });
    const native: UsageAnalyticsQueryResponse = { ...response, coverage: { status: 'complete', reasons: [], sources: [
      { source: 'native', path: 'native', status: 'available', asOfMs: 180, eventCount: 1, historyComplete: true },
    ], missingDimensions: [], range: { startMs: 100, endMs: 200, complete: true }, ranked: [] }, contributions: [
      { id: 'native-cost', observedAtMs: 150, sessionId: null, turnId: null, agentId: null, modelId: null,
        machineId: 'machine', projectKey: null, workspaceId: null, source: 'native',
        sourceContext: { path: 'native', execution: 'outside' }, tokens: response.totals.tokens, cost: response.totals.cost },
    ] };
    const targets = [{ id: 'personal', scope: { kind: 'personal' }, utilizationFraction: 0.5 }];
    const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service: source.ref.service, groupId: 'shared' },
      incarnation: 'pool-lifetime', displayName: null, policy: {}, activeConnectedAccountId: 'work', generation: 1,
      runtimeStateRevision: 1, state: {}, createdAt: 100, updatedAt: 150,
      members: [{ v: 1, connectedAccountId: 'work', state: {}, createdAt: 100, updatedAt: 150 }] });
    const retainedSuppression = { kind: 'dismissed', evidenceKey: 'previous-native-finding' };
    let raw: Record<string, unknown> = { usageCoachPreferencesV1: { v: 1 }, usagePacingTargetsV1: targets };
    let version = 1;
    let settingsWrites = 0;
    const kvRows = new Map<string, { key: string; value: string; version: number }>();
    kvRows.set(USAGE_COACH_SUPPRESSIONS_KV_KEY, { key: USAGE_COACH_SUPPRESSIONS_KV_KEY, version: 0,
      value: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { v: 1, suppressions: [retainedSuppression] } }))) });
    let failCoachKv = false;
    // Opaque HTTP persistence is the boundary; encryption, CAS client and Coach owner stay real.
    app.get('/v1/kv/:key', async (request, reply) => {
      const { key } = z.object({ key: z.string() }).parse(request.params);
      if (key === USAGE_COACH_SUPPRESSIONS_KV_KEY && failCoachKv) return reply.code(503).send({ error: 'unavailable' });
      return kvRows.get(key) ?? reply.code(404).send({ error: 'not_found' });
    });
    app.post('/v1/kv', async (request, reply) => {
      const { mutations } = z.strictObject({ mutations: z.array(z.strictObject({
        key: z.string(), value: z.nullable(z.string()), version: z.number().check(z.int()),
      })) }).parse(request.body);
      const errors = mutations.flatMap(mutation => {
        const row = kvRows.get(mutation.key);
        return mutation.version === (row?.version ?? -1) ? [] : [{ key: mutation.key, error: 'version-mismatch',
          version: row?.version ?? -1, value: row?.value ?? null }];
      });
      if (errors.length) return reply.code(409).send({ success: false, errors });
      return { success: true, results: mutations.map(mutation => {
        const version = (kvRows.get(mutation.key)?.version ?? -1) + 1;
        if (mutation.value === null) kvRows.delete(mutation.key);
        else kvRows.set(mutation.key, { key: mutation.key, value: mutation.value, version });
        return { key: mutation.key, version };
      }) };
    });
    const suppressions = () => {
      const row = kvRows.get(USAGE_COACH_SUPPRESSIONS_KV_KEY);
      expect(row).toBeDefined();
      const envelope = StoredJsonContentEnvelopeSchema.parse(JSON.parse(new TextDecoder().decode(decodeBase64(row!.value))));
      if (envelope.t !== 'plain') throw new Error('Expected plain Account KV envelope');
      return UsageCoachSuppressionStateV1Schema.parse(envelope.v).suppressions;
    };
    let mode: 'plain' | 'e2ee' = 'plain';
    let denied = false;
    const quotaAccountReads = { settings: 0, currentness: 0, presentation: 0, acknowledgements: 0 };
    app.addHook('onRequest', async request => {
      if (request.method !== 'GET') return;
      if (request.url === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) quotaAccountReads.presentation++;
      if (request.url === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) quotaAccountReads.acknowledgements++;
    });
    let includeUnavailableAccount = false;
    let includeHealthyAccount = false;
    let quotaUnavailable = false;
    let ownershipRefusal: 'resolve' | 'record' | 'history' | null = null;
    let noUsageObserved = false;
    let pagedHistory = true;
    let rangeHistoryReads = 0;
    let pendingWitnessReads = 0;
    let includePendingWitness = false;
    let quotaDayReads = 0;
    let pendingScalarReads = 0;
    let pendingBatchReads = 0;
    const pendingBatchBodies: unknown[] = [];
    let quotaBatchAvailable = false;
    const quotaHeadReads = { batch: 0, source: 0, record: 0 };
    const cursor = { id: 'history', observedAtMs: 150 };
    const historyRequest = { range: { startAtMs: 100, endAtMs: 200 }, pageSize: 100 };
    let expectedHistoryRequest = historyRequest;
    const accountingRequests: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
    let releaseContinuation!: () => void;
    const heldContinuation = new Promise<void>(resolve => { releaseContinuation = resolve; });
    let enteredContinuation!: () => void;
    const continuationEntered = new Promise<void>(resolve => { enteredContinuation = resolve; });
    const unavailableSource = { ...source, ref: { ...source.ref, accountId: 'unavailable' } };
    const healthySource = { ...source, ref: { ...source.ref, accountId: 'healthy' } };
    const concurrentAccounting = { entered: createDeferred(), release: createDeferred(), hold: true };
    app.addHook('preHandler', async request => { expect(request.headers.authorization).toBe('Bearer owner-token'); });
    registerAccountingRoutes(app, async request => {
      const accountingRequest = UsageAnalyticsQueryRequestSchema.parse(request.body);
      accountingRequests.push(accountingRequest);
      if (concurrentAccounting.hold) {
        concurrentAccounting.entered.resolve();
        await concurrentAccounting.release.promise;
      }
      const { summary } = projectUsageAnalyticsSummary(native, accountingRequest, native.contributions);
      return { ...native, summary };
    }, { compactBatch: true });
    app.post(USAGE_SESSION_EVIDENCE_PATH, async request => {
      const body = UsageSessionEvidenceRequestSchema.parse(request.body);
      // This native-only fixture has no retained Happier Sessions to open.
      return UsageSessionEvidenceResponseSchema.parse({ requests: body.requests.map(({ query }) => ({ query, sessionIds: [] })), results: [] });
    });
    app.get('/v1/account/profile', async (_request, reply) => denied ? reply.code(403).send({ error: 'denied' }) : ({ id: 'account', connectedAccountsV4: [{
      ref: source.ref, status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: '1', scopes: [],
    }, ...(includeUnavailableAccount ? [{ ref: unavailableSource.ref, status: 'connected', authenticationModeId: null,
      revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
      configurationRevision: '1', scopes: [] }] : []), ...(includeHealthyAccount ? [{ ref: healthySource.ref,
      status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: '1', scopes: [] }] : [])],
      connectedAccountGroupsV4: [group] }));
    app.get('/v1/account/encryption/currentness', async () => {
      quotaAccountReads.currentness++;
      return { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    });
    app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => {
      quotaAccountReads.settings++;
      return { content: { t: 'plain', v: raw }, version };
    });
    app.post('/v2/account/settings', async (request, reply) => {
      settingsWrites += 1;
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(request.body);
      if (mutation.expectedVersion !== version) return reply.code(409).send({ success: false, error: 'version-mismatch', currentVersion: version,
        currentContent: { t: 'plain', v: raw } });
      expect(mutation.content?.t).toBe('plain');
      if (mutation.content?.t === 'plain') raw = mutation.content.v;
      return { success: true, version: ++version };
    });
    app.get('/v4/connect/qualified/provider-account-usage/sources/resolve', async (request, reply) => {
      quotaHeadReads.source++;
      if (noUsageObserved) return reply.code(404).send({ error: 'provider_account_usage_source_not_found' });
      const requested = QualifiedConnectedServiceUsageSourceV4Schema.parse(JSON.parse(z.object({ source: z.string() }).parse(request.query).source));
      if (ownershipRefusal === 'resolve' && requested.ref.accountId === source.ref.accountId) {
        return reply.code(409).send({ error: 'ownership_unproven' });
      }
      return quotaUnavailable || requested.ref.accountId === unavailableSource.ref.accountId
        ? reply.code(503).send({ error: 'provider_account_usage_read_failed' })
        : { source: requested, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: record.metadata.fetchedAt, staleAfterMs: 1000 };
    });
    const record: z.infer<typeof QualifiedProviderAccountUsageRecordResponseV4Schema> = {
      content: { t: 'plain', v: snapshot },
      metadata: { fetchedAt: 150, staleAfterMs: 1000, status: 'ok' },
      sources: [source, healthySource],
    };
    app.get('/v4/connect/qualified/provider-account-usage/record', async (_request, reply) => {
      quotaHeadReads.record++;
      return ownershipRefusal === 'record' ? reply.code(409).send({ error: 'ownership_unproven' }) : record;
    });
    app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, async (request, reply) => {
      if (!quotaBatchAvailable) return reply.code(404).send({ error: 'not_found' });
      quotaHeadReads.batch++;
      const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
      const frames = queries.flatMap<ProviderAccountUsageDaySummaryBatchFrameV1>((query, index) => {
        if (!('source' in query)) throw new Error('Expected an exact quota source');
        expect(query.source).toEqual([source, healthySource][index]);
        expect(query.includeCurrent).toBe(true);
        if (query.includeCoverage) expect(query.range).toEqual(expectedHistoryRequest.range);
        return ownershipRefusal === 'resolve' && query.source.ref.accountId === source.ref.accountId
          ? [{ index, kind: 'source', value: { error: 'ownership_unproven' } }]
          : [{ index, kind: 'source', value: { source: query.source, recordId: snapshot.recordId,
              providerAccountId: 'subject', fetchedAt: 150, staleAfterMs: 1000 } },
            { index, kind: 'record', value: { status: 'resolved', body: record } },
            ...(query.includeCoverage ? [{ index, kind: 'summary' as const, value: { status: 'resolved' as const, summaries: [], missingDays: [] } }] : [])];
      });
      return reply.type('application/x-ndjson').send(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n');
    });
    app.get('/v4/connect/qualified/provider-account-usage/history', async (request, reply) => {
      if (ownershipRefusal === 'history') return reply.code(409).send({ error: 'ownership_unproven' });
      const requested = QualifiedProviderAccountUsageHistoryRequestV4Schema.parse(JSON.parse(z.object({ query: z.string() }).parse(request.query).query));
      if ('witness' in requested) {
        pendingWitnessReads++;
        expect(requested).toEqual({ recordId: snapshot.recordId, witness: cursor });
        return { entries: [{ id: cursor.id, observedAtMs: cursor.observedAtMs, record }], nextCursor: null };
      }
      if (!('history' in requested)) throw new Error('Expected a range history read');
      rangeHistoryReads += 1;
      if (requested.history.cursor) {
        expect(requested).toEqual({ recordId: snapshot.recordId, history: { ...historyRequest, cursor } });
        enteredContinuation();
        await heldContinuation;
        return { entries: [{ id: 'next-history', observedAtMs: 175, record: { ...record,
          metadata: { ...record.metadata, fetchedAt: 175 },
          content: { t: 'plain', v: { ...snapshot, observedAtMs: 175, fetchedAtMs: 175 } } } }], nextCursor: null };
      }
      expect(requested).toEqual({ recordId: snapshot.recordId, history: expectedHistoryRequest });
      return { entries: [{ id: 'history', observedAtMs: 150, record }], nextCursor: pagedHistory ? cursor : null };
    });
    app.addHook('onRequest', async request => {
      if (request.method === 'GET' && request.url.startsWith('/v4/connect/qualified/provider-account-usage/day-summaries?')) quotaDayReads++;
    });
    const readPendingEntries = () => includePendingWitness ? ['pending-a', 'pending-b'].map(localId => ({
        sessionId: 'session', localId, authorityCurrent: true,
        reset: { source, recordId: snapshot.recordId, meterId: snapshot.meters[0]!.meterId, witness: cursor },
      })) : [];
    const unboundEntries = [{ sessionId: 'session', localId: 'unbound', authorityCurrent: true }];
    app.post('/v2/pending/reset-starts/read', async () => {
      pendingScalarReads++;
      return { entries: readPendingEntries(), unboundEntries };
    });
    app.post('/v2/pending/reset-starts/read-batch', async request => {
      pendingBatchReads++;
      pendingBatchBodies.push(request.body);
      return { entries: readPendingEntries(), unboundEntries };
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const credentials = { token: 'owner-token', encryption: null };
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"usage.query": Object.keys(ActionSurfaceSchema.shape), "connectedServices.quota.get": Object.keys(ActionSurfaceSchema.shape), "usage.coach.dismiss": Object.keys(ActionSurfaceSchema.shape), "settings.get": Object.keys(ActionSurfaceSchema.shape), "settings.set": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: credentials.token, credentials,
      serverId: 'home', serverHttpBaseUrl: 'http://usage.test' }),
      settingsDeclarationAction: createCliSettingsDeclarationAction({ credentials, serverHttpBaseUrl: 'http://usage.test' }),
      connectedServiceAction: createCliConnectedServiceAction({ credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage.test',
        resolveHeaders: () => ({ Authorization: 'Bearer owner-token' }),
        callMachineAction: async () => { throw new Error('Quota reads have no Machine effect'); },
      }),

    });
    const read = async (selected = query) => {
      const result = await executor.execute('usage.query', { queries: [selected] }, { surface: 'cli', serverId: 'home' });
      expect(result.ok).toBe(true);
      return UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
    };
    const snapshotRead = read();
    try {
      await concurrentAccounting.entered.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      const accountReadsDuringAccounting = quotaAccountReads.currentness;
      concurrentAccounting.hold = false;
      concurrentAccounting.release.resolve();
      const first = await Promise.race([
        snapshotRead.then(slice => ({ kind: 'snapshot' as const, slice })),
        continuationEntered.then(() => ({ kind: 'continuation_before_snapshot' as const })),
      ]);
      expect.soft(accountReadsDuringAccounting).toBeGreaterThan(0);
      expect(first.kind).toBe('snapshot');
      if (first.kind !== 'snapshot') throw new Error('Usage withheld its current snapshot behind historical continuation');
      expect(first.slice.pending).toBe(false);
      expect(first.slice.quota).toMatchObject([{ source, current: snapshot,
        history: { entries: [{ id: 'history' }], nextCursor: cursor }, unusedCapacity: { historyStatus: 'partial' }, targets }]);
      expect(first.slice.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'quota', status: 'partial' }),
        expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(source)}`, status: 'partial' }),
      ]));
      const quota = first.slice.quota![0]!;
      const continuation = executor.execute('connectedServices.quota.get', { source: quota.source,
        history: { ...historyRequest, cursor: quota.history!.nextCursor! } }, { surface: 'cli', serverId: 'home' });
      await continuationEntered;
      releaseContinuation();
      const next = await continuation;
      expect(next.ok, JSON.stringify(next)).toBe(true);
      expect(ConnectedServiceQuotaGetResultV1Schema.parse(next.ok ? next.result : undefined)).toMatchObject({ source,
        current: snapshot, history: { entries: [{ id: 'next-history', snapshot: { observedAtMs: 175 } }], nextCursor: null },
        unusedCapacity: { historyStatus: 'returned_page' }, targets });
    } finally {
      concurrentAccounting.hold = false;
      concurrentAccounting.release.resolve();
      releaseContinuation();
      await snapshotRead;
      pagedHistory = false;
    }
    const savedContent = record.content;
    record.content = { t: 'plain', v: { ...snapshot, state: 'not_loaded', observedAtMs: 0, fetchedAtMs: 0, meters: [] } };
    const savedFetchedAt = record.metadata.fetchedAt;
    record.metadata.fetchedAt = 0;
    for (const missingRecord of [true, false]) {
      noUsageObserved = missingRecord;
      const noSample = await read(normalizeUsageQuery({ ...query, includeQuotaHistory: false }));
      if (missingRecord) {
        expect(noSample.quota, JSON.stringify(noSample.sources)).toBeUndefined();
      } else {
        expect(noSample.quota, JSON.stringify(noSample.sources)).toMatchObject([
          { current: { state: 'not_loaded', observedAtMs: 0 } },
        ]);
      }
      const expectedStatus = missingRecord ? 'unsupported' : 'available';
      expect(noSample.sources.filter(row => row.source === 'quota' || row.source.startsWith('quota:')))
        .toEqual([expect.objectContaining({ status: expectedStatus }), expect.objectContaining({ status: expectedStatus })]);
      expect(noSample.sources.filter(row => row.source === 'quota' || row.source.startsWith('quota:')))
        .toEqual([expect.not.objectContaining({ asOfMs: expect.any(Number) }), expect.not.objectContaining({ asOfMs: expect.any(Number) })]);
    }
    noUsageObserved = false;
    record.content = savedContent;
    record.metadata.fetchedAt = savedFetchedAt;
    const slice = await read();
    expect(slice.pending).toBe(false);
    expect(slice.quota).toMatchObject([{ current: snapshot, history: { entries: [{ id: 'history' }], nextCursor: null }, targets }]);
    expect(slice.sources.filter(row => row.source === 'quota' || row.source.startsWith('quota:')))
      .toEqual([expect.objectContaining({ asOfMs: 150 }), expect.objectContaining({ asOfMs: 150 })]);
    const beforeHead = rangeHistoryReads;
    const head = await read(normalizeUsageQuery({ ...query, includeQuotaHistory: false }));
    expect(rangeHistoryReads).toBe(beforeHead);
    expect(head.key).not.toBe(slice.key);
    expect(head.quota).toMatchObject([{ current: snapshot, unusedCapacity: { historyStatus: 'not_loaded' }, targets }]);
    expect(head.quota?.[0]?.history).toBeUndefined();
    expect(head.quota?.[0]?.pageFacts).toBeUndefined();
    quotaBatchAvailable = true;
    try {
      const headQuery = normalizeUsageQuery({ ...query, includeQuotaHistory: false });
      const before = { ...quotaHeadReads, history: rangeHistoryReads, days: quotaDayReads };
      expect((await read(headQuery)).quota).toMatchObject([{ source, current: snapshot }]);
      expect.soft({ ...quotaHeadReads, history: rangeHistoryReads, days: quotaDayReads })
        .toEqual({ ...before, batch: before.batch + 1 });
      expect((await read()).quota).toMatchObject([{ source, history: { entries: [{ id: 'history' }] } }]);
      expect.soft({ ...quotaHeadReads, history: rangeHistoryReads, days: quotaDayReads })
        .toEqual({ ...before, batch: before.batch + 2, history: before.history + 1 });
      const mixed = await executor.execute('usage.query', { queries: [headQuery, query] }, { surface: 'cli', serverId: 'home' });
      const rows = UsageQueryBatchResultSchema.parse(mixed.ok ? mixed.result : undefined).results;
      expect(rows.find(row => row.key === head.key)?.quota?.[0]?.history).toBeUndefined();
      expect(rows.find(row => row.key === slice.key)?.quota).toMatchObject([{ source, history: { entries: [{ id: 'history' }] } }]);
      expect.soft({ ...quotaHeadReads, history: rangeHistoryReads, days: quotaDayReads })
        .toEqual({ ...before, batch: before.batch + 3, history: before.history + 2 });
      rangeHistoryReads = before.history;
    } finally { quotaBatchAvailable = false; }
    quotaBatchAvailable = true;
    includeHealthyAccount = true;
    try {
      const headQuery = normalizeUsageQuery({ ...query, includeQuotaHistory: false });
      const before = { ...quotaHeadReads };
      const beforePending = { scalar: pendingScalarReads, batch: pendingBatchReads };
      const beforeWitness = pendingWitnessReads;
      includePendingWitness = true;
      const batched = await read(headQuery);
      expect(batched.quota).toMatchObject([
        { source, current: snapshot, waitingWork: { status: 'available', entries: [{ localId: 'pending-a' }, { localId: 'pending-b' }] } },
        { source: healthySource, current: snapshot, waitingWork: { status: 'available', entries: [] } },
      ]);
      expect.soft(pendingWitnessReads - beforeWitness).toBe(1);
      expect.soft(batched.quota?.map(row => row.waitingWork?.status === 'available' ? row.waitingWork.unboundEntries : null),
        'messages no account holds are listed once, not once per account').toEqual([unboundEntries, undefined]);
      includePendingWitness = false;
      expect(quotaHeadReads).toEqual({ ...before, batch: before.batch + 1 });
      const beforeDays = quotaDayReads;
      const beforeHistory = rangeHistoryReads;
      const batchedHistory = await read(query);
      expect(batchedHistory.quota).toMatchObject([source, healthySource].map(selected => ({ source: selected, current: snapshot,
        history: { entries: [{ id: 'history' }] } })));
      expect.soft(quotaHeadReads).toEqual({ ...before, batch: before.batch + 2 });
      expect.soft(quotaDayReads - beforeDays).toBe(0);
      expect.soft(rangeHistoryReads - beforeHistory).toBe(2);
      expect.soft({ scalar: pendingScalarReads, batch: pendingBatchReads }).toEqual({ ...beforePending, batch: beforePending.batch + 2 });
      expect(pendingBatchBodies.slice(beforePending.batch)).toEqual([{ sources: [source, healthySource] }, { sources: [source, healthySource] }]);
      rangeHistoryReads = beforeHistory;
      ownershipRefusal = 'resolve';
      const refused = await read(headQuery);
      expect(refused.quota).toMatchObject([{ source: healthySource, current: snapshot, waitingWork: { status: 'available', unboundEntries } }]);
      expect(refused.sources).toContainEqual(expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(source)}`,
        status: 'error', errorCode: 'ownership_unproven' }));
      expect(quotaHeadReads).toEqual({ ...before, batch: before.batch + 3 });
      ownershipRefusal = null;
      const beforeMixedBatch = quotaHeadReads.batch;
      const mixedBatch = await executor.execute('usage.query', { queries: [headQuery, query] }, { surface: 'cli', serverId: 'home' });
      expect(mixedBatch.ok).toBe(true);
      const mixedRows = UsageQueryBatchResultSchema.parse(mixedBatch.ok ? mixedBatch.result : undefined).results;
      expect(mixedRows.find(result => result.key === batched.key)?.quota).toMatchObject([
        { source, current: snapshot }, { source: healthySource, current: snapshot },
      ]);
      expect(mixedRows.find(result => result.key === batched.key)?.quota?.[0]?.history).toBeUndefined();
      expect(mixedRows.find(result => result.key === batchedHistory.key)?.quota).toMatchObject([
        { source, history: { entries: [{ id: 'history' }] } }, { source: healthySource, history: { entries: [{ id: 'history' }] } },
      ]);
      expect(quotaHeadReads.batch - beforeMixedBatch).toBe(1);
      rangeHistoryReads = beforeHistory;
    } finally {
      ownershipRefusal = null;
      includeHealthyAccount = false;
      quotaBatchAvailable = false;
      includePendingWitness = false;
    }
    expect((await read()).quota).toMatchObject([{ history: { entries: [{ id: 'history' }], nextCursor: null } }]);
    expect(rangeHistoryReads).toBe(beforeHead + 1);
    // A head-only sibling neither suppresses the later full clause nor widens
    // its history range (the real HTTP route above requires exactly 100–200).
    const beforeMixed = { ...quotaAccountReads };
    const beforeMixedWitness = pendingWitnessReads;
    includePendingWitness = true;
    const mixed = await executor.execute('usage.query', { queries: [
      normalizeUsageQuery({ ...query, period: { startMs: 0, endMs: 300 }, includeQuotaHistory: false }), query,
    ] }, { surface: 'cli', serverId: 'home' });
    expect(mixed.ok).toBe(true);
    const mixedRows = UsageQueryBatchResultSchema.parse(mixed.ok ? mixed.result : undefined).results;
    expect(mixedRows.find(result => result.key === slice.key)?.quota)
      .toMatchObject([{ history: { entries: [{ id: 'history' }], nextCursor: null } }]);
    for (const row of mixedRows) {
      expect(row.quota?.[0]?.waitingWork).toMatchObject({ status: 'available', entries: [
        { localId: 'pending-a' }, { localId: 'pending-b' },
      ] });
    }
    expect.soft(pendingWitnessReads - beforeMixedWitness).toBe(1);
    expect(rangeHistoryReads).toBe(beforeHead + 2);
    expect.soft(quotaAccountReads.settings - beforeMixed.settings).toBe(1);
    // Settings and Coach share the query's admission. Price disclosure checks currentness.
    expect.soft(quotaAccountReads.currentness - beforeMixed.currentness).toBe(2);
    expect.soft(quotaAccountReads.presentation - beforeMixed.presentation).toBe(1);
    expect.soft(quotaAccountReads.acknowledgements - beforeMixed.acknowledgements).toBe(1);
    expect((await read(normalizeUsageQuery({ ...query, includeQuotaHistory: false }))).quota?.[0]?.waitingWork?.status).toBe('available');
    expect.soft(pendingWitnessReads - beforeMixedWitness).toBe(2);
    const beforeWithoutWaiting = { witness: pendingWitnessReads, scalar: pendingScalarReads, batch: pendingBatchReads };
    expect((await read(normalizeUsageQuery({ ...query, includeQuotaPendingWork: false }))).quota?.[0]?.current).toBeDefined();
    expect.soft({ witness: pendingWitnessReads, scalar: pendingScalarReads, batch: pendingBatchReads }).toEqual(beforeWithoutWaiting);
    includePendingWitness = false;
    // Named All has an open accounting start; quota history still spans all
    // retained observations through its existing numeric range contract.
    try {
      expectedHistoryRequest = { range: { startAtMs: 0, endAtMs: 1_000 }, pageSize: 100 };
      const beforeAll = rangeHistoryReads;
      const all = await read(normalizeUsageQuery({ ...query, period: { relative: 'all' } }));
      expect(accountingRequests.at(-1)?.dateRange).toEqual({ endMs: 1_000 });
      expect(all.quota).toMatchObject([{ history: { entries: [{ id: 'history' }], nextCursor: null } }]);
      expect(rangeHistoryReads).toBe(beforeAll + 1);
    } finally { expectedHistoryRequest = historyRequest; }
    expect(slice.pools).toMatchObject([{ group: group.ref, memberAccountIds: ['work'], activeAccountId: 'work',
      selection: { status: 'unsupported', errorCode: 'machine_context_unavailable' } }]);
    expect(slice.sources).toEqual(expect.arrayContaining([{ source: 'accounting', status: 'available', asOfMs: 180 },
      expect.objectContaining({ source: 'work', status: 'unknown' })]));
    const finding = slice.coach!.findings.find(row => row.detectorId === 'outside_usage')!;
    expect(finding.currentness).toBe('current');
    const preferencesBefore = structuredClone(raw.usageCoachPreferencesV1);
    const dismissed = await executor.execute('usage.coach.dismiss', { query, evidenceKey: finding.evidenceKey, dismissed: true },
      { surface: 'cli', serverId: 'home', authority: 'present_user' });
    expect(dismissed, JSON.stringify(dismissed)).toMatchObject({ ok: true, result: { kind: 'preference_updated' } });
    expect((await read()).coach!.findings.find(row => row.evidenceKey === finding.evidenceKey)?.state.dismissed).toBe(true);
    expect(suppressions()).toEqual([retainedSuppression, { kind: 'dismissed', evidenceKey: finding.evidenceKey }]);
    failCoachKv = true;
    try {
      const failedCoach = await read();
      expect.soft(failedCoach.quota).toMatchObject([{ source, current: snapshot }]);
      expect.soft(failedCoach.sources).toContainEqual(expect.objectContaining({
        source: 'how_you_work:coach', status: 'error', errorCode: 'account_kv_unavailable',
      }));
      expect.soft(failedCoach.coach).toBeUndefined();
      const withoutCoach = await read(normalizeUsageQuery({ ...query, includeCoach: false }));
      expect.soft(withoutCoach.quota).toMatchObject([{ source, current: snapshot }]);
      expect.soft(withoutCoach.sources).not.toContainEqual(expect.objectContaining({ source: 'how_you_work:coach' }));
    } finally {
      failCoachKv = false;
    }
    expect(await executor.execute('usage.coach.dismiss', { query, evidenceKey: finding.evidenceKey, dismissed: false },
      { surface: 'cli', serverId: 'home', authority: 'present_user' })).toMatchObject({ ok: true });
    expect((await read()).coach!.findings.find(row => row.evidenceKey === finding.evidenceKey)?.state.dismissed).toBe(false);
    expect(suppressions()).toEqual([retainedSuppression]);
    expect(await executor.execute('usage.coach.dismiss', { query, evidenceKey: finding.evidenceKey, dismissed: true },
      { surface: 'cli', serverId: 'home', authority: 'present_user' })).toMatchObject({ ok: true });
    expect(settingsWrites).toBe(0);
    expect(raw.usageCoachPreferencesV1).toEqual(preferencesBefore);
    const preferenceRead = await executor.execute('settings.get', { anchor: 'usage.coachPreferences', includeVersion: true },
      { surface: 'cli', serverId: 'home' });
    expect(preferenceRead).toMatchObject({ ok: true, result: { value: { disabledChecks: [], modelSuggestion: 'suggest_with_estimates' } } });
    const configured = await executor.execute('settings.set', { anchor: 'usage.coachPreferences',
      value: { v: 1, disabledChecks: ['outside_usage'], modelSuggestion: 'off' },
      expectedSettingsVersion: version }, { surface: 'cli', serverId: 'home', authority: 'present_user' });
    expect(configured).toMatchObject({ ok: true });
    expect(suppressions()).toEqual([retainedSuppression, { kind: 'dismissed', evidenceKey: finding.evidenceKey }]);
    expect(raw.usageCoachPreferencesV1).toEqual({ v: 1, disabledChecks: ['outside_usage'], modelSuggestion: 'off' });
    expect((await read()).coach!.evaluations.find(row => row.detectorId === 'outside_usage')?.status).toBe('disabled');
    expect((await read()).coach!.findings).toEqual([]);
    expect(await executor.execute('settings.set', { anchor: 'usage.coachPreferences', value: { v: 1, disabledChecks: [], modelSuggestion: 'off' },
      expectedSettingsVersion: 1 }, { surface: 'cli', serverId: 'home', authority: 'present_user' }))
      .toMatchObject({ ok: false, errorCode: 'account_settings_conflict' });
    expect((await read()).coach!.findings).toEqual([]);
    for (const boundary of ['resolve', 'record', 'history'] as const) {
      record.content = { t: 'plain', v: snapshot };
      includeHealthyAccount = boundary === 'resolve';
      const warm = await read();
      expect(warm.quota?.[0]?.current?.meters[0]?.used).toBe(20);
      if (includeHealthyAccount) expect(warm.quota).toEqual(expect.arrayContaining([
        expect.objectContaining({ source, current: snapshot }), expect.objectContaining({ source: healthySource, current: snapshot }),
      ]));
      ownershipRefusal = boundary;
      const refused = await read();
      if (includeHealthyAccount) {
        expect(refused.quota).toMatchObject([{ source: healthySource, current: snapshot }]);
        expect(refused.sources.find(row => row.source === `quota:${createCanonicalJsonSigningInput(healthySource)}`))
          .toMatchObject({ status: 'available' });
      } else expect(refused.quota).toBeUndefined();
      expect(refused.quota?.some(row => createCanonicalJsonSigningInput(row.source) === createCanonicalJsonSigningInput(source)) ?? false).toBe(false);
      expect(refused.pending).toBe(false);
      expect(refused.sources.find(row => row.source === `quota:${createCanonicalJsonSigningInput(source)}`))
        .toMatchObject({ status: 'error', errorCode: 'ownership_unproven' });
      ownershipRefusal = null;
      includeHealthyAccount = false;
      record.content = { t: 'plain', v: { ...snapshot, meters: [{ ...snapshot.meters[0]!, used: 45, utilizationPct: 45 }] } };
      expect((await read()).quota).toMatchObject([{ source, current: { meters: [{ used: 45, utilizationPct: 45 }] } }]);
    }
    record.content = { t: 'plain', v: snapshot };
    includeUnavailableAccount = true;
    const partial = await read();
    expect(partial.quota).toEqual(slice.quota);
    expect(partial.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(source)}`, status: 'available', asOfMs: 150 }),
      expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(unavailableSource)}`, status: 'error', errorCode: expect.any(String) }),
    ]));
    quotaUnavailable = true;
    const failed = await read();
    expect(failed.quota).toBeUndefined();
    expect(failed.pending).toBe(false);
    expect(failed.sources.filter(row => row.source.startsWith('quota:'))).toEqual([
      expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(source)}`, status: 'error', errorCode: expect.any(String) }),
      expect.objectContaining({ source: `quota:${createCanonicalJsonSigningInput(unavailableSource)}`, status: 'error', errorCode: expect.any(String) }),
    ]);
    quotaUnavailable = false; includeUnavailableAccount = false;
    mode = 'e2ee';
    const locked = await read();
    expect(locked.quota).toBeUndefined();
    expect(locked.sources.find(row => row.source === 'quota')).toMatchObject({ status: 'unknown' });
    expect(locked.pending).toBe(false);
    expect(locked.coach!.findings).toEqual([]);
    expect(locked.coach!.evaluations.every(row => row.status === 'insufficient_evidence')).toBe(true);
    mode = 'plain'; denied = true;
    expect((await read()).quota).toBeUndefined();
    await app.close();
  });
  it('exports selected retained quota dates through the real MCP calendar Action without accounting or provider refresh', async () => {
    const app = fastify();
    let state: 'current' | 'unpublished' | 'denied' | 'account_switched' | 'cancelled' = 'current';
    const controller = new AbortController();
    let current = true;
    const publishAccount = (token: string) => setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token }),
    });
    publishAccount('owner-token');
    const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' } };
    const recordKey = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'subject' }, observedAtMs: 100, fetchedAtMs: 100,
      staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'week', label: 'Weekly', used: 20, limit: 100, utilizationPct: 20, unit: 'requests', status: 'ok',
        resetsAt: Date.UTC(2026, 9, 10, 4, 30) }],
      subscription: { status: 'subscribed', observedAtMs: 100, staleAfterMs: 1000, renewal: 'on', currentPeriodEndAtMs: Date.UTC(2026, 9, 11, 4, 30) } });
    const paths: string[] = [];
    app.addHook('preHandler', async request => { expect(request.headers.authorization).toBe('Bearer owner-token'); paths.push(request.url.split('?')[0]!); });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v4/connect/qualified/provider-account-usage/sources/resolve', async (_request, reply) => {
      if (state === 'unpublished') return reply.code(404).send({ error: 'provider_account_usage_source_not_found' });
      if (state === 'denied') return reply.code(403).send({ error: 'denied' });
      if (state === 'account_switched') publishAccount('other-account-token');
      if (state === 'cancelled') controller.abort();
      return { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 100, staleAfterMs: 1000 };
    });
    app.get('/v4/connect/qualified/provider-account-usage/record', async () => ({ content: { t: 'plain', v: snapshot },
      metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' }, sources: [source] }));
    app.post('/v2/pending/reset-starts/read', async () => ({ entries: [] }));
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: 'owner-token', credentials: { token: 'owner-token', encryption: null },
      serverId: 'home', serverHttpBaseUrl: 'http://usage.test', isCredentialCurrent: () => current }) });
    const input = { query: normalizeUsageQuery({}), selectedEvents: [
      { account: source.ref, kind: 'reset', meterId: 'week' }, { account: source.ref, kind: 'renewal' },
    ] };
    const bridge = createActionToolExecutorBridge({ executor, surface: 'mcp' });
    const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
    registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { handlers.set(name, handler); } }, {
      sessionId: '', surface: 'mcp', deps: { executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => { throw new Error('Calendar cannot change a Session'); } },
    });
    const output = z.object({ isError: z.boolean(), content: z.array(z.object({ type: z.literal('text'), text: z.string() })) })
      .parse(await handlers.get('action_execute')?.({ actionId: 'usage.calendar.export', input }));
    expect(output.isError, output.content.map(part => part.text).join('\n')).toBe(false);
    const file = UsageFileResultSchema.parse(JSON.parse(output.content[0]!.text));
    const text = new TextDecoder().decode(decodeBase64(file.base64));
    expect(text).toContain('DTSTART:20261010T043000Z\r\n');
    expect(text).toContain('DTSTART:20261011T043000Z\r\n');
    expect(paths.filter(path => path.endsWith('/sources/resolve'))).toHaveLength(1);
    expect(paths).not.toContain('/v2/pending/reset-starts/read');
    const beforeUnadmitted = paths.length;
    expect(await executor.execute('usage.calendar.export', input, { surface: 'mcp', serverId: 'home',
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } }))
      .toMatchObject({ ok: false, errorCode: 'action_failed', effectAttempted: false,
        details: { authorizationRefusalReason: 'external_credential_without_authorization' },
        failureCause: { phase: 'execution_authorization' } });
    expect(paths).toHaveLength(beforeUnadmitted);
    for (const next of ['unpublished', 'denied', 'account_switched', 'cancelled'] as const) {
      state = next;
      const result = await executor.execute('usage.calendar.export', input, { surface: 'mcp', serverId: 'home',
        ...(next === 'cancelled' ? { signal: controller.signal } : {}) });
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty('result');
      if (next === 'unpublished') expect(result).toMatchObject({ errorCode: 'usage_calendar_fact_unavailable' });
      if (next === 'account_switched') expect(result).toMatchObject({ errorCode: 'credential_scope_retired' });
      if (next === 'cancelled') expect(result).toMatchObject({ errorCode: 'cancelled' });
    }
    current = false;
    const beforeRetired = paths.length;
    expect(await executor.execute('usage.calendar.export', input, { surface: 'mcp', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
    expect(paths).toHaveLength(beforeRetired);
    expect(paths).not.toContain('/v2/usage/query');
    expect(paths.every(path => !path.includes('refresh'))).toBe(true);
    await app.close();
  });
  it('exports Calendar with the admitted Agent Session Account and refuses a crossed quota source', async () => {
    const app = fastify();
    const origin = 'http://usage-agent-calendar.test';
    const serverIdentityId = 'srv_home';
    const target = { kind: 'machine', machineId: 'installed-machine' } as const;
    const installationId = 'installed-identity';
    const actionId = USAGE_CALENDAR_EXPORT_ACTION_ID_V1;
    const custodian = { accountId: 'installed-account', token: 'installed-bearer', encryption: null };
    const requester = { accountId: 'agent-requester', token: 'requester-bearer' };
    const installation = installationKeyPairFixture();
    const caller = { kind: 'session', sessionId: 'requester-agent-session', starterDepth: 0, turnDepth: 1 } as const;
    const invocation = projectExternalActionRequesterInvocationContextV1({
      surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: caller.sessionId,
    });
    if (!invocation) throw new Error('Agent invocation is unavailable');
    const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'requester-quota' } };
    const crossedRef = { ...source.ref, accountId: 'installed-quota' };
    const recordKey = { providerId: 'test', accountSubjectId: 'requester-subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1,
      recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
      accountSubject: { kind: 'providerSubject', id: 'requester-subject' }, observedAtMs: 100, fetchedAtMs: 100,
      staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'week', label: 'Weekly', used: 20, limit: 100, utilizationPct: 20, unit: 'requests',
        status: 'ok', resetsAt: Date.UTC(2026, 9, 12, 4, 30) }],
    });
    // Another person's computer never holds an encrypted Account's keys, so this requester's Account is Plain.
    const currentness = createAccountEncryptionCurrentnessFixture();
    const settings = { version: 1, content: { t: 'plain', v: {} } };
    const record = { content: { t: 'plain', v: snapshot },
      metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' }, sources: [source] };
    const resolutionPath = '/v4/connect/qualified/provider-account-usage/sources/resolve';
    const recordPath = '/v4/connect/qualified/provider-account-usage/record';
    const readQuotaSource = async (request: FastifyRequest, reply: FastifyReply) => {
      const { source: value } = request.query as { source: string };
      const selected = QualifiedConnectedServiceUsageSourceV4Schema.parse(JSON.parse(value));
      if (selected.ref.accountId !== source.ref.accountId) return reply.code(409).send({ error: 'ownership_unproven' });
      return { source, recordId: snapshot.recordId, providerAccountId: 'requester-subject', fetchedAt: 100, staleAfterMs: 1000 };
    };
    app.addHook('preHandler', async request => {
      const framed = decodeExternalActionHttpBodyV1(request.body);
      const bearer = request.headers.authorization;
      if (bearer) expect(bearer).toBe(`Bearer ${requester.token}`);
      else expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
        ?? framed?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('home-admitted-agent-action');
    });
    app.get('/v1/account/profile', async () => ({ id: requester.accountId }));
    app.post('/v1/account/profile', async () => ({ id: requester.accountId }));
    app.route({ method: ['GET', 'POST'], url: '/v1/account/encryption/currentness', handler: async () => currentness });
    app.route({ method: ['GET', 'POST'], url: '/v2/account/settings', handler: async () => settings });
    app.route({ method: ['GET', 'POST'], url: resolutionPath, handler: readQuotaSource });
    app.route({ method: ['GET', 'POST'], url: recordPath, handler: async () => record });
    app.post('/v2/pending/reset-starts/read', async () => ({ entries: [] }));
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async () => ({ ok: true }));
    cleanup = installAxiosFastifyAdapter({ app, origin });
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId, createdAt: 1, publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'),
      privateKey: encodeBase64(installation.secretKey, 'base64url') });

    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
      token: custodian.token, credentials: custodian, serverId: 'home', serverIdentityId, serverHttpBaseUrl: origin,
      externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
    }) });
    const run = async (ref: typeof source.ref, requestId: string) => {
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-agent-action', binding: {
        accountId: requester.accountId, custodianAccountId: custodian.accountId,
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        serverIdentityId, machineId: target.machineId, installationId, target, actionId, requestId, requestEnvelopeDigest: 'A'.repeat(43),
        sessionActionSource: { machineId: target.machineId, installationId },
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'requester-agent-turn', callerPermissionMode: null, requestId },
      } });
      const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, invocation,
        purpose: { kind: 'external_action' }, credentials: { token: requester.token }, ...installationRecipientFixture(installation), randomBytes });
      const prepared = await prepareInstalledRequesterAccountActionContext({
        authorization, purpose: { kind: 'external_action' }, machineId: target.machineId, serverId: 'home', serverHttpBaseUrl: origin,
        ownCredentials: custodian,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId }),
        createExecutor: () => executor,
      });
      if (!prepared) throw new Error('Agent requester custody was not admitted');
      try {
        return await prepared.executor.execute(actionId, { query: normalizeUsageQuery({}), selectedEvents: [{ account: ref, kind: 'reset', meterId: 'week' }] },
          { surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: caller.sessionId,
            serverId: 'home', serverIdentityId, actionRequestId: requestId, externalActionTarget: target,
            externalActionExecutionAuthorization: prepared.authorization, actionsSettings: prepared.actionsSettings });
      } finally { await prepared.dispose?.(); }
    };
    try {
      const result = await run(source.ref, 'own-quota');
      expect(result.ok, result.ok ? '' : result.errorCode).toBe(true);
      const file = UsageFileResultSchema.parse(result.ok ? result.result : undefined);
      expect(new TextDecoder().decode(decodeBase64(file.base64))).toContain('DTSTART:20261012T043000Z\r\n');
      const crossed = await run(crossedRef, 'crossed-quota');
      expect(crossed).toMatchObject({ ok: false, errorCode: 'ownership_unproven' });
      expect(crossed).not.toHaveProperty('result');
    } finally { await app.close(); }
  });

  it('asks for every key a grouped Project\'s usage may carry, from one census read (owner 11-08)', async () => {
    const app = fastify();
    const admitted: Array<ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>> = [];
    let censusReads = 0;
    let memberAnchor = 'project';
    // "member" joined "project" after its usage was stamped with its own id.
    const ref = (id: string, projectKey: string) => ({ id, serverId: 'home', machineId: `machine-${id}`, rootPath: '/repo', projectKey, createdAtMs: 1 });
    const row = (value: ReturnType<typeof ref>) => {
      const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
      return { key, revision: 1, content: { t: 'plain', v: { key, value } } };
    };
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
    app.post('/v1/account/project-rows/list', async () => {
      censusReads++;
      return { status: 'listed', coverage: 'complete',
        rows: [row(ref('project', 'project')), row(ref('member', memberAnchor))] };
    });
    registerAccountingRoutes(app, async request => {
      admitted.push(UsageAnalyticsQueryRequestSchema.parse(request.body));
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-project-scope.test' });
    const deps = createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage-project-scope.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    const query = normalizeUsageQuery({ projects: ['project'], includeComparison: false });
    const second = normalizeUsageQuery({ ...query, agents: ['codex'] });
    const execute = () => executor.execute('usage.query', { queries: [query, second] }, { surface: 'mcp', serverId: 'home' });
    const keys = () => admitted.splice(0).map(request => [...(request.filters?.projectKeys ?? [])].sort());
    expect((await execute()).ok).toBe(true);
    expect(censusReads).toBe(1);
    expect(keys()).toEqual([['member', 'project'], ['member', 'project']]);
    memberAnchor = 'other';
    expect((await execute()).ok).toBe(true);
    expect(censusReads).toBe(2);
    expect(keys()).toEqual([['project'], ['project']]);
    await app.close();
  });

  it('queries independent slices through the canonical batch Action without dropping filters', async () => {
    const app = fastify();
    const admitted: unknown[] = [];
    registerAccountingRoutes(app, async request => {
      expect(request.headers.authorization).toBe('Bearer owner-token');
      admitted.push(UsageAnalyticsQueryRequestSchema.parse(request.body));
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const deps = createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    const query = normalizeUsageQuery({ agents: ['b', 'a'], machines: ['machine'], projects: ['project'],
      sources: ['native'], session: ['s2', 's1'], costBasis: 'estimated', breakdown: ['machine'], includeInsights: true });
    const queries = [query, { ...query, agents: ['a', 'b', 'a'] }, { ...query, period: { startMs: 100, endMs: 200 } }];
    let output = '';
    // Credential storage, stdout, HTTP and the MCP SDK registrar are system boundaries.
    // CLI field compilation, tool catalogs, dispatch and the Action executor remain real.
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await handleActionsCommand(['invoke', 'usage.query', '--queries-json', JSON.stringify(queries), '--json'], {
      readCredentialsFn: async () => ({ token: 'owner-token', encryption: null }),
      createExecutorFn: params => createCliActionExecutorFromCredentials({ ...params,
        serverId: 'home', serverApiUrl: 'http://usage.test',
        actionsSettingsProvider: createActionSettingsProvider({ scopeKey: 'usage-test' }),
      }),
    });
    expect(process.exitCode).toBe(0);
    const cliResult = z.object({ ok: z.literal(true), data: UsageQueryBatchResultSchema }).parse(JSON.parse(output)).data;
    const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
    const bridge = createActionToolExecutorBridge({ executor, surface: 'mcp' });
    registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { handlers.set(name, handler); } }, {
      sessionId: '', surface: 'mcp', deps: { executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => { throw new Error('Usage read must not change a Session'); } },
    });
    const invokeQuery = handlers.get('action_execute');
    expect(invokeQuery).toBeDefined();
    const mcpOutput = z.object({ isError: z.literal(false), content: z.array(z.object({ type: z.literal('text'), text: z.string() })) })
      .parse(await invokeQuery?.({ actionId: 'usage.query', input: { queries } }));
    const mcpResult = UsageQueryBatchResultSchema.parse(JSON.parse(mcpOutput.content[0]!.text));
    for (const result of [cliResult, mcpResult]) {
      expect(result).toMatchObject({ results: expect.arrayContaining([
        expect.objectContaining({ accounting: expect.objectContaining(response), requestedQuery: expect.objectContaining({ agents: ['a', 'b'] }) }),
        expect.objectContaining({ accounting: expect.objectContaining(response), requestedQuery: expect.objectContaining({ period: { startMs: 100, endMs: 200 } }) }),
      ]) });
      expect(result.results.every(slice =>
        slice.sources.find(source => source.source === 'accounting')?.asOfMs === slice.accounting?.coverage?.range.endMs)).toBe(true);
    }
    expect(admitted).toHaveLength(6);
    expect(admitted).toEqual(expect.arrayContaining([expect.objectContaining({ costMode: 'estimated', breakdowns: ['machine'], includeInsights: true,
      filters: expect.objectContaining({ agentIds: ['a', 'b'], machineIds: ['machine'], projectKeys: ['project'], sources: ['native'], sessionIds: ['s1', 's2'] }) })]));
    await app.close();
  });
  it('refuses a retired credential and a different Home before private snapshot disclosure', async () => {
    const deps = createAccountServerActionDeps({ token: 'owner-token', serverId: 'home', serverHttpBaseUrl: 'http://usage.test',
      isCredentialCurrent: () => false });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    expect(await executor.execute('usage.query', { queries: [{}] }, { surface: 'mcp', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
    expect(await executor.execute('usage.query', { queries: [{}] }, { surface: 'cli', serverId: 'other' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  });
  it.each([false, true])('lets admitted Usage reads settle unless locally cancelled (cancelled: %s)', async cancelled => {
    const app = fastify();
    const controller = new AbortController();
    let current = true;
    registerAccountingRoutes(app, async () => {
      current = false;
      if (cancelled) controller.abort();
      return response;
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: 'owner-token',
      serverId: 'home', serverHttpBaseUrl: 'http://usage.test', isCredentialCurrent: () => current }) });
    const input = { queries: [{}] };
    const result = await executor.execute('usage.query', input, { surface: 'mcp', serverId: 'home', signal: controller.signal });
    if (cancelled) expect(result).toMatchObject({ ok: false, errorCode: 'cancelled' });
    else expect(result).toMatchObject({ ok: true, result: { results: [expect.objectContaining({ accounting: expect.any(Object) })] } });
    expect(await executor.execute('usage.query', input, { surface: 'mcp', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
    await app.close();
  });
  it('never substitutes the daemon bearer for an external invocation without its signed Home admission', async () => {
    const app = fastify();
    let disclosed = false;
    registerAccountingRoutes(app, async () => { disclosed = true; return response; });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const deps = createAccountServerActionDeps({ token: 'daemon-token-must-not-cross', serverId: 'home',
      serverHttpBaseUrl: 'http://usage.test' });
    expect(await deps.usageActions!.query({ queries: [normalizeUsageQuery({})] }, { surface: 'api',
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } }))
      .toMatchObject({ ok: false, errorCode: 'action_failed', effectAttempted: false,
        details: { authorizationRefusalReason: 'external_credential_without_authorization' } });
    expect(disclosed).toBe(false);
    await app.close();
  });
  it.each([1, 51])('signs the exact query effect and preserves an unmarked Home scope denial (%s slices)', async count => {
    const app = fastify();
    const signer = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-minted-invocation', binding: {
      serverIdentityId: 'home', accountId: 'account', principalId: 'principal', credentialId: 'credential',
      custodianAccountId: 'account', installationId: 'installation',
      grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', actionId: 'usage.query', requestId: 'request',
      requestEnvelopeDigest: 'A'.repeat(43), target,
    } });
    const path = '/v2/usage/query-batch';
    const observedPaths: string[] = [];
    app.post(path, async (request, reply) => {
      observedPaths.push(request.url);
      expect(request.headers.authorization).toBeUndefined();
      const framed = decodeExternalActionHttpBodyV1(request.body);
      expect(framed).not.toBeNull();
      const headers = framed!.headers;
      const body = framed!.body;
      expect(headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('usage.query');
      const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
        effectActionId: 'usage.query', target, installationId: 'installation', requestId: 'request', method: 'POST',
        path: request.url, body, publicKey: signer.publicKey, signature })).toBe(true);
      const { queries } = UsageAnalyticsQueryBatchRequestSchema.parse(body);
      expect(queries).toHaveLength(count);
      expect(queries.every(query => query.filters?.machineIds?.[0] === 'selected')).toBe(true);
      return reply.code(403).send({ error: 'credential_scope_denied' });
    });
    cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage.test' });
    const deps = createAccountServerActionDeps({ token: 'daemon-token-must-not-cross', serverId: 'home',
      serverIdentityId: 'home', serverHttpBaseUrl: 'http://usage.test', externalActionMachineRequestPrivateKey: signer.secretKey,
      externalActionMachineInstallationId: 'installation' });
    const query = normalizeUsageQuery({ machines: ['selected'], includeComparison: false });
    const result = UsageQueryBatchResultSchema.parse(await deps.usageActions!.query({ queries: Array.from({ length: count }, (_, index) => normalizeUsageQuery({ ...query, period: { startMs: index, endMs: index + 100 } })) }, { surface: 'api',
      externalActionTarget: target, externalActionExecutionAuthorization: authorization }));
    expect(observedPaths).toEqual([path]);
    expect(result.results).toHaveLength(count);
    for (const slice of result.results) {
      expect(slice).toMatchObject({
        requestedQuery: { machines: ['selected'] },
        sources: expect.arrayContaining([{ source: 'accounting', status: 'error', errorCode: 'credential_scope_denied' }]),
      });
      expect(slice.accounting).toBeUndefined();
    }
    await app.close();
  });

  it.each(['current', 'route-absent', 'refused'] as const)('shares Account admission and preserves exact signed quota on a %s Home', async home => {
    const app = fastify();
    const signer = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-minted-invocation', binding: {
      serverIdentityId: 'home', accountId: 'requester', principalId: 'principal', credentialId: 'credential',
      custodianAccountId: 'requester', installationId: 'installation', grant: API_TOKEN_FULL_GRANT_V1,
      machineId: 'machine', actionId: 'usage.query', requestId: 'request', requestEnvelopeDigest: 'A'.repeat(43), target,
    } });
    const accountIds = ['first', 'second'];
    const batchPath = '/v4/connect/qualified/provider-account-usage/day-summaries/read-batch';
    const reads = { currentness: 0, settings: 0, sources: 0, batch: 0 };
    app.addHook('preHandler', async request => {
      expect(request.headers.authorization).toBeUndefined();
      const framed = request.method === 'POST' ? decodeExternalActionHttpBodyV1(request.body) : null;
      const headers = framed?.headers ?? request.headers;
      const effect = headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
      const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      if (effect !== 'usage.query' && effect !== 'connectedServices.quota.get') throw new Error('Missing quota read effect');
      if (request.url.startsWith('/v4/connect/')) expect(effect).toBe('connectedServices.quota.get');
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
        effectActionId: effect, target, installationId: 'installation', requestId: 'request',
        method: request.url === batchPath ? 'POST' : 'GET',
        path: request.url, ...(request.url === batchPath ? { body: framed?.body } : {}), publicKey: signer.publicKey, signature })).toBe(true);
    });
    app.post('/v1/account/encryption/currentness', async () => {
      reads.currentness++;
      return createAccountEncryptionCurrentnessFixture();
    });
    app.post('/v2/account/settings', async () => {
      reads.settings++;
      return { content: { t: 'plain', v: {} }, version: 1 };
    });
    const refs = accountIds.map(accountId => ({ service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId }));
    app.post('/v1/account/profile', async () => ({ id: 'requester', connectedAccountsV4: refs.map(ref => ({
      ref,
      status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: '1', scopes: [],
    })), connectedAccountGroupsV4: [] }));
    app.post('/v4/connect/qualified/provider-account-usage/sources/resolve', async (_request, reply) => {
      reads.sources++;
      return reply.code(404).send({ error: 'provider_account_usage_source_not_found' });
    });
    app.post(batchPath, async (request, reply) => {
      reads.batch++;
      expect(decodeExternalActionHttpBodyV1(request.body)?.body).toEqual({ queries: refs.map(ref => ({
        source: { ref, bindingKind: 'account' }, includeCurrent: true,
      })) });
      if (home === 'route-absent') return reply.code(404).send({ error: 'Not found' });
      if (home === 'refused') return reply.code(403).send({ error: 'credential_scope_denied' });
      return reply.type('application/x-ndjson').send(refs.map((_, index) => JSON.stringify({
        index, kind: 'source', value: index === 0 ? null : { error: 'ownership_unproven' },
      })).join('\n'));
    });
    const serverHttpBaseUrl = 'http://signed-quota-usage.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const deps = createAccountServerActionDeps({ token: 'different-custodian-bearer', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl,
      externalActionMachineRequestPrivateKey: signer.secretKey, externalActionMachineInstallationId: 'installation' });
    try {
      const query = normalizeUsageQuery({ includeAccounting: false, includeComparison: false, includeQuota: true, includeQuotaHistory: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false });
      const result = await deps.usageActions!.query({ queries: [query] }, { surface: 'api', externalActionTarget: target,
        externalActionExecutionAuthorization: authorization });
      const { results } = UsageQueryBatchResultSchema.parse(result);
      expect(reads).toEqual({ currentness: 1, settings: 1, sources: home === 'route-absent' ? 2 : 0, batch: 1 });
      if (home !== 'route-absent') expect(results[0]?.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ errorCode: home === 'refused' ? 'credential_scope_denied' : 'ownership_unproven' }),
      ]));
    } finally {
      await app.close();
    }
  });

  it('reads selected shared quota through the Stdio requester’s Machine after Home qualifies the Session', async () => {
    const app = fastify();
    const sessionId = 'borrower-session';
    const selection = { resourceId: 'shared-muse', service: { pluginId: 'example.accounts', localId: 'muse' } };
    const windows = [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604800000, remainingPct: 98, resetsAt: null }];
    const machineReads: string[] = [];
    const origin = 'http://stdio-recipient-quota.test';
    const actors = ['borrower', 'foreign'] as const;
    registerAccountingRoutes(app, async () => response);
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/account/profile', async request => ({
      id: request.headers.authorization === 'Bearer borrower' ? 'borrower' : 'foreign',
      connectedAccountsV4: [], connectedAccountGroupsV4: [],
    }));
    app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, async (request, reply) => {
      expect(actors.map(actor => `Bearer ${actor}`)).toContain(request.headers.authorization);
      expect(request.body).toEqual({ queries: [{ teamQuotaForSession: { sessionId } }] });
      const qualified = request.headers.authorization === 'Bearer borrower'
        ? { selection, value: { ok: false, reasonCode: 'machine_required' } }
        : { value: { ok: false, reasonCode: 'resource_forbidden' } };
      return reply.type('application/x-ndjson').send(JSON.stringify({
        index: 0, kind: 'team_quota_for_session', ...qualified,
      }) + '\n');
    });
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const query = normalizeUsageQuery({ session: [sessionId], includeAccounting: false, includeComparison: false,
      includeQuota: true, includeQuotaHistory: false, includeSessionEvidence: false,
      includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false });
    const read = async (actor: typeof actors[number]) => {
      const deps = createAccountServerActionDeps({
        token: actor, credentials: { token: actor, encryption: null }, serverId: 'home', serverHttpBaseUrl: origin,
        readTeamCredentialQuotaOnMachine: async (request: Readonly<{ resourceId: string; sessionId?: string }>) => {
          expect(request).toMatchObject({ resourceId: selection.resourceId, sessionId });
          machineReads.push(actor);
          return { ok: true as const, windows };
        },
      });
      return UsageQueryBatchResultSchema.parse(await deps.usageActions!.query({ queries: [query] }, { surface: 'mcp' })).results[0];
    };
    try {
      const [recipient, foreign] = await Promise.all(actors.map(read));
      expect(foreign?.sharedQuota).toBeUndefined();
      expect(foreign?.sources).toContainEqual({ source: 'quota', status: 'error', errorCode: 'resource_forbidden' });
      expect(recipient).toMatchObject({ sharedQuota: [{ ...selection, windows }],
        sources: expect.arrayContaining([{ source: 'quota', status: 'available' }]) });
      expect(machineReads).toEqual(['borrower']);
    } finally { await app.close(); }
  });

  it('projects a signed recipient’s broker quota without substituting the installed Account', async () => {
    const app = fastify();
    const signer = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const sessionId = 'borrower-session';
    const selection = { resourceId: 'shared-muse', service: { pluginId: 'example.accounts', localId: 'muse' } };
    const windows = [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604800000, remainingPct: 98, resetsAt: null },
      { meterId: 'rolling', label: 'Rolling 5h', windowDurationMs: 18000000, remainingPct: 100, resetsAt: null }];
    const grants = ['borrower', 'foreign'].map(accountId => ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: `home-minted-${accountId}`, binding: { serverIdentityId: 'home', accountId, principalId: accountId,
        credentialId: 'credential', custodianAccountId: 'installed-custodian', installationId: 'installation',
        grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', actionId: USAGE_QUERY_ACTION_ID_V1, requestId: 'request',
        requestEnvelopeDigest: 'A'.repeat(43), target },
    }));
    const releaseAccounting = createDeferred();
    const accountingActors: string[] = [];
    app.post('/v2/usage/query-batch', async request => {
      const framed = decodeExternalActionHttpBodyV1(request.body);
      const actor = grants.find(candidate => candidate.token === framed?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
      if (!actor) throw new Error('Expected the requester’s signed Accounting read');
      expect(request.headers.authorization).toBeUndefined();
      const signature = framed?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({
        authorizationToken: actor.token, effectActionId: USAGE_QUERY_ACTION_ID_V1, target,
        installationId: 'installation', requestId: 'request', method: 'POST', path: request.url,
        body: framed?.body, publicKey: signer.publicKey, signature,
      })).toBe(true);
      const { queries } = UsageAnalyticsQueryBatchRequestSchema.parse(framed?.body);
      accountingActors.push(actor.binding.accountId);
      await releaseAccounting.promise;
      return { v: 1, results: queries.map(query => ({ query, value: response })) };
    });
    app.post('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.post('/v1/account/profile', async request => {
      const signed = decodeExternalActionHttpBodyV1(request.body)?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
      const accountId = grants.find(candidate => candidate.token === signed)?.binding.accountId ?? 'installed-custodian';
      return { id: accountId, connectedAccountsV4: [], connectedAccountGroupsV4: [] };
    });
    const brokerActors: string[] = [];
    app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, async (request, reply) => {
      expect(request.headers.authorization).toBeUndefined();
      const framed = decodeExternalActionHttpBodyV1(request.body);
      const authorization = grants.find(candidate => candidate.token === framed?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
      expect(authorization).toBeDefined();
      expect(framed?.body).toEqual({ queries: [{ teamQuotaForSession: { sessionId, initiatorMachineId: 'machine' } }] });
      const effectActionId = framed?.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
      expect(effectActionId).toBe(CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1);
      const signature = framed?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({ authorizationToken: authorization!.token,
        effectActionId: CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, target, installationId: 'installation', requestId: 'request', method: 'POST',
        path: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, body: framed?.body, publicKey: signer.publicKey, signature })).toBe(true);
      const actor = authorization!.binding.accountId;
      brokerActors.push(actor);
      const value = actor === 'borrower'
        ? { selection, value: { ok: true, routes: [], plainWindows: windows.map(window => ({ ...window, observations: 1 })) } }
        : { value: { ok: false, reasonCode: 'resource_forbidden' } };
      return reply.type('application/x-ndjson').send(JSON.stringify({ index: 0, kind: 'team_quota_for_session', ...value }) + '\n');
    });
    const serverHttpBaseUrl = 'http://signed-team-usage.test';
    cleanup = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const deps = createAccountServerActionDeps({ token: 'lender-bearer-must-not-cross', serverId: 'home', serverIdentityId: 'home',
      serverHttpBaseUrl, externalActionMachineRequestPrivateKey: signer.secretKey, externalActionMachineInstallationId: 'installation' });
    const query = normalizeUsageQuery({ session: [sessionId], includeAccounting: true, includeComparison: false, includeQuotaHistory: false,
      includeSessionEvidence: false, includeWorkEvidence: false, includeCoach: false });
    const reading = Promise.all(grants.map(async authorization => UsageQueryBatchResultSchema.parse(
      await deps.usageActions!.query({ queries: [query] }, { surface: 'api', externalActionTarget: target,
        externalActionExecutionAuthorization: authorization }),
    ).results[0]));
    try {
      let overlap = false;
      try {
        overlap = await vi.waitFor(() => {
          expect([...accountingActors].sort()).toEqual(['borrower', 'foreign']);
          expect([...brokerActors].sort()).toEqual(['borrower', 'foreign']);
        }).then(() => true, () => false);
      } finally { releaseAccounting.resolve(); }
      expect.soft(overlap, 'Both signed broker reads should start while Accounting is held').toBe(true);
      const [recipient, foreign] = await reading;
      expect(accountingActors.sort()).toEqual(['borrower', 'foreign']);
      expect(brokerActors.sort()).toEqual(['borrower', 'foreign']);
      expect(recipient).toMatchObject({ sharedQuota: [{ ...selection, windows }], sources: expect.arrayContaining([{ source: 'quota', status: 'available' }]) });
      expect(recipient?.quota).toBeUndefined();
      expect(foreign?.sharedQuota).toBeUndefined();
      expect(foreign?.sources).toContainEqual({ source: 'quota', status: 'error', errorCode: 'resource_forbidden' });
    } finally { releaseAccounting.resolve(); await reading; await app.close(); }
  });

  it('starts account settings fetch in parallel with encryption currentness during usage.query', async () => {
    const app = fastify();
    const credentials = { token: 'token', encryption: null };
    registerAccountingRoutes(app, async () => response);
    const currentnessArrived = Promise.withResolvers<void>();
    const releaseCurrentness = Promise.withResolvers<void>();
    let settingsStartedBeforeCurrentnessSettled = false;
    let currentnessSettled = false;
    let currentnessRequests = 0;
    let settingsRequests = 0;
    app.get('/v1/account/encryption/currentness', async () => {
      currentnessRequests += 1;
      currentnessArrived.resolve();
      await releaseCurrentness.promise;
      currentnessSettled = true;
      return { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    });
    app.get('/v2/account/settings', async () => {
      settingsRequests += 1;
      if (!currentnessSettled) settingsStartedBeforeCurrentnessSettled = true;
      return { content: { t: 'plain', v: {} }, version: 1 };
    });
    const origin = 'http://usage-parallel-settings.test';
    cleanup = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({
        token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: origin,
      }),
    });
    const query = normalizeUsageQuery({
      period: { startMs: 100, endMs: 200 }, includeQuota: false, includeQuotaHistory: false,
      includeComparison: false, includeSessionEvidence: false, includeWorkEvidence: false,
    });
    try {
      const pending = executor.execute('usage.query', { queries: [query] }, { surface: 'cli', serverId: 'home' });
      await currentnessArrived.promise;
      // Allow scheduled parallel fetches to dispatch before releasing currentness.
      await new Promise(resolve => setTimeout(resolve, 25));
      releaseCurrentness.resolve();
      const result = await pending;
      expect(result.ok).toBe(true);
      expect(currentnessRequests).toBe(1);
      expect(settingsRequests).toBe(1);
      expect(settingsStartedBeforeCurrentnessSettled).toBe(true);
    } finally {
      releaseCurrentness.resolve();
      await app.close();
    }
  });
});
