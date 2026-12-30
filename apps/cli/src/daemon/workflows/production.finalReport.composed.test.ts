import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { WorkflowApprovedOperationV1Schema } from '@happier-dev/protocol';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createActionExecutor, getActionSpec } from '@happier-dev/protocol/actions';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { ARTIFACT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { openWorkflowFinalResultStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { logger } from '@/ui/logger';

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
const listDefinitions = () => [ActionDefinitionV1Schema.parse({
  kindVersion: 1, id: actionId, title: 'Produce report', description: null, safety: 'safe', placements: [],
  slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
  inputSchema: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'], additionalProperties: false },
  outputSchema: { type: 'object', additionalProperties: true },
})];

afterEach(() => vi.restoreAllMocks());

it.each(['person', 'guest', 'automation manual', 'automation scheduled', 'no project', 'foreign', 'restart', 'receipt', 'json',
  'workspace file', 'wrong sign-in'] as const)(
  'settles a selected Action output through the Run result (%s)', async scenario => {
    const people = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId: 'guest' },
      foreign: { accountId: 'other-owner' }, sessionId: 'unrelated-session' });
    const requester = scenario === 'guest' || scenario === 'wrong sign-in' ? people.requester : people.installed;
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

    const scheduled = scenario === 'automation scheduled';
    const automationCause = scheduled ? scheduledCause
      : scenario === 'automation manual' ? { kind: 'manual' as const, invokedAt: 1 } : undefined;
    const origin = automationCause ? { kind: 'automation' as const, automationId, cause: automationCause } : { kind: 'direct' as const };
    const acceptedOrigin = { kind: 'direct' as const,
      ...(scheduled ? {} : { authenticatedStarterV1: { requestRef: 'start-report', requester: { accountId, serverId } } }),
    };
    const finalBlock = scenario === 'receipt' ? 'create' : 'close';
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'create', actionId: ARTIFACT_CREATE_ACTION_ID_V1, input: {
        header: { kind: 'literal', value: createDocument.header },
        body: { kind: 'literal', value: createDocument.body },
      } },
      ...(scenario === 'receipt' ? [] : [{ kind: 'action' as const, id: 'close', actionId, input: {
        artifactId: { kind: 'result' as const, producer: { blockId: 'create', scope: { kind: 'current' as const } }, path: ['artifactId'] },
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
      artifacts.rows.set(id, { ...current, header: update.header, headerVersion: headerVersion + 1,
        ...(update.provenance === undefined ? {} : { provenance: update.provenance }) });
      return { status: 200, data: { success: true, headerVersion: headerVersion + 1, bodyVersion } };
    });
    const checks = [{ name: 'Opened the document', outcome: 'passed' }] as const;
    const ordinary = { summary: 'Ordinary JSON', deliverables: [{ kind: 'preview_url', url: 'https://report-home.test/' }], value: [7, null, 'x'] };
    let artifactId = '';
    const invokeContributedAction = vi.fn(async ({ input, context }: Parameters<NonNullable<
      Parameters<typeof createActionExecutor>[0]['invokeContributedAction']>>[0]) => {
      expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', runId,
        ...(automationCause ? { automation: { automationId, cause: automationCause } } : {}),
        ...(scheduled ? {} : { authenticatedStarterV1: { requester: { accountId } } }) });
      if (scheduled) expect(context.actionCaller).not.toHaveProperty('authenticatedStarterV1');
      artifactId = String(Reflect.get(input as object, 'artifactId'));
      if (scenario === 'foreign') {
        artifacts.rows.set(artifactId, { ...artifacts.rows.get(artifactId), ownerAccountId: people.foreign.accountId, access: 'view' });
      }
      return { ok: true as const, result: scenario === 'json' ? ordinary : { summary: 'Finished', deliverables: [
        { kind: 'artifact', artifactId, bodyVersion: 1, title: 'The document', ...(scenario === 'restart' ? {} : { checks }) },
        ...(scenario === 'workspace file' ? [{ kind: 'workspace_file', sessionId: people.agentSession.sessionId, path: 'report.md' }] : []),
      ] } };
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
    let interrupt = scenario === 'restart';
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
    const claim = () => ({ runId, attempt: 0, expectedRevision: boundary.run().revision, acceptedEnvelope, accountCurrentness,
      ...(automationCause ? { automationId, automationCause, causeWorkDepth: 0 } : {}) });
    const header = (id = artifactId) => decodePlainArtifactStoredContent(String(artifacts.rows.get(id)?.header));
    if (scenario === 'restart') {
      await expect(coordinate(claim())).rejects.toBe(interrupted);
      expect(boundary.resultEnvelope()).toBeNull();
      expect(readArtifactReturnedV1(header()), JSON.stringify(log.mock.calls)).toMatchObject({ by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 });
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
    expect(invokeContributedAction).toHaveBeenCalledTimes(scenario === 'receipt' ? 0 : 1);
    const id = [...artifacts.rows.keys()][0]!;
    if (scenario === 'receipt' || scenario === 'json') {
      expect(JSON.stringify(persisted.content.result)).toBe(JSON.stringify({ kind: 'json', value: scenario === 'json' ? ordinary
        : { artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 } } }));
      expect(readArtifactReturnedV1(header(id))).toBeFalsy();
    } else if (scenario === 'foreign' || scenario === 'wrong sign-in') {
      expect(persisted.content.result).toEqual({ kind: 'text', value: 'Finished\nThe document: It couldn’t be added to the results.' });
      expect(readArtifactReturnedV1(header())).toBeFalsy();
      expect(log).toHaveBeenCalledWith('[Artifacts] Could not record return', {
        code: scenario === 'foreign' ? 'not_found' : 'requester_account_context_unavailable',
      });
    } else {
      expect(persisted.content.result, JSON.stringify(log.mock.calls)).toEqual({ kind: 'text', value: `Finished\nThe document, version 1 (Artifact ${artifactId})`
        + (scenario === 'workspace file' ? '\nreport.md: Not kept.' : '') });
      expect(header()).toMatchObject({ returned: { by: { kind: 'workflow_run', id: runId }, bodyVersion: 1 } });
      if (scenario === 'no project') expect(header()).not.toHaveProperty('projectKey');
      else expect(header()).toHaveProperty('projectKey', 'accepted-project');
      expect(readArtifactReturnedV1(header())?.by).toEqual({ kind: 'workflow_run', id: runId });
      expect(readArtifactReturnedV1(header())?.forSessionId).toBeUndefined();
      if (scenario !== 'restart') {
        const provenance = artifacts.rows.get(artifactId)?.provenance;
        expect(provenance).toEqual(expect.any(String));
        expect(decodePlainArtifactStoredContent(String(provenance))).toMatchObject({
          artifactId, bodyVersion: 1, provenance: { checks: { items: checks } },
        });
      }
    }
    const mutations = artifacts.writes.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/artifacts') && new URL(url).pathname !== '/v1/artifacts/read');
    expect(mutations).toHaveLength(['receipt', 'json', 'foreign', 'wrong sign-in'].includes(scenario) ? 1 : 2);
    for (const [url, , config] of mutations) {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    }
  },
);
