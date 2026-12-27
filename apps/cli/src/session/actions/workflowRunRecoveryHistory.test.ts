import assert from 'node:assert/strict';
import axios from 'axios';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { readRequesterAccountActionContext, rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { FeaturesResponseSchema, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  validateWorkflowDefinition, WorkflowRunSummaryV1Schema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions';
import { WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { WorkflowInvocationRetryInputV1Schema } from '@happier-dev/protocol/workflows';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createMachineInstallationIdentityFixture } from '../../../../../packages/tests/src/testkit/machineIdentity';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliActionExecutor } from './createCliActionExecutor';

beforeAll(async () => {
  const lease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
  });
  await lease.release();
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => pluginReloadController.shutdown());

const scenarios: {
  name: string;
  actionId: typeof WORKFLOW_RUN_START_ACTION_ID_V1 | typeof WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1;
  foreignComputer?: true;
  current?: true;
  historyReads: number;
  opensRun: boolean;
}[] = [
  { name: 'New round opens an older own Run', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, historyReads: 1, opensRun: true },
  { name: 'Retry opens an older own Run', actionId: WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1, historyReads: 1, opensRun: true },
  { name: 'a request on another person’s computer reads no history', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, foreignComputer: true, historyReads: 0, opensRun: false },
  { name: 'a current Run reads no history', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, current: true, historyReads: 0, opensRun: true },
];

