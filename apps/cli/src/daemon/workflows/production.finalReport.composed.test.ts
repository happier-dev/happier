import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { WorkflowApprovedOperationV1Schema } from '@happier-dev/protocol';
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
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowFinalResultDeliverableTextV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_CONTINUATION_REVISION_RESULT_V1, WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { openWorkflowFinalResultStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { logger } from '@/ui/logger';

import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { createProductionWorkflowRunCoordinator } from './production';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = 'report-run';
const machineId = 'report-machine';
const serverId = 'report-home';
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
const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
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

afterEach(() => vi.restoreAllMocks());

it.each(['person', 'guest', 'automation manual', 'automation scheduled', 'no project', 'foreign', 'restart', 'lost claim', 'receipt', 'json',
  'workspace file', 'wrong sign-in', 'null requester', 'returned report', 'returned report restart', 'returned report refused',
  'returned report already settled', 'returned report invalid', 'returned report after Retry'] as const)(
  'settles a selected Action output through the Run result (%s)', async scenario => {
    const people = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId: 'guest' },
      foreign: { accountId: 'other-owner' }, sessionId: 'unrelated-session' });
    const reportInJson = scenario.startsWith('returned report');
    const alreadySettled = scenario === 'returned report already settled';
    const listDefinitions = () => closeDefinitions(reportInJson && !alreadySettled);
    const requester = reportInJson || scenario === 'guest' || scenario === 'wrong sign-in' ? people.requester : people.installed;
    const { accountId } = requester;
    const artifacts = createPlainAccountArtifactHttpBoundary(accountId);
    const credentials = requester.credentials;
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

    const restart = scenario === 'restart' || scenario === 'returned report restart';
    const retry = scenario === 'returned report after Retry';
    const refused = scenario === 'returned report refused';
    const invalidReport = scenario === 'returned report invalid';
    const continuation = { [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: '3'.repeat(40), counter: 2, outcomes: ['kept'] };
    const nullRequester = scenario === 'null requester';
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
    const origin = automationCause ? { kind: 'automation' as const, automationId, cause: automationCause } : { kind: 'direct' as const };
    const acceptedOrigin = { kind: 'direct' as const,
      ...(scheduled ? {} : { authenticatedStarterV1: { requestRef: 'start-report', requester: { accountId, serverId } } }),
      ...(nullRequester ? { actionRequestAttributionV1: {
        requestRef: 'start-report', requester: null, persona: { serverId, sessionId: people.agentSession.sessionId }, origin: null,
      } } : {}),
    };
    const finalBlock = scenario === 'receipt' ? 'create' : 'close';
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      ...(existing ? [] : [{ kind: 'action' as const, id: 'create', actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: {
        header: { kind: 'literal' as const, value: createDocument.header },
        body: { kind: 'literal' as const, value: createDocument.body },
      } }]),
      ...(scenario === 'receipt' ? [] : [{ kind: 'action' as const, id: 'close', actionId, input: {
        artifactId: existing ? { kind: 'literal' as const, value: existing.artifactId }
          : { kind: 'result' as const, producer: { blockId: 'create', scope: { kind: 'current' as const } }, path: ['artifactId'] },
      } }]),
    ], finalOutput: { kind: 'result', producer: { blockId: finalBlock, scope: { kind: 'current' } }, path: [] } };
    const project = { machineId, directory: '/accepted/docs', checkoutRootPath: '/accepted',
      ...(automationCause || scenario === 'no project' ? {} : { workspaceRefId: 'checkout' }) };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition, context: { source: automationCause ? { kind: 'automation', automationId } : { kind: 'inline' },
        inputs: {}, machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project }, origin: acceptedOrigin,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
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
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...accepted.snapshot, ...(approvedOperation ? { approvedOperation } : {}) },
    }));
    const boundary = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin, acceptedEnvelope,
      keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) });
    const readApprovedOperation = createWorkflowApprovedOperationReader({
      storage: boundary, nativeAccountId: accountId,
      resolveEncryption: async () => ({ witness: accountCurrentness, runCrypto: { mode: 'plain' } }),
    });
    const lease = new AbortController();
    const leaseLost = new Error('test claim lost its lease');
    const writeHome = artifacts.writes.getMockImplementation()!;
    artifacts.writes.mockImplementation(async (url, input, config) => {
      const { pathname } = new URL(url);
      if (pathname === '/v3/automations/runs/workflow-storage') {
        return { status: 200, data: await boundary.execute(input) };
      }
      const id = pathname.slice('/v1/artifacts/'.length);
      const current = artifacts.rows.get(id);
      if (!pathname.startsWith('/v1/artifacts/') || !current) return writeHome(url, input, config);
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
      const report = { summary: 'Finished', deliverables: [
        { kind: 'artifact', artifactId, bodyVersion: 1, title: 'The document', checks },
        ...(scenario === 'workspace file' ? [{ kind: 'workspace_file', sessionId: people.agentSession.sessionId, path: 'report.md' }] : []),
      ] };
      return { ok: true as const, result: reportInJson ? { ...continuation,
        [WORKFLOW_FINAL_REPORT_RESULT_V1]: alreadySettled ? 'Earlier settled text'
          : invalidReport ? { ...report, arbitrary: true } : report,
      } : scenario === 'json' ? ordinary : report };
    });
    const executor = createActionExecutor({
      ...createCliActionDeps({ credentials, token: credentials.token, sessionId: '', mode: 'plain', ctx: null,
        serverId, serverHttpBaseUrl }),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction,
      readApprovedOperation: request => request.runId ? readApprovedOperation({ ...request, runId: request.runId }) : Promise.resolve(null),
    });
    const interrupted = new Error('test stopped before committing the Run result');
    let interrupt = restart;
    const storage = { ...boundary, execute: async (...args: Parameters<typeof boundary.execute>) => {
      const [operation] = args;
      if (interrupt && operation.operation === 'transition' && operation.state === 'succeeded' && operation.resultEnvelope) {
        interrupt = false;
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
        serverId, action: { executor, buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('unexpected child Run'); } },
        detachedRun: { actionExecutor: executor, buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) },
        machineAdmissionTransport: async () => { throw new Error('unexpected Session start'); },
        resolveExistingSessionConversation: async () => { throw new Error('unexpected Session lookup'); },
      },
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      resolveCurrentWorkspaceRefs: async () => scenario === 'no project' ? [] : [
        { id: 'checkout', serverId: 'other-home', machineId, rootPath: '/accepted', projectKey: 'foreign-project', createdAtMs: 1 },
        { id: 'checkout', serverId, machineId, rootPath: '/accepted', projectKey: 'accepted-project', createdAtMs: 1 },
      ],
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      })(claimed));
    let attempt = 0;
    const claim = () => ({ runId, attempt, expectedRevision: boundary.run().revision, acceptedEnvelope, accountCurrentness,
      ...(automationCause ? { automationId, automationCause, causeWorkDepth: 0 } : {}) });
    const header = (id = artifactId) => decodePlainArtifactStoredContent(String(artifacts.rows.get(id)?.header));
    const expectStoredChecks = () => {
      const provenance = artifacts.rows.get(artifactId)?.provenance;
      expect(provenance).toEqual(expect.any(String));
      expect(decodePlainArtifactStoredContent(String(provenance))).toMatchObject({
        artifactId, bodyVersion: 1, provenance: { checks: { items: checks } },
      });
    };
    let firstReturn: ReturnType<typeof readArtifactReturnedV1> = null;
    if (restart) {
      await expect(coordinate(claim())).rejects.toBe(interrupted);
      expect(boundary.resultEnvelope()).toBeNull();
      firstReturn = readArtifactReturnedV1(header());
      expect(firstReturn, JSON.stringify(log.mock.calls)).toMatchObject({ by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 });
      expectStoredChecks();
    }

    if (scenario === 'lost claim') {
      await expect(coordinate({ ...claim(), signal: lease.signal })).rejects.toBe(leaseLost);
      expect(boundary.resultEnvelope()).toBeNull();
      expect(boundary.run().state).toBe('running');
      expect(readArtifactReturnedV1(header())).toBeNull();
    }

    if (retry) {
      expect(await coordinate(claim())).toMatchObject({ state: 'interrupted' });
      expect(boundary.resultEnvelope()).toBeNull();
      expect(readArtifactReturnedV1(header())).toBeNull();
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
    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(boundary.run().state).toBe('succeeded');
    const persisted = openWorkflowFinalResultStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(boundary.resultEnvelope()),
    });
    if (persisted.kind !== 'available') throw new Error('missing committed Run result');
    expect(artifacts.rows.size).toBe(1);
    expect(invokeContributedAction).toHaveBeenCalledTimes(scenario === 'receipt' ? 0 : retry ? 2 : 1);
    const id = [...artifacts.rows.keys()][0]!;
    if (reportInJson) {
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
      const returned = readArtifactReturnedV1(header());
      if (refused || alreadySettled || invalidReport) {
        expect(returned).toBeFalsy();
        if (refused) expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', { code: 'artifact_owner_mismatch' });
      } else {
        expect(returned).toMatchObject({ by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 });
        expect(header()).toHaveProperty('projectKey', 'accepted-project');
        expect(returned?.forSessionId).toBeUndefined();
        if (restart) expect(returned).toEqual(firstReturn);
      }
    } else if (scenario === 'receipt' || scenario === 'json') {
      expect(JSON.stringify(persisted.content.result)).toBe(JSON.stringify({ kind: 'json', value: scenario === 'json' ? ordinary
        : { artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 } } }));
      expect(readArtifactReturnedV1(header(id))).toBeFalsy();
    } else if (existing) {
      expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', {
        code: 'workflow_report_requester_account_mismatch',
      });
      expect(artifactId).toBe(existing.artifactId);
      expect(artifacts.rows.get(artifactId)).toEqual(existing.stored);
      expect(readArtifactReturnedV1(header())).toBeNull();
      expect(read.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/artifacts'))).toEqual([]);
    } else if (scenario === 'foreign' || scenario === 'wrong sign-in') {
      expect(persisted.content.result).toEqual({ kind: 'text', value: `Finished\nThe document, version 1 (Artifact ${artifactId}): It couldn’t be added to the results.` });
      expect(readArtifactReturnedV1(header())).toBeFalsy();
      expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', {
        code: scenario === 'foreign' ? 'artifact_owner_mismatch' : 'requester_account_context_unavailable',
      });
    } else {
      expect(persisted.content.result, JSON.stringify(log.mock.calls)).toEqual({ kind: 'text', value: `Finished\nThe document, version 1 (Artifact ${artifactId})`
        + (scenario === 'workspace file' ? '\nreport.md: Not kept.' : '') });
      expect(header()).toMatchObject({ returned: { by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 } });
      if (scenario === 'no project') expect(header()).not.toHaveProperty('projectKey');
      else expect(header()).toHaveProperty('projectKey', 'accepted-project');
      expect(readArtifactReturnedV1(header())?.by).toEqual({ kind: 'workflow_run', id: runId });
      expect(readArtifactReturnedV1(header())?.forSessionId).toBeUndefined();
      expectStoredChecks();
      if (restart) {
        expect(readArtifactReturnedV1(header())).toEqual(firstReturn);
        expect(artifacts.rows.get(artifactId)?.bodyVersion).toBe(1);
      }
    }
    const mutations = artifacts.writes.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/artifacts') && new URL(url).pathname !== '/v1/artifacts/read');
    const expectedWrites = existing ? 0
      : scenario === 'lost claim' || restart ? 3
        : ['receipt', 'json', 'foreign', 'wrong sign-in'].includes(scenario) || refused || alreadySettled || invalidReport ? 1 : 2;
    expect(mutations).toHaveLength(expectedWrites);
    for (const [url, , config] of mutations) {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    }
  },
);
