import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { artifactReadResponse } from '@/testkit/http/artifactHome';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
}));
// The private OS listener and Home HTTP are the boundaries. Agent dispatch,
// requester recovery, the credentialed executor and its approval signer stay real.
vi.mock('@/daemon/controlServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlServer')>()),
  startDaemonControlServer: async (
    input: Parameters<typeof startDaemonControlServer>[0],
  ) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

const homeId = 'srv_session_account_ask';
const homeUrl = 'https://session-home.test';
const grantUsageReset = 'home.billing.reset.grant';
const documentId = '11111111-1111-4111-8111-111111111111';
const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
/** Each of these writes something in the Account the Home signs for, outside the Session. */
const accountWrites = {
  'artifact.create': { header: { kind: 'document.v1', title: 'Fern' }, body: 'Fern' },
  'artifact.update': { artifactId: documentId, expectedRevision, header: { kind: 'document.v1', title: 'Fern' }, body: 'Moss' },
  'artifact.delete': { artifactId: documentId, expectedRevision },
  'artifact.revisions.restore': { artifactId: documentId, bodyVersion: 1, expectedRevision },
  'artifact.revisions.trim': { artifactId: documentId },
  'session.folders.create': { name: 'Fern' },
  'session.tags.create': { tagId: 'fern', tagKey: 'fern', sortKey: 'a', display: { t: 'plain', v: { name: 'Fern' } } },
  'tasks.internal.create': { fields: { title: 'Fern' } },
  'projects.sources.create': { serverId: homeId, requestKey: 'fern', name: 'Fern' },
  'workflow.definition.create': { definitionId: documentId, metadata: { title: 'Fern' }, definition: { version: 1,
    blocks: [{ kind: 'step', id: 'one', document: { text: 'Fern', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
} as const;

/**
 * The native Agent forwards an Account Action to the daemon, which prepares
 * the Home root and builds the signed approval origin.
 */
async function forwardAccountAction(
  options: Readonly<{
    permissionMode: 'default' | 'read-only';
    mintedInstallationId?: string;
    action?: typeof grantUsageReset | keyof typeof accountWrites;
    /** Who sent the message this turn answers; the Session belongs to `requester`. */
    sender?: string;
  }>,
) {
  const actionId = options.action ?? 'session.list';
  const input = options.action && options.action !== grantUsageReset ? accountWrites[options.action] : options.action ? {
    accountId: 'requester', meter: 'hosted_ingress_events', amount: 1,
  } : {};
  const effectRoute = options.action ? getActionSpec(actionId).serverTransport?.path : '/v2/sessions/query';
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    resetServerFeaturesClientForTests();
  });
  const credentials = {
    token: `e30.${Buffer.from(
      JSON.stringify({
        sub: 'requester',
        tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      }),
    ).toString('base64url')}.signature`,
    encryption: null,
    credentialProvenance: 'stored_session' as const,
  };
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control,
    undefined,
    true,
    undefined,
    undefined,
    {
      ordinaryAccountSession: true,
      credentials,
      externalActionAccountId: 'requester',
      accountActionCredentials: credentials,
      requesterCredentials: credentials,
      homeServerIdentityId: homeId,
      machineAccess: { custodianAccountId: 'requester', role: 'manage' },
      accountSettings: {
        actionsSettingsV1: normalizeActionsSettingsV1({
          v: 1,
          actions: { 'session.list': { approvalRequiredSurfaces: ['agent'] } },
        }),
      },
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: FeaturesResponseSchema.parse({
          features: {},
          capabilities: {},
        }),
      }),
      resolveCurrentMachineExecutionOriginContext: async () => ({
        serverIdentityId: homeId,
        machineId: 'machine',
      }),
    },
  );
  const homeWrite = vi.mocked(axios.post).getMockImplementation();
  const homeRead = vi.mocked(axios.get).getMockImplementation();
  if (!homeWrite || !homeRead)
    throw new Error('Missing Home transport boundary');
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (
      url.pathname === '/v1/features/authenticated' ||
      url.pathname === '/v1/features'
    )
      return Response.json(
        FeaturesResponseSchema.parse({
          features: {},
          capabilities: { serverIdentity: { serverIdentityId: homeId } },
        }),
      );
    return await homeFetch(...args);
  });
  let artifact: Record<string, unknown> | undefined;
  const effects: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path.startsWith('/v1/artifacts/'))
      return artifact && path === '/v1/artifacts/' + artifact.id
        ? { status: 200, data: artifact }
        : { status: 404, data: { error: 'not_found' } };
    const response = await homeRead(...args);
    if (path === `/v2/sessions/${h.sessionId}`)
      return {
        ...response,
        data: {
          ...response.data,
          session: {
            ...response.data.session,
            metadata: JSON.stringify({
              ...JSON.parse(response.data.session.metadata),
              permissionMode: options.permissionMode,
            }),
          },
        },
      };
    return response;
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === '/v1/artifacts/read') return artifactReadResponse(args[1], id => artifact?.id === id ? artifact : null);
    if (path === effectRoute) {
      effects.push(args[1]);
      return options.action ? { status: 200, data: { grantId: 'grant', expiresAt: 1 } } : {
        status: 200,
        data: { sessions: [], nextCursor: null, hasNext: false },
      };
    }
    if (
      path === '/v1/artifacts' ||
      (artifact && path === '/v1/artifacts/' + artifact.id)
    ) {
      const mutation = readCarrierMutation(args[1]);
      const version = Number(artifact?.bodyVersion ?? 0) + 1;
      artifact = {
        ...artifact,
        ...mutation,
        ownerAccountId: 'requester',
        access: 'owner',
        publicAudience: 'none',
        encryptionMode: 'plain',
        headerVersion: version,
        bodyVersion: version,
        seq: version,
        createdAt: 1,
        updatedAt: version,
      };
      return {
        status: 200,
        data: {
          id: artifact.id,
          success: true,
          headerVersion: version,
          bodyVersion: version,
        },
      };
    }
    if (path.endsWith('/execution-authorization/verify'))
      return { status: 200, data: { ok: true } };
    if (path !== `/v1/actions/${actionId}/execution-authorization`)
      return await homeWrite(...args);
    // Home mints the root for the signed request it receives; this boundary echoes it.
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(
      args[1],
    );
    return {
      status: 200,
      data: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'session-list-root',
        binding: {
          accountId: 'requester',
          custodianAccountId: 'requester',
          serverIdentityId: homeId,
          authentication: { kind: 'terminal', tokenEpoch: 0 },
          accountEncryptionMode: 'plain',
          machineId: 'machine',
          installationId:
            options.mintedInstallationId ?? h.f.installation.installationId,
          admittedMachineRole: 'manage',
          actionId,
          requestId: request.envelope.requestId,
          target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(
            request.envelope,
          ),
          sessionActionOrigin: request.sessionActionOrigin,
          sessionActionSource: request.sessionActionSource,
        },
      }),
    };
  });
  // The daemon holds the Account's current policy from its settings feed; load it once here.
  await runWithServerHttpBaseUrl(homeUrl, () =>
    ensureCliActionPolicySettings(credentials, homeUrl),
  );
  const outcome = await h.dispatch({
    kind: 'action.execute',
    surface: 'agent',
    actionId,
    requestId: h.operationBase().requestId,
    input,
    toolCallId: options.action ? 'tool-grant-usage-reset' : 'tool-session-list',
    witness: {
      turnId: 'turn',
      inputId: 'input',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 0,
      agentStartCaller: {
        kind: 'session',
        sessionId: h.sessionId,
        starterDepth: 0,
        turnDepth: 0,
      },
      callerPermissionMode: options.permissionMode,
      ...(options.sender ? { actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: homeId, accountId: options.sender },
        persona: { serverId: homeId, sessionId: h.sessionId }, origin: null } } : {}),
    },
  });
  const store = createCliApprovalsArtifactStore({
    credentials,
    serverHttpBaseUrl: homeUrl,
  });
  return {
    outcome,
    effects,
    sessionId: h.sessionId,
    readRequest: async () =>
      artifact
        ? ApprovalRequestV2Schema.parse(
            await store.approvalsGet({ artifactId: String(artifact.id) }),
          )
        : null,
  };
}