it.each(scenarios)('$name', async ({ actionId, foreignComputer, current, historyReads, opensRun }) => {
  const accountId = 'account-replay';
  const homeId = 'srv_replay';
  const runId = '11111111-1111-4111-8111-111111111111';
  const invocationId = '33333333-3333-4333-8333-333333333333';
  const nextId = '22222222-2222-4222-8222-222222222222';
  const machineId = 'machine-1';
  const project = { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() };
  const identity = createMachineInstallationIdentityFixture();
  const privateKey = Buffer.from(identity.privateKeyBase64, 'base64url');
  const rotation = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const signIn = await startReplacedRecoveryHome({ homeId, accountId, account: rotation });
  const channel = await createRequesterCurrentnessSocketHarness();
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const credentials = { token, credentialProvenance: 'stored_session' as const,
    encryption: { type: 'rotatedContent' as const, contentRoot: rotation.contentRoot, recoveryLocator: rotation.locator } };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-workflow-start', binding: {
    accountId, authentication: { kind: 'account', tokenEpoch: 0 }, custodianAccountId: accountId,
    serverIdentityId: homeId, machineId, installationId: identity.installationId, actionId,
    requestId: 'owner-workflow-start', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'e2ee',
    target: { kind: 'machine', machineId, project: { machineId, directory: project.directory } },
  } });
  const randomBytes = (length: number) => new Uint8Array(length).fill(17);
  const dataKey = new Uint8Array(32).fill(18);
  const encryptedDataKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run',
    contentRoot: current ? rotation.contentRoot : deriveAccountContentRootV2(rotation.original), dataKey, randomBytes }));
  // This frozen definition disallows New round. Its validation refusal proves the start opened and used the stored source.
  const definition = validateWorkflowDefinition({ version: 1, blocks: [
    { kind: 'wait', id: 'check', document: { text: 'Previous round', references: [], attachments: [] } },
  ] }).normalizedDefinition!;
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'e2ee', runDataKey: dataKey, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0,
      metadata: null, frozenChildren: {}, materializedLeaves: [], source: { kind: 'inline' }, inputs: {},
      machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project }, origin: { kind: 'direct' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
  }));
  const run = WorkflowRunSummaryV1Schema.parse({ id: runId, ownerAccountId: accountId, sourceArtifactId: null,
    visibleTeamId: null, origin: { kind: 'direct' }, state: 'succeeded', revision: 1, machineId,
    workflowCustodyState: 'settled', originDeliveryAckRevision: null, attentionRequired: false, failureUnseen: false,
    invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
    availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
      inspectExecution: false, disabledReasons: [] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' });
  const keyCensus = { runId, ownerAccountId: accountId, encryptionMode: 'e2ee', access: 'owner', visibleTeamId: null,
    dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey, recipients: [],
    ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: rotation.currentness.contentKeyFingerprint } };
  // The host boundary reports a missing invocation after Retry has opened the accepted snapshot.
  const readInvocation = vi.fn(() => {
    throw Object.assign(new Error('invocation_not_found'), { response: { status: 404, data: { error: 'invocation_not_found' } } });
  });
  const expectedBinding = foreignComputer ? { ...root.binding, custodianAccountId: 'other-account' } : root.binding;
  const post = axios.post.bind(axios);
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    if (url === signIn.origin + ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
    }
    if (url === `${signIn.origin}/v1/actions/${actionId}/execution-authorization/verify`) {
      assert(body && typeof body === 'object' && 'v' in body && 'binding' in body);
      expect(body.v).toBe(1);
      expect([root.binding, expectedBinding]).toContainEqual(body.binding);
      return { status: 200, data: { ok: true } };
    }
    if (url !== signIn.origin + '/v3/automations/runs/workflow-storage') return post(url, body, options);
    assert(body && typeof body === 'object' && 'operation' in body);
    if (body.operation === 'invocations.get') {
      expect(body).toMatchObject({ runId, invocationId });
      return readInvocation();
    }
    expect(body).toMatchObject({ operation: 'get', runId, publisherMachineId: machineId });
    return { status: 200, data: { run, acceptedEnvelope, keyCensus, checkpointEnvelope: null, resultEnvelope: null } };
  });
  try {
    const daemonToken = `${token.slice(0, token.lastIndexOf('.'))}.daemon-signature`;
    const params = { credentials: { ...credentials, token: daemonToken }, token: daemonToken, sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
      serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: signIn.origin,
      externalActionMachineRequestPrivateKey: privateKey, externalActionMachineInstallationId: identity.installationId,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready' as const, provenance: 'authenticated' as const,
        features: FeaturesResponseSchema.parse({ features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }) }) };
    const deps = createCliActionDeps(params);
    const action = actionId === WORKFLOW_RUN_START_ACTION_ID_V1
      ? { actionId, input: WorkflowRunStartRequestV1Schema.parse({ runId: nextId,
        source: { kind: 'inline', definition, replay: { runId, intent: 'another_round' } } }) }
      : { actionId, input: WorkflowInvocationRetryInputV1Schema.parse({ runId, expectedRevision: run.revision,
        invocation: { recordId: invocationId }, causalInvocationIds: [invocationId], conversation: 'fresh_agent',
        input: { kind: 'original' } }) };
    const requester = await prepareRequesterAccountActionContext({ authorization: root,
      purpose: { kind: 'external_action' }, machineId, installationId: identity.installationId,
      installationPrivateKey: privateKey, serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: signIn.origin,
      ownCredentials: credentials, resolveAuthenticatedOwnAccountId: async () => accountId, isCurrent: async () => true,
      createExecutor: admitted => createCliActionExecutor({ ...params, credentials: admitted.credentials,
        token: admitted.credentials.token }),
    });
    if (!requester) throw new Error('Home did not admit the fixture owner');
    try {
      expect(signIn.state.historyReads).toBe(0);
      // Supply the same person's real prepared custody to the action owner under the foreign-computer binding.
      const authorization = foreignComputer
        ? rebindRequesterAccountActionContext({ ...root, binding: expectedBinding }, requester.authorization)
        : requester.authorization;
      expect(readRequesterAccountActionContext(authorization)?.credentials.token).toBe(token);
      const result = await deps.workflowAction!({ ...action, context: {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        externalActionTarget: root.binding.target, externalActionExecutionAuthorization: authorization,
      } });
      expect(signIn.state.historyReads).toBe(historyReads);
      if (actionId === WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1) {
        expect(readInvocation).toHaveBeenCalledOnce();
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: opensRun ? 'invalid_input' : 'waiting_for_keys' });
      }
    } finally {
      await requester.dispose();
    }
  } finally {
    await channel.close();
    await signIn.close();
  }
});
