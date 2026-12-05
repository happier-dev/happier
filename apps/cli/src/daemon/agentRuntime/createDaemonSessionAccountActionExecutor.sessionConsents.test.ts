import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import type { ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
  normalizeActionsSettingsV1,
  type ActionsSettingsV1,
} from '@happier-dev/protocol/actions/actionSettings';
import {
  ArtifactJsonCreateHttpInputV1Schema,
  artifactIdScopeMatchesAccountV1,
} from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import {
  buildSessionApprovalConsentsHeaderV1,
  SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';

import { createHappierActionIngressExecutor } from '@/agent/permissions/happierActionPermission';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { createDaemonSessionAccountActionExecutor } from './createDaemonSessionAccountActionExecutor';

type Operation = Extract<
  AgentRuntimeDaemonServiceRequestV1['operation'],
  { kind: 'action.execute' }
>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const serverHttpBaseUrl = 'https://session-consents-forwarded.test';
const sessionId = 'forwarded-session';
const pendingSend = 'session.pending.sendNow';
const teamGuestId = 'team-guest';

function credentialsFor(accountId: string, salt: string) {
  return {
    token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, salt })).toString('base64url')}.signature`,
    encryption: null,
  };
}

function accountFromBearer(authorization: unknown) {
  return typeof authorization === 'string'
    ? readAccountIdFromToken(authorization.replace(/^Bearer /, ''))
    : null;
}
const heldInput = {
  sessionId: 'distinct-team-session',
  localId: 'held-input',
  deliveryIntent: 'deliver_and_resume',
};
const accountAskFirst = normalizeActionsSettingsV1({
  v: 1,
  actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } },
});
const contribution = { pluginId: 'com.acme.consents', localId: 'inspect' } as const;
const descriptor: ActionDefinitionV1 = {
  kindVersion: 1, id: 'com.acme.consents/actions/inspect', title: 'Inspect', description: 'Inspect the resource',
  safety: 'safe', sideEffectClass: 'read', executionPlacement: 'account', placements: [], slash: null, bindings: null, examples: null,
  surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true, api: false, plugin: true },
  inputHints: { fields: [] },
  inputSchema: { type: 'object' },
};

/** In-memory HTTP Home for Session consent and Account-private approval artifacts. */
function serveSession(
  record: Readonly<{
    boundSessionId: string;
    mode: 'allowed' | 'ask_first';
    actionId?: typeof pendingSend;
  }>,
) {
  const stored = () => ({
    id: 'consents-1',
    ownerAccountId: record.actionId ? teamGuestId : 'owner',
    access: 'owner',
    encryptionMode: 'plain',
    publicAudience: 'none',
    kind: 'other',
    kindHint: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
    header: encodePlainArtifactStoredContent(
      buildSessionApprovalConsentsHeaderV1(record.boundSessionId),
    ),
    body: encodePlainArtifactStoredContent({
      body: JSON.stringify({
        v: 1,
        kind: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1,
        sessionId: record.boundSessionId,
        rows: [
          { actionId: record.actionId ?? 'machines.list', audience: 'agent', mode: record.mode },
        ],
      }),
    }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const consent = stored();
  const { kind: _consentKind, kindHint: _consentKindHint, ...storedArtifact } = consent;
  const approvalArtifacts = new Map<string, typeof storedArtifact>();
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    if (url.pathname === `/v2/sessions/${sessionId}`)
      return {
        status: 200,
        data: {
          session: createSessionRecordFixture({
            id: sessionId,
            share: null,
            ...(record.actionId ? { primaryTeamId: 'team' } : {}),
          }),
        },
      };
    if (url.pathname === '/v1/account/encryption/currentness')
      return {
        status: 200,
        data: {
          mode: 'plain',
          version: 1,
          settingsVersion: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        },
      };
    if (url.pathname === '/v1/account/encryption')
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === '/v1/artifacts') {
      // The server's approvalSessionIds index returns only the queried Session's record.
      const queried = JSON.parse(
        url.searchParams.get('approvalSessionIds') ?? '[]',
      ) as string[];
      const accountId = accountFromBearer(config?.headers?.Authorization);
      const visible = [
        ...(queried.includes(record.boundSessionId) ? [consent] : []),
        ...approvalArtifacts.values(),
      ].filter(row => row.ownerAccountId === accountId);
      return {
        status: 200,
        data: artifactListResponse(String(input), visible.map(({ body: _body, ...header }) => header)),
      };
    }
    const artifactId = url.pathname.match(/^\/v1\/artifacts\/([^/]+)$/)?.[1];
    if (artifactId) {
      const row = approvalArtifacts.get(artifactId);
      return row?.ownerAccountId === accountFromBearer(config?.headers?.Authorization)
        ? { status: 200, data: row }
        : { status: 404, data: { error: 'artifact_not_found' } };
    }
    throw new Error(`Unexpected forwarded consent GET ${url.pathname}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (input, body, config) => {
    const path = new URL(String(input)).pathname;
    const ownerAccountId = accountFromBearer(config?.headers?.Authorization);
    if (path === '/v1/artifacts/read') {
      return artifactReadResponse(body, artifactId => {
        const row = artifactId === consent.id ? consent : approvalArtifacts.get(artifactId);
        return row?.ownerAccountId === ownerAccountId ? row : null;
      });
    }
    if (path === '/v1/artifacts' && ownerAccountId) {
      const request = ArtifactJsonCreateHttpInputV1Schema.parse(body);
      if (!artifactIdScopeMatchesAccountV1({ artifactId: request.id, accountId: ownerAccountId, idScope: request.idScope })) {
        return { status: 400, data: { error: 'invalid_artifact_scope' } };
      }
      const row = {
        ...storedArtifact,
        id: request.id,
        ownerAccountId,
        header: request.header,
        body: request.body,
        dataEncryptionKey: request.dataEncryptionKey,
      };
      approvalArtifacts.set(row.id, row);
      return { status: 200, data: row };
    }
    throw new Error(`Unexpected forwarded consent POST ${path}`);
  });
}

