import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  createActionExecutor,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import {
  AccountNoticeArtifactBodyV1Schema,
  AccountNoticeArtifactHeaderV1Schema,
} from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createAccountArtifactStore, encodeAccountArtifactListCursor } from '@/api/artifacts/accountArtifactStore';
import { listAutomationAttentionRuns } from '@/api/automations';
import {
  artifactKindListResponse,
  artifactReadResponse,
} from '@/testkit/http/artifactHome';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createSessionReadBatchResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { AxiosRequestConfig } from 'axios';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { AutomationRunCauseSchema, type AutomationRunCause } from '@happier-dev/protocol/automations/automationRunCause';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readAdmittedWorkflowRunVisibleTeamIdV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';

import { createCliInboxReadAction } from './inboxActions';

// The Home HTTP transport is the only substituted boundary; the real store, codec and selection run beneath it.
const { mockGet, mockPost, currentnessHome } = vi.hoisted(() => ({
  currentnessHome: vi.fn(),
  mockGet: vi.fn(),
  mockPost: vi.fn(),
}));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: Object.assign(actual.default.create(), actual.default, {
      get: mockGet,
      post: mockPost,
    }),
  };
});
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(), currentnessHome);
});
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: {
      ...actual.configuration,
      apiServerUrl: 'http://127.0.0.1:24599',
    },
  };
});

type Row = Readonly<
  Record<string, unknown> & {
    id: string;
    kind: string;
    kindHint: string;
    updatedAt: number;
  }
>;

function plainRow(
  id: string,
  kindHint: string,
  updatedAt: number,
  header: unknown,
  body?: unknown,
): Row {
  return {
    id,
    kind: 'other',
    kindHint,
    header: encodePlainArtifactStoredContent(header),
    ...(body === undefined
      ? {}
      : { body: encodePlainArtifactStoredContent(body), bodyVersion: 1 }),
    headerVersion: 1,
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    seq: 1,
    createdAt: updatedAt,
    updatedAt,
    ownerAccountId: 'owner',
    access: 'owner',
    encryptionMode: 'plain',
    publicAudience: 'none',
  };
}

function noticeRow(
  id: string,
  updatedAt: number,
  status: 'open' | 'dismissed',
) {
  const content = AccountNoticeArtifactBodyV1Schema.parse({
    v: 1,
    source: { kind: 'plugin', pluginId: 'qa.notice', itemId: id },
    type: 'update',
    resolved: status !== 'open',
    body: id,
  });
  return plainRow(
    id,
    'account_notice.v1',
    updatedAt,
    AccountNoticeArtifactHeaderV1Schema.parse({
      ...content,
      kind: 'account_notice.v1',
      status,
      title: id,
    }),
    { body: JSON.stringify(content) },
  );
}

/**
 * Home list semantics for the selectors the CLI sends: `kinds` is the server's indexed exact-kind
 * selection (artifactAccessService `kind IN (...)`), `kind` the coarse class; keyset pages of `limit`.
 */