it.each(['default', 'read-only'] as const)(
  'asks for an Account "Ask first" Action an Agent forwards from a %s Session',
  async (permissionMode) => {
    const run = await forwardAccountAction({ permissionMode });
    expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({
      ok: true,
      result: {
        kind: 'action.execution',
        outcome: { ok: true, result: { kind: 'approval_request_created' } },
      },
    });
    expect(run.effects).toHaveLength(0);
    // The Agent lists what its requester may see, and replay starts from the same Session.
    const request = await run.readRequest();
    expect(request).toMatchObject({
      status: 'open',
      actionId: 'session.list',
      executionOriginV1: {
        surface: 'agent',
        caller: { kind: 'session', sessionId: run.sessionId },
        externalActionInputSignature: expect.any(String),
      },
    });
    expect(request?.executionOriginV1).not.toHaveProperty('sessionListAccess');
  },
);

it('does not sign an approval origin for an authorization minted for another installation', async () => {
  const run = await forwardAccountAction({
    permissionMode: 'default',
    mintedInstallationId: 'another-installation',
  });
  expect(run.outcome).not.toMatchObject({ result: { outcome: { ok: true } } });
  expect(await run.readRequest()).toBeNull();
  expect(run.effects).toHaveLength(0);
});

it('parks an Agent Billing Reset as a signed approval before calling the grant route', async () => {
  const run = await forwardAccountAction({ permissionMode: 'default', action: grantUsageReset });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({
    ok: true, result: { outcome: { ok: true, result: { kind: 'approval_request_created' } } },
  });
  expect(await run.readRequest()).toMatchObject({
    status: 'open',
    actionId: grantUsageReset,
    createdBy: { sessionId: run.sessionId },
    executionOriginV1: {
      surface: 'agent',
      caller: { kind: 'session', sessionId: run.sessionId },
      externalActionInputSignature: expect.any(String),
    },
  });
  expect(run.effects).toEqual([]);
});

// The Home signs this turn's root for the Session's owner, so each of these would change what lies in the owner's Account.
it.each(Object.keys(accountWrites) as (keyof typeof accountWrites)[])('refuses %s that a guest of the Session asked for before anybody is asked', async action => {
  const guest = await forwardAccountAction({ permissionMode: 'default', action, sender: 'guest' });
  expect(guest.outcome, JSON.stringify(guest.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: false, errorCode: 'permission_denied',
    error: expect.stringContaining('Ask the Session owner to send this request') } } });
  expect(await guest.readRequest()).toBeNull();
  expect(guest.effects).toEqual([]);
});

it.each(['artifact.create', 'artifact.delete'] as const)('still asks the owner for %s', async action => {
  const owner = await forwardAccountAction({ permissionMode: 'default', action, sender: 'requester' });
  expect(owner.outcome, JSON.stringify(owner.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { kind: 'approval_request_created' } } } });
  expect(await owner.readRequest()).toMatchObject({ status: 'open', actionId: action });
});
