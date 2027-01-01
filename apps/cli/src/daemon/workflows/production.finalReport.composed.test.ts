import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createAccountScopedCryptoMaterialSnapshotV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  prepareWorkflowRunDataKeyV1, WorkflowApprovedOperationV1Schema, type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createActionExecutor, createWorkflowAccountRunActionOwner, getActionSpec } from '@happier-dev/protocol/actions';
import { WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { ARTIFACT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { projectWorkflowFinalResultDeliverableTextV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_CONTINUATION_REVISION_RESULT_V1, WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { openWorkflowFinalResultStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createWorkflowOriginContextInputPort } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome, createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { logger } from '@/ui/logger';

import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { createProductionWorkflowRunCoordinator } from './production';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = 'report-run';
const machineId = 'report-machine';
const serverId = 'srv_report-home';
const serverHttpBaseUrl = 'https://report-home.test';
const automationId = 'report-automation';
const triggerId = AutomationTriggerIdSchema.parse('report-schedule');
const scheduledFor = 1_700_000_000_000;
const scheduleEvidence = { v: 1, kind: 'schedule', scheduledFor } as const;
const scheduledCause = AutomationRunCauseSchema.parse({
  kind: 'trigger', triggerId, triggerKind: 'schedule', triggerRevision: 1, occurredAt: scheduledFor,
  occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: scheduleEvidence }),
  evidence: { scheduledFor },
});
const createDocument = { header: { title: 'The document' }, body: '# The document' };
const acceptedProjectKey = 'c54c588d-9061-48e1-a26f-737b674ebb1b';
const plainEncryption = { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } as const;
const cryptoSecret = new Uint8Array(32).fill(17);

async function createEncryptedReportArtifactBoundary(credentials: Parameters<typeof createAccountSealCurrentnessFixture>[0], accountId: string) {
  const home = createKeepingArtifactHome(accountId, {});
  const currentness = await createAccountSealCurrentnessFixture(credentials, serverId);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } },
  })));
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
    return home.handle('GET', pathname, undefined, config);
  });
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, input, config) =>
    home.handle('POST', new URL(url).pathname, input, config));
  return { rows: home.rows, writes };
}
const actionId = formatQualifiedPluginActionId({ pluginId: 'example.reports', localId: 'close' });
const closeDefinitions = (declaresReport: boolean) => [ActionDefinitionV1Schema.parse({
  kindVersion: 1, id: actionId, title: 'Produce report', description: null, safety: 'safe', placements: [],
  slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
  inputSchema: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'], additionalProperties: false },
  outputSchema: declaresReport ? { type: 'object', properties: {
    [WORKFLOW_FINAL_REPORT_RESULT_V1]: { type: 'object' },
    [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: { type: 'string' },
  }, required: [WORKFLOW_FINAL_REPORT_RESULT_V1, WORKFLOW_CONTINUATION_REVISION_RESULT_V1] }
    : { type: 'object', additionalProperties: true },
})];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['person', 'guest', 'automation manual', 'automation scheduled', 'no project', 'foreign', 'restart', 'lost claim', 'receipt', 'json',
  'workspace file', 'wrong sign-in', 'null requester', 'returned report', 'returned report restart', 'returned report refused',
  'returned report already settled', 'returned report invalid', 'returned report after Retry',
  'nested report restart', 'twice nested report lost reply', 'twice nested encrypted report lost reply'] as const)(
  'settles a selected Action output through the Run result (%s)', async scenario => {
    const people = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId: 'guest' },
      foreign: { accountId: 'other-owner' }, sessionId: 'unrelated-session' });
    const encrypted = scenario === 'twice nested encrypted report lost reply';
    const loseReply = scenario === 'twice nested report lost reply' || encrypted;
    const nested = scenario === 'nested report restart' || loseReply;
    const reportInJson = scenario.startsWith('returned report');
    const alreadySettled = scenario === 'returned report already settled';
    const listDefinitions = () => closeDefinitions(reportInJson && !alreadySettled);
    const requester = reportInJson || scenario === 'guest' || scenario === 'wrong sign-in' ? people.requester : people.installed;
    const { accountId } = requester;
    const credentials = encrypted
      ? { ...requester.credentials, encryption: { type: 'legacy' as const, secret: cryptoSecret } }
      : requester.credentials;
    const accountEncryption: AvailableAutomationAccountEncryptionV1 = encrypted ? (() => {
      const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: cryptoSecret, contentRoot: deriveAccountContentRootV2(cryptoSecret) } });
      return { kind: 'available', material, witness: { mode: 'e2ee', version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) } };
    })() : plainEncryption;
    const accountCurrentness = accountEncryption.witness;
    const census = encrypted
      ? await createEncryptedWorkflowRunKeyCensusFixture({ runId, accountId, witness: accountCurrentness, recoverySecret: cryptoSecret, randomBytes })
      : createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId, encryption: accountEncryption, census, randomBytes });
    const ownerEnvelope = prepared.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const runCrypto = prepared.runCrypto.mode === 'plain' ? prepared.runCrypto : { ...prepared.runCrypto, randomBytes };
    const artifacts = encrypted ? await createEncryptedReportArtifactBoundary(credentials, accountId)
      : createPlainAccountArtifactHttpBoundary(accountId);
    const log = vi.spyOn(logger, 'infoFile');
    const read = vi.mocked(axios.get);
    const readHome = read.getMockImplementation()!;
    read.mockImplementation(async (url, config) => {
      const { origin, pathname } = new URL(url);
      expect(pathname).not.toContain('/sessions');
      if (pathname.startsWith('/v1/artifacts')) {
        expect(origin).toBe(serverHttpBaseUrl);
        expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      }
      return readHome(url, config);
    });

    const restart = scenario === 'restart' || scenario === 'returned report restart' || scenario === 'nested report restart';
    const retry = scenario === 'returned report after Retry';
    const refused = scenario === 'returned report refused';
    const invalidReport = scenario === 'returned report invalid';
    const continuation = { [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: '3'.repeat(40), counter: 2, outcomes: ['kept'] };
    const nullRequester = scenario === 'null requester';
    const reportRequesterSession = nested ? 'requesting-session' : undefined;
    const existing = nullRequester ? await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
      const { artifactId } = await store.create(createDocument);
      return { artifactId, stored: { ...artifacts.rows.get(artifactId) } };
    }) : undefined;
    artifacts.writes.mockClear();
    read.mockClear();

    const scheduled = scenario === 'automation scheduled';
    const automationCause = scheduled ? scheduledCause
      : scenario === 'automation manual' ? { kind: 'manual' as const, invokedAt: 1 } : undefined;
    const origin = automationCause ? { kind: 'automation' as const, automationId, cause: automationCause }
      : { kind: 'direct' as const, ...(reportRequesterSession ? { originSessionId: reportRequesterSession } : {}) };
    const acceptedOrigin = { kind: 'direct' as const,
      ...(reportRequesterSession ? { originSessionId: reportRequesterSession } : {}),
      ...(scheduled ? {} : { authenticatedStarterV1: { requestRef: 'start-report', requester: { accountId, serverId } } }),
      ...(nullRequester ? { actionRequestAttributionV1: {
        requestRef: 'start-report', requester: null, persona: { serverId, sessionId: people.agentSession.sessionId }, origin: null,
      } } : {}),
    };
    const finalBlock = scenario === 'receipt' ? 'create' : 'close';
    const reportDefinition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      ...(existing ? [] : [{ kind: 'action' as const, id: 'create', actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: {
        header: { kind: 'literal' as const, value: createDocument.header },
        body: { kind: 'literal' as const, value: createDocument.body },
      } }]),
      ...(nested ? [{ kind: 'action' as const, id: 'unreturned', actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: {
        header: { kind: 'literal' as const, value: { title: 'Unreturned document' } },
        body: { kind: 'literal' as const, value: 'Unreturned' },
      } }] : []),
      ...(scenario === 'receipt' ? [] : [{ kind: 'action' as const, id: 'close', actionId, input: {
        artifactId: existing ? { kind: 'literal' as const, value: existing.artifactId }
          : { kind: 'result' as const, producer: { blockId: 'create', scope: { kind: 'current' as const } }, path: ['artifactId'] },
      } }]),
    ], finalOutput: { kind: 'result', producer: { blockId: finalBlock, scope: { kind: 'current' } }, path: [] } };
    const callWorkflow = (workflowRef: string): WorkflowDefinitionV1 => ({
      version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'workflow', id: 'call', workflowRef, input: {} }],
      finalOutput: { kind: 'result', producer: { blockId: 'call', scope: { kind: 'current' } }, path: [] },
    });
    const reportRef = '11111111-1111-4111-8111-111111111111';
    const middleRef = '22222222-2222-4222-8222-222222222222';
    const definition = nested ? callWorkflow(loseReply ? middleRef : reportRef) : reportDefinition;
    const project = { machineId, directory: '/accepted/docs', checkoutRootPath: '/accepted',
      ...(automationCause || scenario === 'no project' ? {} : { workspaceRefId: 'checkout' }) };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition, context: { source: automationCause ? { kind: 'automation', automationId } : { kind: 'inline' },
        inputs: {}, machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project }, origin: acceptedOrigin,
        ...(reportRequesterSession ? { resultDelivery: { kind: 'originating_session', originSessionId: reportRequesterSession },
          actionCaller: { kind: 'session', sessionId: reportRequesterSession, starterDepth: 0, turnDepth: 0 } } : {}),
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === middleRef
          ? { sourceKey: middleRef, definition: callWorkflow(reportRef), savedBy: { kind: 'person', accountId } }
          : { sourceKey: reportRef, definition: reportDefinition, savedBy: { kind: 'person', accountId } },
        readActionContract: async id => freezeWorkflowActionContractV1(id === actionId ? listDefinitions()[0]!
          : actionSpecToActionDefinitionV1(getActionSpec(ARTIFACT_CREATE_ACTION_ID_V1))) },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    // The trigger was approved when it was saved. The scheduled Run carries that approval and has no starter.
    const approvedOperation = scheduled ? WorkflowApprovedOperationV1Schema.parse({
      approvedBy: { accountId },
      parent: { actionId: 'workflow.trigger.add', input: {
        target: { kind: 'inline', definition },
        project: { machineId, directory: project.directory },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: scheduledFor } },
        actionApproval: 'automatic',
      } },
      steps: [{ actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: createDocument }],
    }) : undefined;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...runCrypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...accepted.snapshot, ...(approvedOperation ? { approvedOperation } : {}) },
    }));
    const boundary = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin, acceptedEnvelope,
      ...(reportRequesterSession ? { originDeliveryAckRevision: 0 } : {}),
      keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } });
    const readApprovedOperation = createWorkflowApprovedOperationReader({
      storage: boundary, nativeAccountId: accountId,
      resolveEncryption: async () => ({ witness: accountCurrentness, runCrypto }),
    });
    const lease = new AbortController();
    const leaseLost = new Error('test claim lost its lease');
    const updateIsMetadata = (input: unknown) =>
      typeof input === 'object' && input !== null && 'expectedMetadataRevision' in input;
    const writeHome = artifacts.writes.getMockImplementation()!;
    artifacts.writes.mockImplementation(async (url, input, config) => {
      const { pathname } = new URL(url);
      if (pathname === '/v3/automations/runs/workflow-storage') {
        return { status: 200, data: await boundary.execute(input) };
      }
      const id = pathname.slice('/v1/artifacts/'.length);
      const current = artifacts.rows.get(id);
      if (!pathname.startsWith('/v1/artifacts/') || !current) return writeHome(url, input, config);
      if (!updateIsMetadata(input)) return writeHome(url, input, config);
      // The Home applies a metadata write without creating a body edition.
      const update = ArtifactJsonUpdateHttpInputV1Schema.parse(input);
      if (!update.expectedMetadataRevision || update.header === undefined) throw new Error('expected metadata update');
      if (current.access !== 'owner' || current.ownerAccountId !== accountId) return { status: 404, data: {} };
      const { headerVersion, bodyVersion } = update.expectedMetadataRevision;
      if (headerVersion !== current.headerVersion || bodyVersion !== current.bodyVersion) {
        return { status: 200, data: { success: false, error: 'version-mismatch',
          currentHeaderVersion: current.headerVersion, currentBodyVersion: current.bodyVersion } };
      }
      if (scenario === 'lost claim' && !lease.signal.aborted) {
        lease.abort(leaseLost);
        throw leaseLost;
      }
      artifacts.rows.set(id, { ...current, header: update.header, headerVersion: headerVersion + 1,
        ...(update.provenance === undefined ? {} : { provenance: update.provenance }) });
      return { status: 200, data: { success: true, headerVersion: headerVersion + 1, bodyVersion } };
    });
    const checks = [
      { name: 'Opened the document', outcome: 'passed' },
      { name: 'Compared its data with the source', outcome: 'failed' },
    ] as const;
    const ordinary = { summary: 'Ordinary JSON', deliverables: [{ kind: 'preview_url', url: 'https://report-home.test/' }], value: [7, null, 'x'] };
    let needsRetry = retry;
    let artifactId = '';
    let reportInvocationId: string | undefined;
    const invokeContributedAction = vi.fn(async ({ input, context }: Parameters<NonNullable<
      Parameters<typeof createActionExecutor>[0]['invokeContributedAction']>>[0]) => {
      expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', runId,
        ...(automationCause ? { automation: { automationId, cause: automationCause } } : {}),
        ...(scheduled || nullRequester ? {} : { authenticatedStarterV1: { requester: { accountId } } }) });
      if (scheduled || nullRequester) expect(context.actionCaller).not.toHaveProperty('authenticatedStarterV1');
      if (nullRequester) expect(context.actionRequestAttributionV1).toMatchObject({ requester: null });
      artifactId = String(Reflect.get(input as object, 'artifactId'));
      if (needsRetry) {
        needsRetry = false;
        return projectContributedActionFailure({ errorCode: 'sourceUnavailable', error: 'Document source unavailable',
          data: { effectAttempted: false } });
      }
      if (scenario === 'foreign' || refused) {
        artifacts.rows.set(artifactId, { ...artifacts.rows.get(artifactId), ownerAccountId: people.foreign.accountId, access: 'view' });
      }
      if (nested) {
        if (context.workflowSessionInput?.purpose === 'invocation') reportInvocationId = context.workflowSessionInput.invocationRecordId;
        const store = createAccountArtifactStore({ credentials, serverIdentityId: serverId,
          getAccountEncryptionMode: async () => accountCurrentness.mode, savedBy: { kind: 'person', accountId } });
        for (const bodyVersion of [1, 2]) {
          expect(await store.update({ artifactId, header: createDocument.header, body: `Edition ${bodyVersion + 1}`,
            expectedRevision: { headerVersion: bodyVersion, bodyVersion } })).toMatchObject({
            ok: true, revision: { bodyVersion: bodyVersion + 1 },
          });
        }
      }
      const report = { summary: 'Finished', deliverables: [
        { kind: 'artifact', artifactId, bodyVersion: nested ? 2 : 1, title: 'The document', checks },
        ...(scenario === 'workspace file' ? [{ kind: 'workspace_file', sessionId: people.agentSession.sessionId, path: 'report.md' }] : []),
      ] };
      return { ok: true as const, result: reportInJson ? { ...continuation,
        [WORKFLOW_FINAL_REPORT_RESULT_V1]: alreadySettled ? 'Earlier settled text'
          : invalidReport ? { ...report, arbitrary: true } : report,
      } : scenario === 'json' ? ordinary : report };
    });
    const executor = createActionExecutor({
      ...createCliActionDeps({ credentials, token: credentials.token, sessionId: '', mode: 'plain', ctx: null,
        serverId, ...(encrypted ? { serverIdentityId: serverId } : {}), serverHttpBaseUrl }),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction,
      readApprovedOperation: request => request.runId ? readApprovedOperation({ ...request, runId: request.runId }) : Promise.resolve(null),
    });
    const interrupted = new Error('test stopped before committing the Run result');
    let interrupt = restart || loseReply;
    const storage = { ...boundary, execute: async (...args: Parameters<typeof boundary.execute>) => {
      const [operation] = args;
      if (interrupt && operation.operation === 'transition' && operation.state === 'succeeded' && operation.resultEnvelope) {
        interrupt = false;
        if (loseReply) await boundary.execute(...args);
        throw interrupted;
      }
      return boundary.execute(...args);
    } };
    const coordinate = (claimed: Parameters<ReturnType<typeof createProductionWorkflowRunCoordinator>>[0]) =>
      runWithServerHttpBaseUrl({ serverId, serverApiUrl: serverHttpBaseUrl }, () => createProductionWorkflowRunCoordinator({ accountId, machineId, storage,
      token: people.installed.credentials.token,
      requesterWorkAttributionV1: { accountId, serverId, machineId, installationId: 'report-installation' },
      execution: {
        credentials: scenario === 'wrong sign-in' ? people.installed.credentials : credentials,
        serverId, ...(encrypted ? { serverIdentityId: serverId } : {}), action: { executor, buildContext: async execution => ({
          ...buildWorkflowActionContext(execution),
          ...(reportRequesterSession ? { runtimeAccountId: accountId } : {}),
        }),
          observeRun: async () => { throw new Error('unexpected child Run'); } },
        detachedRun: { actionExecutor: executor, buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) },
        machineAdmissionTransport: async () => { throw new Error('unexpected Session start'); },
        resolveExistingSessionConversation: async () => { throw new Error('unexpected Session lookup'); },
      },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => accountEncryption,
      isAcceptedAuthorizationCurrent: async () => true,
      resolveCurrentWorkspaceRefs: async () => scenario === 'no project' ? [] : [
        { id: 'checkout', serverId: 'other-home', machineId, rootPath: '/accepted', projectKey: 'foreign-project', createdAtMs: 1 },
        { id: 'checkout', serverId, machineId, rootPath: '/accepted', projectKey: acceptedProjectKey, createdAtMs: 1 },
      ],
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      })(claimed));
    let attempt = 0;
    const claim = () => ({ runId, attempt, expectedRevision: boundary.run().revision, acceptedEnvelope, accountCurrentness,
      ...(automationCause ? { automationId, automationCause, causeWorkDepth: 0 } : {}) });
    const details = (id = artifactId) => {
      const row = artifacts.rows.get(id);
      if (typeof row?.provenance !== 'string') return;
      return openPlainArtifactRevisionDetailsV1({ artifactId: id, bodyVersion: Number(row.bodyVersion), provenance: row.provenance });
    };
    const expectStoredChecks = () => expect(details()?.checks?.items).toEqual(checks);
    let firstReturn: ReturnType<typeof readArtifactReturnedV1> = null;
    if (restart) {
      await expect(coordinate(claim())).rejects.toBe(interrupted);
      expect(boundary.resultEnvelope()).toBeNull();
      firstReturn = readArtifactReturnedV1(details());
      expect(firstReturn, JSON.stringify(log.mock.calls)).toMatchObject({
        by: { kind: 'workflow_run', id: runId }, bodyVersion: nested ? 2 : 1,
      });
      if (!nested) expectStoredChecks();
    }

    if (scenario === 'lost claim') {
      await expect(coordinate({ ...claim(), signal: lease.signal })).rejects.toBe(leaseLost);
      expect(boundary.resultEnvelope()).toBeNull();
      expect(boundary.run().state).toBe('running');
      expect(readArtifactReturnedV1(details())).toBeNull();
    }

    if (retry) {
      expect(await coordinate(claim())).toMatchObject({ state: 'interrupted' });
      expect(boundary.resultEnvelope()).toBeNull();
      expect(readArtifactReturnedV1(details())).toBeNull();
      const failed = boundary.rows().find(row => row.index.lifecycle === 'failed');
      if (!failed) throw new Error('Missing failed report Action');
      const reader = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => accountId,
        resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
        storage: boundary,
        observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
          runId, credentials, machineId, progress,
          getRun: async () => { throw new Error('Report Action does not start a child Run'); },
        }),
        normalizeAbsolutePath: path => path,
        randomBytes: () => { throw new Error('Plain Account requires no keys'); },
        definitions: { get: async () => { throw new Error('The accepted snapshot owns the Run definition'); } },
      });
      const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } as const;
      const { invocation } = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: failed.index.id }, context,
      }));
      const availability = invocation.recoveryAvailability?.retry;
      if (availability?.kind !== 'available') throw new Error(`Retry unavailable: ${JSON.stringify(availability)}`);
      const recovery = WorkflowActionOutputSchemasV1[WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1].parse(await reader.execute({
        actionId: WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1, context,
        input: { runId, expectedRevision: boundary.run().revision, invocation: { recordId: failed.index.id },
          causalInvocationIds: availability.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } },
      }));
      expect(recovery.disposition).toBe('accepted');
      attempt = 1;
      await boundary.execute({ operation: 'transition', runId, parentAttempt: attempt, state: 'claimed',
        expectedRevision: boundary.run().revision, checkpointEnvelope: boundary.checkpointEnvelope()! });
    }
    const outcome = await coordinate(claim());
    expect(outcome, JSON.stringify(log.mock.calls)).toMatchObject({ state: 'succeeded' });
    expect(boundary.run().state).toBe('succeeded');
    const persisted = openWorkflowFinalResultStoredEnvelopeV1({
      ...runCrypto, binding: { v: 1, purpose: 'final_result', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(boundary.resultEnvelope()),
    });
    if (persisted.kind !== 'available') throw new Error('missing committed Run result');
    expect(artifacts.rows.size).toBe(nested ? 2 : 1);
    expect(invokeContributedAction).toHaveBeenCalledTimes(scenario === 'receipt' ? 0 : retry ? 2 : 1);
    const id = [...artifacts.rows.keys()][0]!;
    if (nested) {
      const readReturned = async (id = artifactId) => {
        if (!encrypted) return readArtifactReturnedV1(details(id));
        const store = createAccountArtifactStore({ credentials, serverIdentityId: serverId,
          getAccountEncryptionMode: async () => 'e2ee' });
        const artifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.read(id));
        if (!artifact) throw new Error(`Missing Artifact ${id}`);
        return readArtifactReturnedV1(artifact.provenance);
      };
      const expectedText = `Finished\nThe document, version 2 (Artifact ${artifactId})`;
      if (!reportRequesterSession) throw new Error('Missing originating Session');
      const originInput = createWorkflowOriginContextInputPort({
        accountId, originSessionId: reportRequesterSession, machineId,
        sessionEncryptionMode: accountCurrentness.mode,
        resolveEncryption: async () => accountEncryption,
        storage: { execute: async operation => operation.operation === 'delivery.pull'
          ? { runs: [await boundary.execute({ operation: 'get', runId })] }
          : boundary.execute(operation) },
        readDispatchFact: async () => 'not_dispatched',
        onDispatchedInput: () => { throw new Error('The report should not dispatch a Workflow step'); },
        onError: error => { throw error; },
      });
      const wake = await originInput.take(new AbortController().signal);
      if (wake?.kind !== 'worker_update') throw new Error('Missing Workflow return to originating Agent');
      const { report: _report, ...legacyFinalResult } = persisted.content;
      const legacyUpdate = composeWorkflowRunWorkerUpdateV1({ run: boundary.run(), finalResult: legacyFinalResult });
      if (!legacyUpdate) throw new Error('Missing legacy update');
      expect(renderWorkerUpdatePromptBlockV1(wake.promptUpdate ?? wake.update))
        .toBe(renderWorkerUpdatePromptBlockV1(legacyUpdate));
      expect(wake.update).toMatchObject({ result: 'Finished', deliverables: [
        { artifactId, bodyVersion: 2, title: 'The document' },
      ] });
      expect(persisted.content.result).toEqual({ kind: 'text', value: expectedText });
      expect(interrupt).toBe(false);
      expect(reportInvocationId).toBeDefined();
      expect(persisted.content.producerInvocation.recordId).toBe(reportInvocationId);
      expect(composeWorkflowRunWorkerUpdateV1({ run: boundary.run(), finalResult: persisted.content }))
        .toMatchObject({ result: 'Finished', deliverables: [
          { kind: 'artifact', artifactId, bodyVersion: 2, title: 'The document' },
        ], transcriptPointer: { invocationRecordId: reportInvocationId } });
      if (encrypted) {
        expect(boundary.resultEnvelope()).not.toContain(artifactId);
        expect(boundary.resultEnvelope()).not.toContain('The document');
      }
      expect(outcome).toMatchObject({ finalOutput: expectedText, finalResult: persisted.content });
      expect(artifacts.rows.get(artifactId)?.bodyVersion).toBe(3);
      const returned = await readReturned();
      expect(returned).toMatchObject({ by: { kind: 'workflow_run', id: runId }, bodyVersion: 2 });
      expect(returned?.forSessionId).toBe(reportRequesterSession);
      if (restart) expect(returned).toEqual(firstReturn);
      const unreturnedId = [...artifacts.rows.keys()].find(id => id !== artifactId)!;
      expect(await readReturned(unreturnedId)).toBeFalsy();
      expect(await coordinate(claim())).toMatchObject({ finalResult: persisted.content });
      expect(await readReturned()).toEqual(returned);
      expect(artifacts.writes.mock.calls.filter(([url, input]) => updateIsMetadata(input)
        && new URL(url).pathname === `/v1/artifacts/${artifactId}`)).toHaveLength(1);
    } else if (reportInJson) {
      const expectedText = alreadySettled ? 'Earlier settled text' : `Finished\nThe document, version 1 (Artifact ${artifactId})`
        + (refused ? ': It couldn’t be added to the results.' : '');
      const expectedValue = { ...continuation, [WORKFLOW_FINAL_REPORT_RESULT_V1]: invalidReport
        ? { summary: 'Finished', deliverables: [{ kind: 'artifact', artifactId, bodyVersion: 1, title: 'The document', checks }],
          arbitrary: true } : expectedText };
      expect(outcome.finalOutput).toEqual(expectedValue);
      expect(persisted.content.result).toEqual({ kind: 'json', value: expectedValue });
      const reopened = await coordinate(claim());
      expect(reopened).toMatchObject({ state: 'succeeded', finalOutput: expectedValue, finalResult: persisted.content });
      expect(projectWorkflowFinalResultDeliverableTextV1(persisted.content)).toBe(invalidReport ? null : expectedText);
      const returned = readArtifactReturnedV1(details());
      const update = composeWorkflowRunWorkerUpdateV1({ run: boundary.run(), finalResult: persisted.content });
      if (!alreadySettled && !invalidReport) {
        expect(update).toMatchObject({ result: 'Finished', deliverables: [
          { kind: 'artifact', artifactId, bodyVersion: 1, title: 'The document',
            ...(refused ? { notKept: { code: 'artifact_owner_mismatch' } } : {}) },
        ] });
      }
      if (refused || alreadySettled || invalidReport) {
        expect(returned).toBeFalsy();
        if (refused) expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', { code: 'artifact_owner_mismatch' });
      } else {
        expect(returned).toMatchObject({ by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 });
        expect(details()).toHaveProperty('projectKey', acceptedProjectKey);
        expect(returned?.forSessionId).toBeUndefined();
        if (restart) expect(returned).toEqual(firstReturn);
      }
    } else if (scenario === 'receipt' || scenario === 'json') {
      expect(JSON.stringify(persisted.content.result)).toBe(JSON.stringify({ kind: 'json', value: scenario === 'json' ? ordinary
        : { artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 } } }));
      expect(readArtifactReturnedV1(details(id))).toBeFalsy();
    } else if (existing) {
      expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', {
        code: 'workflow_report_requester_account_mismatch',
      });
      expect(artifactId).toBe(existing.artifactId);
      expect(artifacts.rows.get(artifactId)).toEqual(existing.stored);
      expect(readArtifactReturnedV1(details())).toBeNull();
      expect(read.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/artifacts'))).toEqual([]);
    } else if (scenario === 'foreign' || scenario === 'wrong sign-in') {
      expect(persisted.content.result).toEqual({ kind: 'text', value: `Finished\nThe document, version 1 (Artifact ${artifactId}): It couldn’t be added to the results.` });
      expect(readArtifactReturnedV1(details())).toBeFalsy();
      expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', {
        code: scenario === 'foreign' ? 'artifact_owner_mismatch' : 'requester_account_context_unavailable',
      });
    } else {
      expect(persisted.content.result, JSON.stringify(log.mock.calls)).toEqual({ kind: 'text', value: `Finished\nThe document, version 1 (Artifact ${artifactId})`
        + (scenario === 'workspace file' ? '\nreport.md: Not kept.' : '') });
      expect(details()).toMatchObject({ returned: { by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 } });
      expect(details()?.projectKey).toBe(scenario === 'no project' ? undefined : acceptedProjectKey);
      expect(details()?.projectSourceId).toBeUndefined();
      expect(readArtifactReturnedV1(details())?.by).toEqual({ kind: 'workflow_run', id: runId });
      expect(readArtifactReturnedV1(details())?.forSessionId).toBeUndefined();
      expectStoredChecks();
      if (restart) {
        expect(readArtifactReturnedV1(details())).toEqual(firstReturn);
        expect(artifacts.rows.get(artifactId)?.bodyVersion).toBe(1);
      }
    }
    const mutations = artifacts.writes.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/artifacts') && new URL(url).pathname !== '/v1/artifacts/read');
    const expectedWrites = nested ? 5 : existing ? 0
      : scenario === 'lost claim' ? 3
        : ['receipt', 'json', 'foreign', 'wrong sign-in'].includes(scenario) || refused || alreadySettled || invalidReport ? 1 : 2;
    expect(mutations).toHaveLength(expectedWrites);
    for (const [url, , config] of mutations) {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    }
  },
);