/**
 * The daemon's Account-Action executor, as the Session runner reaches it for an account-placed
 * Action: its credentialed executor is not Session-bound (`cli-global`), the same as the
 * production factory, and the Session comes only from the daemon's verified caller witness.
 */
async function forwardSessionAction(
  settings: ActionsSettingsV1,
  tokenSalt: string,
  action: 'machines.list' | 'action.invoke' | typeof pendingSend = 'machines.list',
  permissionMode: 'default' | 'read-only' = 'default',
) {
  const credentials = credentialsFor(action === pendingSend ? teamGuestId : 'owner', tokenSalt);
  const approvals: unknown[] = [];
  let listed = 0;
  const deliveries: unknown[] = [];
  const execute = createDaemonSessionAccountActionExecutor({
    serverId: 'consent-home',
    serverHttpBaseUrl,
    token: credentials.token,
    credentials,
    machineId: 'consent-machine',
    createExecutor: () => {
      const operationContext = action === 'action.invoke' ? createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl, isCurrent: async () => true,
        snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
          settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) },
      }) : undefined;
      const cliDeps = createCliActionDeps({
        token: credentials.token,
        credentials,
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
        serverHttpBaseUrl,
        ...(operationContext ? { savedSecretOperationContext: operationContext } : {}),
      });
      const executor = createActionExecutor({
        readActionsSettings: () => settings,
        readSessionApprovalConsents: cliDeps.readSessionApprovalConsents,
        approvalsCreate: action === pendingSend
          ? approvalStore(credentials).approvalsCreate
          : async ({ request }) => {
            approvals.push(request);
            return { artifactId: 'consent-approval' };
          },
        clientActionExecute: async ({ input }) => {
          deliveries.push(input);
          return { ok: true, result: { type: 'retry_scheduled' } };
        },
        machinesList: async () => {
          listed++;
          return { items: [] };
        },
        listContributedActionDefinitions: () => [descriptor],
        readContributedActionSchemas: async () => ({ inputSchema: descriptor.inputSchema }),
        invokeContributedAction: async () => {
          listed++;
          return { ok: true, result: { inspected: true } };
        },
      });
      return {
        execute: (id, input, context) => executor.execute(id, input, context),
        prepare: (id, input, context, options) => executor.prepare(id, input, context, options),
      };
    },
  });
  const operation: Operation = {
    kind: 'action.execute',
    requestId: `request-${tokenSalt}`,
    actionId: action,
    input: action === 'action.invoke' ? { action: contribution, input: {} } : {},
    toolCallId: `tool-${tokenSalt}`,
    witness: {
      turnId: 'turn-1',
      inputId: 'input-1',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 1,
      agentStartCaller: {
        kind: 'session',
        sessionId,
        starterDepth: 1,
        turnDepth: 1,
      },
    },
  };
  const authority = { sessionId, isCurrent: async () => true };
  const outcome = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => {
    if (action !== pendingSend) return execute(operation, authority);
    const ingress = createHappierActionIngressExecutor({
      callerSession: { sessionId, serverId: 'consent-home' },
      readPermission: () => ({ mode: permissionMode, witness: null }),
      executor: { execute: (actionId, input) => execute({ ...operation, actionId, input }, authority) },
    });
    const bridge = createActionToolExecutorBridge({
      executor: ingress,
      surface: 'agent',
      actionsSettings: settings,
    });
    return bridge.executeActionByToolName('session_pending_send_now', heldInput, sessionId);
  });
  return { outcome, approvals, listed, deliveries };
}