function serveHome(rows: readonly Row[]) {
  const census = {
    listRequests: 0,
    headerRowsDelivered: 0,
    bodyRowsDelivered: 0,
  };
  const ordered = [...rows].sort(
    (left, right) =>
      right.updatedAt - left.updatedAt || right.id.localeCompare(left.id),
  );
  mockGet.mockImplementation(async (rawUrl: string) => {
    const url = new URL(rawUrl);
    if (url.pathname === '/v1/features')
      return { status: 200, data: FeaturesResponseSchema.parse({}) };
    if (url.pathname === '/v1/account/encryption')
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    expect(url.pathname).toBe('/v1/artifacts');
    census.listRequests += 1;
    const kinds = url.searchParams.has('kinds')
      ? new Set(JSON.parse(url.searchParams.get('kinds')!) as string[])
      : null;
    const coarse = url.searchParams.get('kind');
    const unclassified = url.searchParams.has('unclassified');
    const candidates = unclassified
      ? []
      : ordered.filter(
          (row) =>
            (!kinds || kinds.has(row.kindHint)) &&
            (!coarse || row.kind === coarse),
        );
    const cursor = url.searchParams.get('cursor');
    const index = cursor
      ? candidates.findIndex(
          (row) =>
            encodeAccountArtifactListCursor({ artifactId: row.id, updatedAt: row.updatedAt }) === cursor,
        )
      : -1;
    if (cursor && index < 0) return { status: 400, data: { error: 'invalid_cursor' } };
    const start = index + 1;
    const page = candidates
      .slice(
        start,
        start + Number(url.searchParams.get('limit') ?? candidates.length),
      )
      .map(({ body: _body, bodyVersion: _bodyVersion, ...header }) => header);
    census.headerRowsDelivered += page.length;
    return { status: 200, data: artifactKindListResponse(page) };
  });
  mockPost.mockImplementation(async (rawUrl: string, input: unknown) => {
    expect(new URL(rawUrl).pathname).toBe('/v1/artifacts/read');
    const response = artifactReadResponse(
      input,
      (id) => rows.find((row) => row.id === id) ?? null,
    );
    census.bodyRowsDelivered += (
      response.data as { items: unknown[] }
    ).items.length;
    return response;
  });
  return census;
}

async function readInboxOver(rows: readonly Row[]) {
  const census = serveHome(rows);
  const store = createAccountArtifactStore({
    credentials: { token: 'token', encryption: null },
    getAccountEncryptionMode: async () => 'plain',
  });
  const inbox = await createCliInboxReadAction({
    store,
    accountId: 'owner',
    serverId: 'home',
  })({
    actionId: 'inbox.get',
    input: {},
    context: { surface: 'cli', expectedAccountId: 'owner' },
  });
  return { inbox, census };
}

const automationRunId = '99999999-9999-4999-8999-999999999999';
const workflowAuthorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } as const;

function decisionWorkflowContext(
  visibleTeamId = readAdmittedWorkflowRunVisibleTeamIdV1('plain', {}, { visibleTeamId: null }),
  automationCause: AutomationRunCause = { kind: 'manual', invokedAt: 1 },
) {
  const workflow = buildWorkflowActionContext({
    runId: automationRunId, automationId: 'morning-brief', automationCause,
    visibleTeamId, authorization: workflowAuthorization,
  });
  return { ...workflow, defaultSessionId: null, serverId: 'home', runtimeAccountId: 'owner' } as const;
}

