import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { WorkflowDefinitionSchema } from '@happier-dev/protocol/workflows';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createWorkflowCoordinator } from './coordinator';
import { createWorkflowActionContextResolver } from './workflowActionContext';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { encodeBase64 } from '@/api/encryption';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { renderWorkflowSessionStepInput } from './sessionStepExecutor';
import { ActionsSettingsV1Schema, ExternalActionExecutionAuthorizationV1Schema, TargetActionApprovalRequestV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunSummaryV1Schema,
  SessionAgentSpawnPolicyV1StrictSchema, WorkflowAcceptedSnapshotV1Schema, openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type JsonValue, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { PLUGIN_MANIFEST as databaseWorkbench } from '../../../../../packages/plugins/database-workbench/src/manifest.js';
import { PLUGIN_MANIFEST as machineServices } from '../../../../../packages/plugins/machine-services/src/manifest.js';
import { httpRequestActions } from '../../../../../packages/plugins/machine-services/src/httpRequest.js';

const pluginId = 'happier.channels';
const localId = 'conversation/start-v1';
const actionId = `${pluginId}/actions/${localId}`;
const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
const authorization = { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const };
const inputSchema = { type: 'object', properties: {
  routerBindingId: { type: 'string' }, audienceGroupId: { type: 'string' }, subject: { type: 'string' },
  sessionId: { type: 'string' }, content: { type: 'object', properties: {
    text: { type: 'string' }, html: { type: 'string' },
  }, required: ['text'], additionalProperties: false },
}, required: ['routerBindingId', 'audienceGroupId', 'subject', 'sessionId', 'content'], additionalProperties: false } satisfies PluginJsonSchemaV2;
const outputSchema = { type: 'object', properties: { kind: { const: 'accepted' }, custodyId: { type: 'string' } },
  required: ['kind', 'custodyId'], additionalProperties: false };

describe('workflow contributed Action leaves', () => {
  it.each(['plain', 'e2ee'] as const)('reads each saved Data View once per Repeat step on a %s Account', async (mode) => {
    const { default: fastify } = await import('fastify');
    const { randomUUID } = await import('node:crypto');
    const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
    const { createAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    const { createResourceDataKey } = await import('@/api/encryption/resourceDataKey');
    const { encryptWithDataKey } = await import('@/api/encryption');
    const { createCliArtifactActions } = await import('@/session/actions/artifactActions');
    const { registerAccountArtifactRoutes, registerAccountHomeHttp } = await import('@/session/actions/widgetApproval.testkit');
    const { installAxiosFastifyAdapter } = await import('@/testkit/http/axiosAdapter');
    const { withReopenedWorkbenchEngineQuery } = await import('@/plugins/runtime/lifecycle/contributions/installedWorkbenchEngine.test-support');
    const { plugin } = await import('../../../../../packages/plugins/analytics-views/src/manifest');
    const engine = await import('../../../../../packages/plugins/database-clickhouse/src/index');
    const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
    const { ANALYTICS_VIEW_ACTION_IDS, ARTIFACT_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
    const { encodePlainArtifactStoredContent } = await import('@happier-dev/protocol');
    const { encodeAnalyticsViewArtifact, DatabaseStatementReadSavedQueryInputV1Schema } = await import('@happier-dev/database-protocol/v1');
    const { runViewStatement } = await import('../../../../../packages/plugins/analytics-views/src/actionIds');
    const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
    type ActionsService = import('@happier-dev/plugin-sdk/actions').ActionsService;

    const accountId = 'owner';
    const origin = 'https://view-home.test';
    const app = fastify();
    const reads: string[] = [];
    app.addHook('onRequest', async request => {
      const match = /^\/v1\/artifacts\/([^/?]+)(?:\?|$)/.exec(request.url);
      if (request.method === 'GET' && match) reads.push(match[1]!);
    });
    registerAccountHomeHttp(app, { accountId, serverId: 'home', encryptionMode: mode });
    const home = registerAccountArtifactRoutes(app, accountId, { encryptionMode: mode });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      expect(url.hostname).toBe('fixture-clickhouse');
      expect(String(init.body)).toMatch(/^SELECT (1|42 AS value)$/);
      return String(init.body) === 'SELECT 1' ? new Response('["1"]\n["UInt8"]\n["1"]\n')
        : new Response('["value"]\n["UInt64"]\n["42"]\n');
    });
    try {
      await runWithServerHttpBaseUrl(origin, () => withReopenedWorkbenchEngineQuery(engine, {
        connectionString: 'clickhouse://fixture@fixture-clickhouse:8123/default?transport=http', sql: 'SELECT 42 AS value',
      }, async query => {
        const machineKey = new Uint8Array(32).fill(7);
        const encryption = { type: 'dataKey' as const, machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey };
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const artifacts = createAccountArtifactStore({ credentials: { token, encryption: mode === 'plain' ? null : encryption },
          getAccountEncryptionMode: async () => mode });
        const unused = (): never => { throw new Error('Unexpected operation while reading saved Data Views'); };
        const artifactAction = createCliArtifactActions({ store: artifacts, beforeDelete: unused, resolvePublishCaller: unused });
        const alpha = { title: 'Alpha', id: randomUUID() };
        const beta = { title: 'Beta', id: randomUUID() };
        for (const { id, title } of [alpha, beta]) {
          const { header, body } = encodeAnalyticsViewArtifact({ title,
            source: { kind: 'database-query', savedQuery: query.ref }, presentation: { kind: 'table' } });
          if (mode === 'plain') {
            home.seed(id, encodePlainArtifactStoredContent(header), encodePlainArtifactStoredContent({ body }));
          } else {
            const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', mode, credentials: { encryption } });
            if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Artifact key');
            home.seed(id, encodeBase64(encryptWithDataKey(header, key.dataKey)), encodeBase64(encryptWithDataKey({ body }, key.dataKey)), key.dataEncryptionKey);
          }
        }

        const localId = ANALYTICS_VIEW_ACTION_IDS.read;
        const actionId = formatQualifiedPluginActionId({ pluginId: plugin.manifest.id, localId });
        const declared = plugin.manifest.contributes.actions?.find(action => action.id === localId);
        const action = ActionDefinitionV1Schema.parse({ kindVersion: 1, id: actionId, title: 'Read Data View', description: null,
          safety: 'safe', placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true },
          inputHints: null, inputSchema: declared?.inputSchema, outputSchema: declared?.resultSchema });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          listContributedActionDefinitions: () => [action], readContributedActionSchemas: createCommittedContributedActionSchemaReader(() => [action]),
          async invokeContributedAction({ input, context }) {
            const execute = (async (ref: string | import('@happier-dev/plugin-sdk').PluginContributionRef, value: JsonValue,
              options?: { signal?: AbortSignal }) => {
              if (ref === ARTIFACT_GET_ACTION_ID_V1) {
                return artifactAction({ actionId: ref, input: value, context, signal: options?.signal, readOnly: true });
              }
              expect(ref).toEqual(runViewStatement);
              const { savedQuery, parameters } = DatabaseStatementReadSavedQueryInputV1Schema.parse(value);
              expect(savedQuery).toEqual(query.ref);
              return query.invokeStatement({ parameters }, accountId, { signal: options?.signal });
            }) as ActionsService['execute'];
            const result = await kit.invokeAction(localId, input as JsonValue, { requesterAccount: { accountId }, surface: 'cli', signal: context.signal,
              services: { actions: { execute, observe: unused, executeAdmittedTargetedOperation: unused,
                observeAdmittedTargetedOperation: unused, executeWithExecutionOrigin: unused,
                executeAdmittedTargetedOperationWithExecutionOrigin: unused } } });
            return { ok: true, result };
          },
        });
        const repeat = (count: number, order: readonly (typeof alpha)[]): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: {}, blocks: [
          { kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: count } }, body: order.map(({ id }, index) => ({
            kind: 'action', id: `read-${index}`, actionId, input: { artifactId: { kind: 'literal', value: id } },
          })) },
        ] });
        const short = repeat(2, [beta, alpha]);
        try {
          for (const [definition, count, order] of [[short, 2, [beta, alpha]], [short, 2, [beta, alpha]],
            [repeat(20, [beta, alpha]), 20, [beta, alpha]], [repeat(2, [alpha, beta]), 2, [alpha, beta]]] as const) {
            reads.length = 0;
            const store = createInMemoryWorkflowCoordinatorStore();
            const coordinator = createTestWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: unused,
              action: { executor, buildContext: async params => buildWorkflowActionContext(params), observeRun: unused },
            }, undefined, [action]);
            const result = await coordinator.run({ runId: randomUUID(), inputs: {}, definition, authorization, executionTarget: { kind: 'session' } });
            const leaves = store.list().filter(row => row.blockId.startsWith('read-'));
            expect(result, JSON.stringify(leaves)).toMatchObject({ state: 'succeeded' });
            expect(leaves.map(row => row.result)).toMatchObject(Array.from({ length: count }, () => order.map(({ title }) => ({ title }))).flat());
            expect(reads).toEqual(Array.from({ length: count }, () => order.map(({ id }) => id)).flat());
          }
        } finally { await kit.dispose(); }
      }));
    } finally {
      restoreHttp();
      vi.unstubAllGlobals();
      await app.close();
    }
  });

  it.each([
    { form: 'single', outcome: 'succeeded' },
    { form: 'batch', outcome: 'succeeded' },
    { form: 'single', outcome: 'outcome_uncertain' },
  ] as const)('settles $form SQL as $outcome after resolving a write mode loop item', async ({ form, outcome }) => {
    const sqlActionId = DATABASE_STATEMENT_RUN_ACTION_ID_V1;
    const action = databaseWorkbench.contributes.actions?.find(candidate => candidate.id === databaseActionLocalIdV1(sqlActionId));
    if (!action?.inputSchema || !action.resultSchema) throw new Error('Expected the Workbench SQL Action contract');
    const { inputSchema: sqlInput, resultSchema: sqlOutput } = action;
    const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'fixture' } as const;
    const statement = { sql: 'DELETE FROM fixture' };
    const statements = [{ ...statement, parameters: [] }];
    const operands: Record<string, WorkflowActionFieldBindingV1> = form === 'single'
      ? { statement: { kind: 'literal', value: statement } }
      : { statements: { kind: 'literal', value: statements } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'loop', id: 'modes', repetition: { kind: 'items', items: { kind: 'literal', value: ['write'] },
        execution: 'sequential', failurePolicy: 'fail_stop' }, body: [
        { kind: 'action', id: 'sql', actionId: sqlActionId, input: {
          operation: { kind: 'literal', value: 'statement.run' }, mode: { kind: 'item', field: 'value' },
          target: { kind: 'literal', value: target }, ...operands,
        } },
      ] },
    ] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition, context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => id === sqlActionId ? { inputSchema: sqlInput, outputSchema: sqlOutput } : null },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const listDefinitions = () => [ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: sqlActionId, title: 'Run SQL', description: null, safety: 'safe', placements: [], slash: null,
      bindings: null, examples: null, surfaces: { agent: true }, inputHints: null, inputSchema: sqlInput, outputSchema: sqlOutput,
    })];
    const submitted: unknown[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async ({ input }) => {
        submitted.push(input);
        if (outcome === 'outcome_uncertain') {
          return { ok: true, result: { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' } };
        }
        return { ok: true, result: { ok: true, operation: 'statement.run',
          results: [{ command: 'DELETE', columns: [], rows: [], affectedRows: '1', completeness: { complete: true } }] } };
      },
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No Session step in this Workflow'); },
      action: { executor, buildContext: async params => buildWorkflowActionContext(params),
        observeRun: async () => { throw new Error('No child Run in this Workflow'); } },
    });
    const run = { ...accepted.snapshot, runId: 'sql-loop-run' };
    const result = await coordinator.run(run);
    const row = store.list().find(row => row.blockId === 'sql');
    expect(result, JSON.stringify({ reason: row?.reason, issues: row?.validationIssues })).toMatchObject({ state: outcome });
    if (outcome === 'outcome_uncertain') {
      expect(row).toMatchObject({ lifecycle: 'outcome_uncertain', reason: 'outcome_unknown' });
      await expect(coordinator.run(run)).resolves.toMatchObject({ state: 'outcome_uncertain' });
    }
    expect(submitted).toEqual([{ operation: 'statement.run', mode: 'write', target,
      ...(form === 'single' ? { statement } : { executionMode: 'transaction', statements }),
    }]);
  });

  it.each([false, true])('retains the native result before a failing Usage delivery (review=%s)', async pauseForReview => {
    const result = { kind: 'accepted', custodyId: 'native-effect' };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'action', id: 'send', actionId, input: {}, ...(pauseForReview ? { pauseForReview } : {}) },
      ] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        readActionContract: async () => ({ inputSchema: { type: 'object', additionalProperties: false }, outputSchema }) },
    });
    if (!accepted.ok) throw new Error(accepted.error.code);
    const listDefinitions = () => [ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: actionId, title: 'Send', description: null, safety: 'safe', placements: [], slash: null,
      bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object', additionalProperties: false }, outputSchema,
    })];
    const store = createInMemoryWorkflowCoordinatorStore();
    const recorded: unknown[] = [];
    let executions = 0;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async () => { executions++; return { ok: true, result }; },
    });
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('No Session step in this Workflow'); },
      action: { executor, buildContext: async params => buildWorkflowActionContext(params),
        observeRun: async () => { throw new Error('No child Run in this Workflow'); } },
      settleActionObservation: async () => {
        recorded.push(store.list().find(row => row.blockId === 'send'));
        throw Object.assign(new Error('Usage transport unavailable'), { code: 'ECONNRESET' });
      },
    });
    const run = { ...accepted.snapshot, runId: 'usage-delivery-run' };
    const initialLifecycle = pauseForReview ? 'waiting_for_review' : 'completed';
    expect(await coordinator.run(run)).toMatchObject({ state: pauseForReview ? 'waiting_for_review' : 'succeeded' });
    expect(recorded).toEqual([expect.objectContaining({ lifecycle: initialLifecycle, result })]);
    if (pauseForReview) {
      const row = store.list().find(row => row.blockId === 'send')!;
      await store.commitFact({ key: row.key, lifecycle: 'completed', result, review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    }
    expect(await coordinator.run(run)).toMatchObject({ state: 'succeeded' });
    expect(executions).toBe(1);
  });

  it.each([
    { decision: 'approved', published: false, failed: false, review: false },
    { decision: 'rejected', published: false, failed: false, review: false },
    { decision: 'approved', published: true, failed: false, review: false },
    { decision: 'approved', published: true, failed: true, review: false },
    { decision: 'approved', published: false, failed: false, review: true },
  ] as const)('preserves output, caller and one effect ($decision, published=$published, failed=$failed, review=$review)', async ({ decision, published, failed, review }) => {
    const attribution = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const html = `<html>${'x'.repeat(120 * 1024)}</html>`;
    const content = { text: 'French morning brief', html };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }, blocks: [
      { kind: 'step', id: 'brief', document: { text: 'Produce the brief', references: [], attachments: [] },
        input: [], result: { kind: 'json', schema: { type: 'object', properties: { content: inputSchema.properties.content },
          required: ['content'], additionalProperties: false } } },
      { kind: 'action', id: 'send', actionId, ...(review ? { pauseForReview: true } : {}), input: {
        routerBindingId: { kind: 'literal', value: 'router' }, audienceGroupId: { kind: 'literal', value: 'brief' },
        subject: { kind: 'literal', value: 'Brief matinal' }, sessionId: { kind: 'literal', value: 'brief-session' },
        content: { kind: 'result', producer: { blockId: 'brief', scope: { kind: 'current' } }, path: ['content'] },
      } },
    ] };
    const guide = readFileSync(fileURLToPath(new URL('../../../../docs/content/docs/extending/email-agent-recipes.mdx', import.meta.url)), 'utf8');
    const publishedDefinition = WorkflowDefinitionSchema.parse(JSON.parse([...guide.matchAll(/```json\n([\s\S]*?)\n```/g)][2]![1]!));
    const selectedDefinition = published ? publishedDefinition : definition;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: selectedDefinition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: workspace }, origin: { kind: 'direct', originSessionId: 'brief-session', actionRequestAttributionV1: attribution }, authorization }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true, readActionContract: async id => id === actionId
        ? { inputSchema, outputSchema } : null } });
    if (!accepted.ok) throw new Error(accepted.error.code);
    expect(accepted.snapshot.authorization.admittedPermissionCeiling).toBe(published ? 'read-only' : 'default');
    attribution.requester.accountId = 'carol';
    const effects: unknown[] = [];
    const contexts: ActionExecutorContext[] = [];
    const confirmations: unknown[] = [];
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const registry = createTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined,
      actions: [{ pluginId, pluginVersion: '1.0.0', occurrenceId,
        sourceCustody: createManagedPluginSourceCustody('channels-generation'), localId,
        definition: { id: localId, dangerLevel: 'externalSideEffect', scopes: ['global'], surfaces: ['agent'],
          inputSchema, resultSchema: outputSchema, confirmation: { title: 'Send brief',
            body: 'Send this brief to the configured audience?', confirmLabel: 'Send' } },
        handler: async value => { effects.push(value); return { kind: 'accepted', custodyId: 'custody' }; } }],
      readCurrentPluginOccurrenceId: () => occurrenceId,
      resolveAuthorizationFacts: action => ({ generation: { targetGeneration: action.occurrenceId,
        desiredGeneration: action.occurrenceId, appliedGeneration: action.occurrenceId },
        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
      createServices: createUnavailablePluginServicesFactory(), resolveHostBinding: createTargetActionHostBindingResolver(),
    });
    const listDefinitions = () => [ActionDefinitionV1Schema.parse({ kindVersion: 1, id: actionId, title: 'Send brief', description: null,
      safety: 'danger', placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true },
      inputHints: null, inputSchema, outputSchema })];
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: listDefinitions, readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async request => {
      contexts.push(request.context);
      const result = await registry.invoke({ ...request.action, input: request.input, surface: 'agent',
        initiatingActionCaller: request.context.actionCaller, signal: request.signal,
        requestCurrentIntent: async confirmation => {
          confirmations.push(confirmation.action.input);
          return decision === 'approved' ? { status: 'approved', fingerprint: confirmation.fingerprint }
            : { status: 'rejected', code: 'plugin_action_current_intent_rejected' };
        } });
      if (result.status === 'executed') return { ok: true, result: result.value };
      if (result.status === 'deferred') throw new Error('Unexpected deferred approval');
      return { ok: false, errorCode: result.code, error: result.message };
    } });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async params => {
        await params.beforeInputAdmission();
        const correspondence = { kind: 'session' as const, sessionId: 'brief-session',
          localInputId: deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: params.runId,
            invocationRecordId: params.invocationRecordId! }) };
        if (published) {
          // The published recipe offers frozen input to its existing origin;
          // production's Session adapter records that offer before host dispatch.
          if (!params.onOriginInputOffered) throw new Error('Expected origin input producer');
          const renderedText = renderWorkflowSessionStepInput({ input: params.input, result: params.step.result });
          await params.onOriginInputOffered(correspondence, renderedText);
          expect(store.readByLogicalInvocation(params.invocation.logicalInvocationRecordId)).toMatchObject({
            lifecycle: 'admitting', execution: correspondence, input: { renderedText }, resultContract: params.step.result,
          });
        }
        await params.onInputAccepted(correspondence);
        return failed ? { kind: 'failed', code: 'workflow_step_timeout' }
          : { kind: 'completed', result: published ? content : { content }, resultEncoding: 'typed' };
      }, resolveWorkspace: async () => ({ ok: true, workspace }),
      action: { executor, buildContext: async params => buildWorkflowActionContext(params),
        observeRun: async () => { throw new Error('Immediate plugin Action must not observe Runs'); } } });
    const run = { ...accepted.snapshot, runId: 'brief-run',
      // Match the production accepted-snapshot → coordinator boundary.
      originSessionId: accepted.snapshot.origin?.originSessionId };
    try {
      const result = await coordinator.run(run);
      expect(result, JSON.stringify(result)).toMatchObject({ state: review ? 'waiting_for_review'
        : decision === 'approved' ? 'succeeded' : 'interrupted' });
      if (failed) expect(result).toMatchObject({ completedWithFailures: true });
      const expectedInput = published ? {
        routerBindingId: 'brief-router-id', audienceGroupId: 'brief',
        subject: failed ? 'Brief indisponible' : 'Votre brief du matin', sessionId: 'brief-session',
        content: failed ? { text: "Le brief n'a pas pu être envoyé. Consultez le tableau de bord : https://dashboard.example.com/brief" } : content,
      } : { routerBindingId: 'router', audienceGroupId: 'brief', subject: 'Brief matinal', sessionId: 'brief-session', content };
      expect(confirmations).toEqual([expectedInput]);
      expect(effects).toEqual(decision === 'approved' ? confirmations : []);
      const row = store.list().find(value => value.blockId === (failed ? 'notice' : 'send'))!;
      expect(row.execution).toMatchObject({ kind: 'action', actionId, input: expectedInput });
      expect(row.execution?.kind === 'action' ? row.execution.output : undefined).toBeUndefined();
      if (review) {
        // A person's selected downstream result is not the provider's original
        // effect identity. Cleanup readers consume execution.output only.
        await store.commitFact({ key: row.key, lifecycle: 'completed', result: { kind: 'accepted', custodyId: 'reviewed-other' },
          review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
        expect(await coordinator.run(run)).toMatchObject({ state: 'succeeded' });
        expect(store.read(row.key)).toMatchObject({ result: { custodyId: 'reviewed-other' } });
        expect(store.read(row.key)?.execution).not.toHaveProperty('output');
      }
      expect(contexts).toEqual([expect.objectContaining({ actionCaller: { kind: 'workflowRun', runId: run.runId, authorization: accepted.snapshot.authorization },
        actionRequestAttributionV1: expect.objectContaining({ requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' } }),
        actionRequestId: `${run.runId}/${row.logicalInvocationRecordId ?? row.recordId}/0`, surface: 'agent', authority: 'account_automation' })]);
      await coordinator.run(run);
      expect(contexts).toHaveLength(1);
      expect(effects).toHaveLength(decision === 'approved' ? 1 : 0);
    } finally { registry.dispose(); }
  });

  describe('a step that sends one of the owner\'s Saved Secrets, in a Run another person started', () => {
    const httpAction = PluginActionContributionV2Schema.parse(machineServices.contributes!.actions!.find(action => action.id === 'http/request'));
    const secretActionId = `${machineServices.id}/actions/http/request`;
    const ref = 'happier:shared-secret:v1:key';
    const headers = [{ name: 'Authorization', secret: { ref, resourceRevision: 1 } }];
    const literal = (value: JsonValue) => ({ kind: 'literal' as const, value });
    const fromRun = (name: string) => ({ kind: 'input' as const, name });
    const template = (
      input: Extract<WorkflowActionFieldBindingV1, { kind: 'text' }>['input'],
      render: (tokens: string[]) => string,
    ): WorkflowActionFieldBindingV1 => {
      const references = input.map((_, index) => {
        const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(index));
        const label = `value ${index + 1}`;
        return { kind: MENTION_KIND_V1.workflowInput, ref, label, token: formatInlineReferenceTokenV1({ label, ref }) };
      });
      return { kind: 'text', document: { text: render(references.map(reference => reference.token)), references }, input };
    };
    const text = (before: string, after = '') => template([fromRun('value')], ([token]) => `${before}${token}${after}`);
    const saved = (accountId: string) => ({ kind: 'saved' as const, definitionId: 'definition',
      revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'agent' as const, accountId } });
    const own = { source: saved('owner'), destination: literal('https://api.example.test/items'), value: 'unused' };

    const runId = '99999999-9999-4999-8999-999999999999';
    /** Home admitted the shared Session's turn, which names the guest, to start this Run as the owner. */
    const installation = installationKeyPairFixture();
    const cause = { requestRef: 'turn', requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'shared' }, origin: null };
    const startedByTurn = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'home',
      actionId: 'workflow.run.start', requestId: 'start', machineId: workspace.machineId, installationId: 'installation',
      target: { kind: 'machine', machineId: workspace.machineId, project: { machineId: workspace.machineId, directory: workspace.directory } }, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'turn',
        callerPermissionMode: 'default', requestId: 'start', actionRequestAttributionV1: cause },
      sessionActionSource: { machineId: workspace.machineId, installationId: 'installation' } } });

    const ownerToken = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;

    /** The start the shared Session's turn sends, admitted and stored by the owner of `workflow.run.start`. */
    async function startRun(definition: WorkflowDefinitionV1, inputs: Readonly<Record<string, JsonValue>>, requesterAccountId = 'guest') {
      let acceptedEnvelope: string | undefined;
      const { caller } = startedByTurn.binding.sessionActionOrigin!;
      const callerPermissionMode = 'default';
      const { target } = startedByTurn.binding;
      const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => 'owner',
        storage: { execute: async operation => {
          if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          if (operation.operation !== 'admit') throw new Error(`Unexpected Run write ${operation.operation}`);
          acceptedEnvelope = String(operation.acceptedEnvelope);
          return { kind: 'created', run: storedRun('queued') };
        } },
        definitions: { get: async () => { throw new Error('This start brings its definition'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        resolveRunReportPolicy: async () => ({ preset: 'important' }),
        normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
        randomBytes: () => { throw new Error('A plain Account needs no keys'); },
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => ({ inputSchema: httpAction.inputSchema!, outputSchema: httpAction.resultSchema! }) } }),
        isAcceptedAuthorizationCurrent: async () => true,
      });
      await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition }, inputs }),
        context: { surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner',
          actionCaller: caller, defaultSessionId: caller.sessionId, callerPermissionMode,
          actionRequestAttributionV1: { ...cause, requester: { ...cause.requester, accountId: requesterAccountId } },
          externalActionExecutionAuthorization: startedByTurn, externalActionTarget: target,
          sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
          agentStartContext: { caller, baseline: { machineId: workspace.machineId, directory: workspace.directory, configuration: { permissionMode: callerPermissionMode } },
            roles: {}, callerPermissionCeiling: callerPermissionMode, ledSubtreeSessionIds: [], workDepthLimit: 4 } } });
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId } });
      if (opened.kind !== 'available') throw new Error('The start stored no Run');
      return opened.content;
    }

    const storedRun = (state: string) => WorkflowRunSummaryV1Schema.parse({ id: runId, ownerAccountId: 'owner', visibleTeamId: null, sourceArtifactId: null,
      origin: { kind: 'direct' }, state, revision: 1, machineId: workspace.machineId, workflowCustodyState: 'pending',
      originDeliveryAckRevision: null, attentionRequired: true, invocationAttentionRequired: true, failureUnseen: false,
      attentionSeenFailureAt: null, finishedAt: null, availability: { pause: false, resumeBoundary: true, restoreWorkspace: false,
        cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });

    /** Unless the owner left it at Ask, this Action doesn't ask, so only the rule about their Saved Secret stands between the Run and the send. */
    async function runStep(step: Readonly<{ source: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['source'];
      destination: WorkflowActionFieldBindingV1; value: string; body?: WorkflowActionFieldBindingV1;
      headers?: WorkflowActionFieldBindingV1; suppliedHeaders?: JsonValue }>,
    ask?: 'approve') {
      const sent: Array<Readonly<{ url: string; authorization?: string; body?: string }>> = [];
      const refusals: unknown[] = [];
      const savedSecretReads: string[] = [];
      const runtimeRegistry = createExternalActionRuntime('global', machineServices.id, undefined, undefined,
        () => ({ serverId: 'home', machineId: workspace.machineId }), undefined, {
        resolveHostBinding: createTargetActionHostBindingResolver(),
        createServices: () => {
          const services = createUnavailablePluginServices();
          return { ...services, secrets: { ...services.secrets, readSavedSecret: async ref => {
            savedSecretReads.push(ref);
            return 'owner-key';
          } },
            http: { ...services.http, request: async request => {
              sent.push({ url: String(request.url), authorization: new Headers(request.headers).get('authorization') ?? undefined,
                ...(request.body ? { body: new TextDecoder().decode(request.body) } : {}) });
              return { status: 200, finalUrl: String(request.url), headers: {}, body: new Uint8Array() };
            } } };
        },
      }, 'writesRemote', undefined, { localId: httpAction.id, surfaces: ['agent', 'plugin'], changesAccount: httpAction.changesAccount,
        inputSchema: httpAction.inputSchema, resultSchema: httpAction.resultSchema, confirmation: httpAction.confirmation,
        run: (input, context) => httpRequestActions['http/request'].run(input, context) });
      const acceptedSnapshot = WorkflowAcceptedSnapshotV1Schema.parse({ ...await startRun({ version: 1, defaults: {}, inputs: [{ name: 'value', valueType: 'string', required: true },
        { name: 'headers', valueType: 'json', required: true }],
        blocks: [{ kind: 'action', id: 'send', actionId: secretActionId, input: { method: literal('POST'),
          destination: step.destination, headers: step.headers ?? literal(headers), ...(step.body ? { body: step.body } : {}) } }] },
      { value: step.value, headers: step.suppliedHeaders ?? headers }), source: step.source });
      const listDefinitions = () => [ActionDefinitionV1Schema.parse({ kindVersion: 1, id: secretActionId, title: 'Send', description: null,
        safety: 'danger', placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
        inputSchema: httpAction.inputSchema, outputSchema: httpAction.resultSchema })];
      const acquireRuntimeRegistryLease = async () => ({ registry: runtimeRegistry, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} });
      let stored = null as TargetActionApprovalRequestV1 | null;
      const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
        requestCurrentIntent: createTargetActionCurrentIntentAdapter({
          create: async request => { stored = TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify(request))); return { artifactId: 'ask' }; },
          read: async () => stored }) });
      const executor = createCliActionExecutor({ token: ownerToken, sessionId: 'cli-global',
        mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', serverIdentityId: 'home', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, ...(ask ? {} : { approvalWaivedSurfaces: { [secretActionId]: ['agent'] } }) }) },
        externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: installation.secretKey,
        listContributedActionDefinitions: listDefinitions,
        invokeContributedAction: async request => {
          // The Run's steps are the owner's own work: only an Ask uses the guest's signed turn.
          expect(request.context.externalActionExecutionAuthorization).toBeUndefined();
          const result = await invoke(request);
          if (!result.ok) refusals.push(result.errorCode);
          return result;
        } });
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createWorkflowCoordinator({ store,
        resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async () => { throw new Error('No Session step'); },
        action: { executor, observeRun: async () => { throw new Error('No child Run'); },
          buildContext: createWorkflowActionContextResolver(async () => ({ effects: { resolveTargetAvailability: async () => true },
            agentStartPolicySnapshot: { policy: SessionAgentSpawnPolicyV1StrictSchema.parse({}), workDepthLimit: 4,
              allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null } } }) as never) } });
      const { state } = await coordinator.run({ ...acceptedSnapshot, runId, originSessionId: acceptedSnapshot.origin?.originSessionId });
      const asked = stored;
      const answer = asked && ask ? await answerAsGuest() : undefined;
      await runtimeRegistry.dispose();
      return { state, sent, refusals, savedSecretReads, ...(ask ? { asked: asked?.requesterConfirmation?.requesterAccountId, answer } : {}) };

      /** The guest's yes, replayed against the Run as Home stored it. */
      async function answerAsGuest() {
        const held = (await store.readInvocationBindingRow!(store.list().find(row => row.blockId === 'send')!.recordId))!;
        const { id, sequence, parentRecordId, memberOrdinal, attempt } = held.index;
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId }, acceptedSnapshot }));
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt },
          progress: WorkflowProgressEnvelopeV1Schema.parse(held.progress) }));
        const keyCensus = { runId, ownerAccountId: 'owner', visibleTeamId: null, encryptionMode: 'plain', access: 'owner', dataEncryptionKey: null,
          callerDataEncryptionKey: null, recipients: [], ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
        const run = storedRun(state);
        const currentness = createDaemonApprovalExecutionOriginCurrentness({ accountId: 'owner', machineId: workspace.machineId, serverId: 'home',
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: workspace.machineId }),
          resolveTarget: async () => startedByTurn.binding.target, isAccountCurrent: async () => true,
          listAccountApiTokens: async () => { throw new Error('No API token'); }, externalActionMachinePublicKey: installation.publicKey,
          readWorkflowActionAdmission: createWorkflowActionAdmissionReader({ nativeAccountId: 'owner',
            resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
            storage: { execute: async operation => {
              if (operation.operation === 'get') return { run, keyCensus, acceptedEnvelope };
              if (operation.operation === 'invocations.get' && operation.invocationId === id) return { invocation: { index: held.index, contentEnvelope } };
              throw new Error(`Unexpected Run read ${operation.operation}`);
            } } }) });
        const replay = createDaemonExternalActionContributedApprovalReplay({ acquireRuntimeRegistryLease,
          credentials: { token: 'owner-token', encryption: null },
          readInstallationIdentity: () => ({ version: 1, installationId: 'installation', createdAt: 1,
            publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url') }),
          // The Run's retained sign-in is its own boundary; this Run and its executor are the same Account.
          isApprovalExecutionOriginCurrent: args => currentness({ ...args, onWorkflowRequesterAdmitted: undefined }),
          targetActionApprovals: { targetActionApprovalsGet: async () => stored,
            targetActionApprovalsUpdate: async ({ request }) => { stored = TargetActionApprovalRequestV1Schema.parse(request); return { ok: true }; } } });
        return await replay({ artifactId: 'ask', decision: 'approve', context: { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
          requesterApprovalDecision: { sessionId: 'shared', isCurrent: async () => true,
            actor: { kind: 'accountUser', accountId: 'guest', relationship: 'sharedApprover' } } } });
      }
    }
    it('keeps no signed start in a Run the owner started themselves', async () => {
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }] };
      expect((await startRun(definition, {}, 'owner')).authorization).not.toHaveProperty('externalActionExecutionAuthorization');
      expect((await startRun(definition, {})).authorization).toHaveProperty('externalActionExecutionAuthorization.binding', startedByTurn.binding);
    });

    it('asks the person who started it when the owner left the Action at Ask, and sends after their yes', async () => {
      const run = await runStep(own, 'approve');
      expect(run, JSON.stringify(run)).toMatchObject({ state: 'paused', asked: 'guest', refusals: [],
        answer: { ok: true, result: { status: 'executed' } }, sent: [{ url: 'https://api.example.test/items', authorization: 'owner-key' }] });
    });

    it.each([
      ['a Workflow the owner saved', own, 'https://api.example.test/items'],
      ['a Project file, which the start only accepts from another person once the owner approved it',
        { ...own, source: { kind: 'repo' as const, workflow: 'repo:.happier/workflows/notify.yaml', digest: 'a'.repeat(64) } }, 'https://api.example.test/items'],
      ['a step that takes the path from the Run', { ...own, destination: text('https://api.example.test/items/'), value: '42' }, 'https://api.example.test/items/42'],
      ['a step with an authored URL prefix token and a path from the Run', { ...own,
        destination: template([literal('https://api.example.test/items/'), fromRun('value')], tokens => tokens.join('')), value: '42' },
        'https://api.example.test/items/42'],
    ])('works in %s', async (_name, step, url) => {
      expect(await runStep(step)).toEqual({ state: 'succeeded', sent: [{ url, authorization: 'owner-key' }], refusals: [], savedSecretReads: [ref] });
    });

    it('sends an authored JSON template header after the guest approves the step', async () => {
      const run = await runStep({ ...own, value: 'Authorization', headers: template([fromRun('value')], ([name]) =>
        `[{"name":${name},"secret":${JSON.stringify(headers[0]!.secret)}}]`) }, 'approve');
      expect(run, JSON.stringify(run)).toMatchObject({ state: 'paused', asked: 'guest', refusals: [],
        answer: { ok: true, result: { status: 'executed' } },
        sent: [{ url: 'https://api.example.test/items', authorization: 'owner-key' }], savedSecretReads: [ref] });
    });

    it('refuses a JSON template that takes its secret selection from the Run', async () => {
      const run = await runStep({ ...own, value: ref, headers: template([fromRun('value')], ([selection]) =>
        `[{"name":"Authorization","secret":{"ref":${selection},"resourceRevision":1}}]`) });
      expect(run).toMatchObject({ sent: [], refusals: ['permission_denied'], savedSecretReads: [] });
    });

    it.each(['Ready', 'https://elsewhere.test/items'])('sends the guest body %s unchanged to the authored address', async (value) => {
      expect(await runStep({ ...own, body: fromRun('value'), value })).toEqual({
        state: 'succeeded', sent: [{ url: 'https://api.example.test/items', authorization: 'owner-key', body: value }],
        refusals: [], savedSecretReads: [ref],
      });
    });

    it('does not treat an authored header name as an authored secret reference', async () => {
      const guestRef = 'happier:shared-secret:v1:guest-selected';
      const run = await runStep({
        ...own,
        headers: { kind: 'list', items: [literal({ ...headers[0]!, name: guestRef }), fromRun('headers')] },
        suppliedHeaders: { name: 'Authorization', secret: { ref: guestRef, resourceRevision: 1 } },
      });
      expect(run.savedSecretReads).toEqual([]);
      expect(run).toMatchObject({ sent: [], refusals: ['permission_denied'] });
    });

    it.each([
      ['an inline Workflow', { ...own, source: { kind: 'inline' as const } }],
      ['a Workflow somebody else saved last', { ...own, source: saved('guest') }],
      ['a step that takes the Saved Secret from the Run', { ...own, headers: fromRun('headers') }],
      ['a step that takes the address from the Run', { ...own, destination: fromRun('value'), value: 'https://elsewhere.test/items' }],
      ['a step whose host the Run completes', { ...own, destination: text('https://api.example.test'), value: '.elsewhere.test/items' }],
      ['a step whose host the Run replaces', { ...own, destination: text('https://api.example.test'), value: '@elsewhere.test/items' }],
      ['a step whose scheme the Run chooses', { ...own, destination: text('', '://api.example.test/items'), value: 'http' }],
    ])('is refused as the starter\'s own request in %s', async (_name, step) => {
      expect(await runStep(step)).toMatchObject({ sent: [], refusals: ['permission_denied'] });
    });
  });
});