describe('Session approval rows on Actions the Session forwards to the daemon', () => {
  it('reads consent once for a contributed Action and reads again on the next invocation', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed' });
    const reads = () => vi.mocked(axios.get).mock.calls.filter(([input]) => {
      const url = new URL(String(input));
      return url.pathname === '/v1/artifacts' && url.searchParams.has('approvalSessionIds');
    }).length;
    for (const total of [1, 2]) {
      const { outcome, listed } = await forwardSessionAction(normalizeActionsSettingsV1({ v: 1 }), 'contributed', 'action.invoke');
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { inspected: true } });
      expect(listed).toBe(1);
      expect(reads()).toBe(total);
    }
  });

  it('asks when the calling Session has "Ask first", even though the Account allows it', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'ask_first' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      normalizeActionsSettingsV1({ v: 1 }),
      'ask',
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created' },
    });
    expect(approvals).toHaveLength(1);
    expect(listed).toBe(0);
  });

  it('runs without asking when the calling Session has "Allowed" over the Account "Ask first"', async () => {
    serveSession({ boundSessionId: sessionId, mode: 'allowed' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      accountAskFirst,
      'allowed',
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(approvals).toHaveLength(0);
    expect(listed).toBe(1);
  });

  it("never applies another Session's row", async () => {
    serveSession({ boundSessionId: 'another-session', mode: 'allowed' });
    const { outcome, approvals, listed } = await forwardSessionAction(
      accountAskFirst,
      'other',
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created' },
    });
    expect(approvals).toHaveLength(1);
    expect(listed).toBe(0);
  });
});

function approvalStore(credentials: ReturnType<typeof credentialsFor>) {
  return createCliApprovalsArtifactStore({
    credentials,
    serverHttpBaseUrl,
    getAccountEncryptionMode: async () => 'plain',
  });
}

function listPendingApprovals(accountId: string) {
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
    approvalStore(credentialsFor(accountId, 'approver')).approvalsList({ actionId: pendingSend, status: 'open' }),
  );
}

describe('Team guest forwarding held Pending delivery to the shared approval owner', () => {
  const pendingToolSettings = normalizeActionsSettingsV1({
    v: 1,
    actions: { [pendingSend]: { toolExposureModes: { agent: 'direct' } } },
  });

  it('holds a Pending delivery for the proposing Team guest when the source Session asks first', async () => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'ask_first' });
    const { outcome, deliveries } = await forwardSessionAction(pendingToolSettings, 'pending-ask', pendingSend);
    const { items } = await listPendingApprovals(teamGuestId);
    expect(items).toMatchObject([{ actionId: pendingSend, status: 'open' }]);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      ok: true,
      result: { kind: 'approval_request_created', artifactId: items[0]?.artifactId },
    });
    const request = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
      approvalStore(credentialsFor(teamGuestId, 'approver')).approvalsGet({ artifactId: items[0]!.artifactId }),
    );
    expect(request).toMatchObject({
      status: 'open',
      actionId: pendingSend,
      actionArgs: heldInput,
      approval: { flow: 'deferred' },
      executionOriginV1: {
        accountId: teamGuestId,
        caller: { kind: 'session', sessionId },
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn-1', sourceInputId: 'input-1' },
      },
    });
    expect((await listPendingApprovals('unrelated-account')).items).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  it('runs a Pending delivery without creating an approval when the source Session allows it', async () => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'allowed' });
    const { outcome, deliveries } = await forwardSessionAction(pendingToolSettings, 'pending-allow', pendingSend);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { type: 'retry_scheduled' } });
    expect((await listPendingApprovals(teamGuestId)).items).toEqual([]);
    expect(deliveries).toEqual([heldInput]);
  });

  it('preserves the read-only ceiling used by the signed Team guest replay', async () => {
    serveSession({ boundSessionId: sessionId, actionId: pendingSend, mode: 'ask_first' });
    const { outcome, deliveries } = await forwardSessionAction(
      pendingToolSettings, 'pending-read-only', pendingSend, 'read-only',
    );
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    expect((await listPendingApprovals(teamGuestId)).items).toEqual([]);
    expect(deliveries).toEqual([]);
  });
});