describe('createCliInboxReadAction inbox.get read cost', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    currentnessHome.mockReset();
    resetServerFeaturesClientForTests();
  });

  it('returns the scoped attention occurrence without opening an Inbox or any Artifacts', async () => {
    const run = { id: 'skipped-occurrence', automationId: 'automation-1', revision: 1,
      triggerId: null, triggerRetired: false, state: 'skipped', cause: { kind: 'manual', invokedAt: 1 },
      dueAt: 1, claimedAt: null, startedAt: null, finishedAt: 1, claimedByMachineId: null, leaseExpiresAt: null,
      attempt: 0, errorCode: 'start_unavailable', producedSessionId: null, executionDispatchState: null,
      executionAttempt: 0, replyHandoffState: 'none', replyHandoffAttempt: 0, replyHandoffDueAt: null,
      createdAt: 1, updatedAt: 1 };
    mockGet.mockImplementation(async (rawUrl: string) => {
      const url = new URL(rawUrl);
      expect(url.pathname).toBe('/v3/automations/runs');
      expect(Object.fromEntries(url.searchParams)).toEqual({ attention: 'required', cursor: 'later' });
      return { status: 200, data: { runs: [run], nextCursor: null } };
    });
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const read = createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home',
      readAutomationAttention: query => listAutomationAttentionRuns({ ...query, token: 'token' }) });
    const request = { actionId: 'inbox.get', input: { projection: 'automation_attention', cursor: 'later' } } as const;
    await expect(read({ ...request, context: { surface: 'cli', expectedAccountId: 'foreign' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
    expect(mockGet).not.toHaveBeenCalled();
    await expect(read({ ...request, context: { surface: 'cli', expectedAccountId: 'owner' } }))
      .resolves.toEqual({ status: 'automation_attention', runs: [run], nextCursor: null });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each([2, 20])('reads %s chosen leads and omits the answer to a shared older secret question', async (count) => {
    const ids = ['project-a-lead', 'project-b-bot', ...Array.from({ length: count - 2 }, (_, index) => `lead-${index}`)];
    const credentials = { token: 'requester-token', encryption: null };
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    const read = createCliInboxReadAction({ store, credentials, accountId: 'owner', serverId: 'home' });
    const legacyQuestion = {
      tool: 'AskUserQuestion', kind: 'user_action', status: 'approved', createdAt: 11, turnId: 'turn-answered', completedAt: 12,
      arguments: { questions: [
        { question: 'Choose a release', options: [{ label: 'Ship the stable release', description: '' }] },
        { question: 'Passphrase', options: [], isSecret: true },
      ] },
      answers: { 'Choose a release': 'Ship the stable release', Passphrase: 'private-passphrase' },
      answeredBy: { kind: 'person', accountId: 'actual-responder' },
    };
    const publicApproval = { tool: 'Bash', status: 'denied', createdAt: 10, completedAt: 15 };
    currentnessHome.mockImplementation((_url: string, config?: AxiosRequestConfig) => {
      expect(config?.headers?.Authorization).toBe('Bearer requester-token');
      return { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    });
    const sessions = ids.map(sessionId => {
      const shared = sessionId === 'project-b-bot';
      const agentState = sessionId === 'project-a-lead' ? {
        requests: { waiting: { tool: 'Bash', arguments: {}, createdAt: 17 } },
        completedRequests: {
          answered: legacyQuestion,
          confirmed: { tool: 'Bash', status: 'approved', createdAt: 12, completedAt: 13,
            permissionDecisionActorV1: { kind: 'accountUser', accountId: 'native-reviewer', relationship: 'sharedApprover' } },
        },
      } : null;
      return createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'plain',
        share: shared ? { accessLevel: 'view', canApprovePermissions: false } : null,
        ...(shared ? { metadataLayoutVersion: 1 } : {}),
        metadata: JSON.stringify(shared ? { ...projectSessionSharedMetadataV1({ metadata: {},
          agentState: { completedRequests: { 'public-approval': publicApproval, 'shared-older-question': legacyQuestion } } }),
          ownerMetadata: { completedRequests: { 'private-approval': legacyQuestion } } } : {}),
        projectKey: shared ? 'project-b' : 'project-a',
        agentState: agentState && JSON.stringify(agentState), agentStateVersion: 1,
      });
    });
    const requestedIds = [...ids, 'private-other-account'];
    const readResponse = createSessionReadBatchResponseFixture({
      request: { sessionIds: requestedIds, includeTurns: true, accessProjectionVersion: 1 }, sessions,
      turns: new Map(ids.map(sessionId => [sessionId, { status: 200, body: { v: 1, sessionId, updatedAt: 17, turns: [] } }])),
      failures: new Map([['private-other-account', { status: 404, body: { error: 'not_found' } }]]),
    });
    mockPost.mockImplementation(async (rawUrl: string, input: { sessionIds: string[] }, config) => {
      expect(new URL(rawUrl).pathname).toBe('/v2/sessions/read-batch');
      expect(input.sessionIds).toEqual(requestedIds);
      expect(config.headers.Authorization).toBe('Bearer requester-token');
      return { status: 200, data: readResponse };
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), appShellAction: read,
      clientActionExecute: async () => { throw new Error('Inbox must work without the App'); },
    });
    const input = { projection: 'decisions', sources: requestedIds };
    const context = count === 2 ? decisionWorkflowContext() : {
      ...decisionWorkflowContext(readAdmittedWorkflowRunVisibleTeamIdV1('e2ee', {}, { visibleTeamId: null }),
        AutomationRunCauseSchema.parse({
          kind: 'trigger', triggerKind: 'schedule', triggerId: 'daily-schedule', triggerRevision: 1,
          occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 },
        })),
      externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'verified-by-receiving-host', binding: {
          actionId: 'workflow.run.start', requestId: 'start-automation', accountId: 'owner', custodianAccountId: 'owner',
          authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'home',
          machineId: 'machine', installationId: 'installation', target: { kind: 'machine', machineId: 'machine' },
          requestEnvelopeDigest: 'a'.repeat(43),
        },
      }),
    };
    const outcome = await executor.execute('inbox.get', input, context);
    expect(outcome).toMatchObject({ ok: true, result: { status: 'decisions', sources: [
      { sessionId: 'project-a-lead', status: 'read', rows: [
        { sessionId: 'project-a-lead', requestId: 'waiting', at: 17, requestCreatedAt: 17, status: 'pending', kind: 'approval' },
        { sessionId: 'project-a-lead', requestId: 'confirmed', at: 13, requestCreatedAt: 12, status: 'approved', kind: 'approval',
          answeredBy: { kind: 'accountUser', accountId: 'native-reviewer', relationship: 'sharedApprover' } },
        { sessionId: 'project-a-lead', requestId: 'answered', at: 12, requestCreatedAt: 11, turnId: 'turn-answered', status: 'approved', kind: 'question', answer: 'Ship the stable release', answeredBy: { kind: 'person', accountId: 'actual-responder' } },
      ] },
      { sessionId: 'project-b-bot', status: 'partial', reason: 'shared_projection', rows: [
        { sessionId: 'project-b-bot', requestId: 'public-approval', at: 15, status: 'denied' },
        { sessionId: 'project-b-bot', requestId: 'shared-older-question', at: 12, status: 'approved', kind: 'question' },
      ] },
      ...ids.slice(2).map(sessionId => ({ sessionId, status: 'read', rows: [] })),
      { sessionId: 'private-other-account', status: 'unavailable', reason: 'not_found', rows: [] },
    ] } });
    if (!outcome.ok) throw new Error('Inbox decisions failed');
    const shared = AppShellActionOutputSchemas['inbox.get'].parse(outcome.result);
    expect(shared.status).toBe('decisions');
    if (shared.status === 'decisions') {
      expect(shared.sources.find(source => source.sessionId === 'project-b-bot')?.rows.map(row => row.answer)).toEqual([
        undefined, undefined,
      ]);
    }
    expect(JSON.stringify(outcome)).not.toContain('private-passphrase');
    expect(JSON.stringify(outcome)).not.toContain('private-approval');
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(currentnessHome).toHaveBeenCalledTimes(1);
  });

  it.each([
    { caller: 'a Session agent', context: () => ({ ...decisionWorkflowContext(), defaultSessionId: 'project-a-lead',
      actionCaller: { kind: 'session' as const, sessionId: 'project-a-lead', starterDepth: 0, turnDepth: 0 } }),
      code: 'forbidden' },
    { caller: 'a Workflow of another Account', context: () => ({ ...decisionWorkflowContext(),
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
        requestRef: 'team-message', requester: { serverId: 'home', accountId: 'other-person' },
        persona: { serverId: 'home', sessionId: 'another-bot' }, origin: null,
      }) }), code: 'permission_denied' },
    { caller: 'a Team Automation', context: () => decisionWorkflowContext('team-1'), code: 'forbidden' },
    { caller: 'an encrypted Team Automation without the Team in its sealed content',
      context: () => decisionWorkflowContext(readAdmittedWorkflowRunVisibleTeamIdV1('e2ee', {}, { visibleTeamId: 'team-1' })),
      code: 'forbidden' },
    { caller: 'an encrypted Team Automation with the Team in its sealed content only',
      context: () => decisionWorkflowContext(readAdmittedWorkflowRunVisibleTeamIdV1('e2ee', { visibleTeamId: 'team-1' }, { visibleTeamId: null })),
      code: 'forbidden' },
    { caller: 'a Session-bound Account Automation', context: () => ({ ...decisionWorkflowContext(), defaultSessionId: 'project-a-lead' }),
      code: 'forbidden' },
    { caller: 'a person-started Team Workflow', context: () => ({
      ...buildWorkflowActionContext({
        runId: automationRunId, authorization: workflowAuthorization, visibleTeamId: 'team-1',
        origin: { kind: 'direct', actionPolicy: { surface: 'ui', authority: 'present_user' },
          authenticatedStarterV1: { requestRef: 'team-run-press', requester: { serverId: 'home', accountId: 'owner' } } },
      }),
      defaultSessionId: null, serverId: 'home', runtimeAccountId: 'owner',
    }), code: 'forbidden', refuseHelpers: true },
    { caller: 'an Agent-started Workflow the owner approved', context: () => ({
      ...buildWorkflowActionContext({
        runId: automationRunId, authorization: workflowAuthorization, visibleTeamId: null,
        origin: { kind: 'direct', actionPolicy: { surface: 'agent', authority: 'account_automation' },
          startApprovedBy: { accountId: 'owner' } },
      }),
      defaultSessionId: null, serverId: 'home', runtimeAccountId: 'owner',
    }), code: 'forbidden', refuseHelpers: true },
  ])('refuses $caller before reading the requested Sessions', async ({ context, code, refuseHelpers }) => {
    const credentials = { token: 'requester-token', encryption: null };
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      appShellAction: createCliInboxReadAction({ store: createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' }), credentials,
        accountId: 'owner', serverId: 'home' }),
      clientActionExecute: async () => { throw new Error('Inbox must work without the App'); },
    });
    const input = { projection: 'decisions', sources: ['project-a-lead', 'project-b-bot'] };
    const caller = context();
    await expect(executor.execute('inbox.get', input, caller)).resolves.toMatchObject({ ok: false, errorCode: code });
    if (refuseHelpers) {
      await expect(executor.execute('session.list', { underSessionId: 'project-a-lead', view: 'awareness' }, caller))
        .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    }
    expect(mockPost).not.toHaveBeenCalled();
    expect(currentnessHome).not.toHaveBeenCalled();
  });

  it("reads notice headers and bodies in proportion to notices, not to the Account's other Artifacts", async () => {
    const notices = [
      noticeRow('notice-open-1', 9_000_003, 'open'),
      noticeRow('notice-open-2', 9_000_002, 'open'),
      noticeRow('notice-dismissed', 9_000_001, 'dismissed'),
    ];
    // Account A (5e3a0581, 2026-11-15) holds ~70k coarse "other" Artifacts beside its notices: scale-shaped here as
    // 1 vs 3 full 500-row transport pages of unrelated Artifacts.
    const unrelated = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        plainRow(
          `workflow-${index}`,
          'workflow-definition.v1',
          1_000_000 - index,
          { kind: 'workflow-definition.v1', title: `w${index}` },
        ),
      );
    const small = await readInboxOver([...notices, ...unrelated(500)]);
    const large = await readInboxOver([...notices, ...unrelated(1_500)]);

    for (const { inbox } of [small, large]) {
      expect(inbox).toMatchObject({
        accountNoticeIds: ['notice-open-1', 'notice-open-2'],
        coverage: {
          sources: expect.arrayContaining([
            { source: 'notices', status: 'complete' },
          ]),
        },
        refreshFailed: false,
      });
    }
    // Cost contract: one indexed list request and only notice rows cross the wire, at any inventory size.
    expect(large.census).toEqual(small.census);
    expect(large.census).toEqual({
      listRequests: 1,
      headerRowsDelivered: notices.length,
      bodyRowsDelivered: notices.length,
    });
  });
});
