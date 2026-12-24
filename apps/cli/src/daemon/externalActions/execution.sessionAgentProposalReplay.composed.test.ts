import axios from 'axios';
import * as actionAuthorization from '@/api/externalActionExecutionAuthorization';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema,
  projectExternalActionApprovalDecisionAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import {
  createAgentRuntimeDaemonServiceAuthorityPath,
  publishAgentRuntimeDaemonServiceAuthority,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { executeExternalAction } from './executeExternalAction';

const actionId = 'session.model.set';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
}));
// The private OS listener and Home HTTP are the boundaries. Agent dispatch, the
// Agent's explicit proposal, the daemon's approval replay and its header owner stay real.
vi.mock('@/daemon/controlServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlServer')>()),
  startDaemonControlServer: async (
    input: Parameters<typeof startDaemonControlServer>[0],
  ) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

const homeId = 'srv_session_agent_proposal';
const homeUrl = 'https://session-home.test';

/**
 * W18B2 5a: an Agent proposes `session.model.set` through `approval.request.create`; the same Account
 * allows it at the installed daemon. The change runs with exactly what the Agent may do itself: an Action
 * set to Off for Agents stays refused, and one set to Ask is not asked a second time.
 */
it.each([
  { saved: 'nothing', session: 'still runs', runs: true },
  { saved: 'Ask', session: 'still runs', runs: true },
  { saved: 'Ask', session: 'has stopped', runs: true },
  { saved: 'Off', session: 'still runs', runs: false },
] as const)('an allowed Agent proposal runs as the Agent\'s own work: $saved saved, its Session $session, runs $runs', async ({ saved, session, runs }) => {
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
        actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: saved === 'nothing' ? {}
          : { [actionId]: saved === 'Off' ? { disabledSurfaces: ['agent'] } : { approvalRequiredSurfaces: ['agent'] } } }),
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
  // The Session is running (a person resumed it); replay rechecks its live runner authority.
  const authority = {
    happyHomeDir: h.f.directory,
    publicReleaseRing: configuration.publicReleaseRing,
  };
  const bridge = await publishAgentRuntimeDaemonServiceAuthority({
    ...authority,
    path: await createAgentRuntimeDaemonServiceAuthorityPath(authority),
    sessionId: h.sessionId,
    runner: h.runner,
    retainedAgent: h.retainedAgent,
    httpPort: 43129,
    capability: 'a'.repeat(43),
  });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = bridge.path;
  h.tracked.agentRuntimeDaemonServiceCapabilityHash = bridge.capabilityDigest;
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action owner');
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
    // No Automation checks this Action.
    if (url.pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
      return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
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
  const artifacts = new Map<string, Record<string, unknown>>();
  const effects: Array<Readonly<{ path: string; headers: unknown }>> = [];
  // An Action only a person may allow replays with their authority; the same request must not reach Home as the person.
  const asPerson: unknown[] = [];
  const resolveHeaders = actionAuthorization.resolveExternalActionServerRequestHeaders;
  vi.spyOn(actionAuthorization, 'resolveExternalActionServerRequestHeaders').mockImplementation(args => {
    if (args.method === 'PATCH') asPerson.push(resolveHeaders({ ...args, context: { ...args.context, authority: 'present_user' } }));
    return resolveHeaders(args);
  });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
    effects.push({ path: new URL(url).pathname, headers: request?.headers });
    return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 1 }, agentState: { version: 0 } } };
  });
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
      return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    if (path.startsWith('/v1/artifacts/')) {
      const artifact = artifacts.get(path.slice('/v1/artifacts/'.length));
      return artifact
        ? { status: 200, data: artifact }
        : { status: 404, data: { error: 'not_found' } };
    }
    const response = await homeRead(...args);
    // The Session still runs in the permission mode the Agent asked from.
    if (path !== `/v2/sessions/${h.sessionId}`) return response;
    const fields = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), agentState: null,
      metadata: { ...JSON.parse(response.data.session.metadata), permissionMode: 'default' } });
    return { ...response, data: { ...response.data, session: { ...response.data.session, metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: null } } };
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const existing = path.startsWith('/v1/artifacts/')
      ? artifacts.get(path.slice('/v1/artifacts/'.length))
      : undefined;
    if (path === '/v1/artifacts' || existing) {
      const mutation = readCarrierMutation(args[1]);
      const version = Number(existing?.bodyVersion ?? 0) + 1;
      const next = {
        ...existing,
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
      artifacts.set(String(next.id), next);
      return {
        status: 200,
        data: {
          id: next.id,
          success: true,
          headerVersion: version,
          bodyVersion: version,
        },
      };
    }
    if (path.endsWith('/execution-authorization/verify'))
      return { status: 200, data: { ok: true } };
    const minted = path.match(
      /^\/v1\/actions\/([^/]+)\/execution-authorization$/u,
    );
    if (!minted) return await homeWrite(...args);
    // Home mints the root for the signed request it receives; this boundary echoes it.
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(
      args[1],
    );
    const actionId = decodeURIComponent(minted[1]!);
    return {
      status: 200,
      data: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: `${actionId}-root`,
        binding: {
          accountId: 'requester',
          custodianAccountId: 'requester',
          serverIdentityId: homeId,
          authentication: { kind: 'terminal', tokenEpoch: 0 },
          accountEncryptionMode: 'plain',
          machineId: 'machine',
          installationId: h.f.installation.installationId,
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
  await runWithServerHttpBaseUrl(homeUrl, () =>
    ensureCliActionPolicySettings(credentials, homeUrl),
  );
  const proposed = await h.dispatch({
    kind: 'action.execute',
    surface: 'agent',
    actionId: 'approval.request.create',
    requestId: h.operationBase().requestId,
    toolCallId: 'tool-propose-effect',
    input: {
      actionId,
      actionArgs: { sessionId: h.sessionId, modelId: 'default' },
      summary: 'Review this Action',
      createdBy: { surface: 'session_agent', sessionId: h.sessionId },
    },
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
      callerPermissionMode: 'default',
    },
  });
  expect(proposed, JSON.stringify(proposed)).toMatchObject({
    ok: true,
    result: { kind: 'action.execution', outcome: { ok: true } },
  });
  if (session === 'has stopped') h.trackedSessionsByKey.clear();
  const artifactId = [...artifacts.keys()][0];
  if (!artifactId) throw new Error('No approval request was saved');
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const decideInput = {
    artifactId,
    decision: 'approve',
    serverIdentityId: homeId,
  };
  const envelope = ExternalActionRequestEnvelopeSchema.parse({
    v: 1,
    requestId: 'decide-model',
    target,
    input: decideInput,
  });
  const decided = await executeExternalAction({
    ...owner,
    actionId: 'approval.request.decide',
    envelope,
    executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'decide-root',
      binding: {
        accountId: 'requester',
        custodianAccountId: 'requester',
        serverIdentityId: homeId,
        authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain',
        machineId: 'machine',
        installationId: h.f.installation.installationId,
        admittedMachineRole: 'manage',
        actionId: 'approval.request.decide',
        requestId: envelope.requestId,
        target,
        approvalDecisionAdmission:
          projectExternalActionApprovalDecisionAdmissionV1(decideInput),
        requestEnvelopeDigest:
          computeExternalActionRequestEnvelopeDigestV1(envelope),
      },
    }),
    principal: {
      accountId: 'requester',
      authority: 'present_user',
      authentication: { kind: 'account', tokenEpoch: 0 },
    },
    currentMachineId: 'machine',
    currentAccountId: 'requester',
    currentInstallationId: h.f.installation.installationId,
    verifyExecutionAuthorization: async () => true,
    signal: h.signal,
  });
  expect(decided, JSON.stringify(decided)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: runs
    ? { status: 'executed', execution: { ok: true, result: { status: 'intent_updated' } } }
    : { status: 'failed', execution: { ok: false, errorCode: 'action_disabled' } } } } });
  // The write goes to Home as the asking Account's automation, never as the person who allowed it.
  expect(effects).toEqual(runs ? [{ path: `/v2/sessions/${h.sessionId}`, headers: expect.objectContaining({
    Authorization: `Bearer ${credentials.token}`, 'x-happier-authority-ceiling': 'account_automation' }) }] : []);
  expect(asPerson).toEqual(runs ? [expect.objectContaining({ ok: true,
    headers: expect.objectContaining({ 'x-happier-authority-ceiling': 'account_automation' }) })] : []);
  // The person answered once; the Agent's own Ask rule does not ask again.
  expect(artifacts.size).toBe(1);
});
