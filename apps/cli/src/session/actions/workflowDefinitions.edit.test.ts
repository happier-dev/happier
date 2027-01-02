import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent,
  createActionExecutor, WorkflowDefinitionV1Schema, type ActionExecutorDeps,
  type WorkflowDefinitionEditOpV1,
  accountSettingsParse,
  createRoleSourceReaderV1,
  type WorkflowDefinitionV1,
} from '@happier-dev/protocol';
import { freezeWorkflowActionContractV1, actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { projectWorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { resolveWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { applyWorkflowDefinitionEditsV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { formatHappierMcpToolFailure } from '@/mcp/server/formatHappierMcpToolFailure';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createWorkflowDefinitionActions } from './workflowDefinitions';
import { createWorkflowActionExecutor } from './workflowActionExecutor';
import { createWorkflowRunActionOwner } from './workflowRunActions';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { resolveCliAgentStartContextV1 } from './resolveCliAgentStartContextV1';
import { createCliActionDeps } from './createCliActionDeps';
import { createSessionRoleContext } from '../roles/sessionRoleContext';
import { createRoleSourceReader } from '../roles/roleSources';
import { createActionSettingsProvider } from '../../settings/actionsSettingsProvider';
import { resetActiveAccountSettingsSnapshotForTests } from '../../settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountEncryptionCurrentnessFixture } from '../../testkit/backends/sessionFixtures';
import type { ExecutionRunAppliedParentSelection } from '../../agent/runtime/bridges/executionRun/runtime/openInputs';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';

// HTTP is the system boundary; codecs, Artifact CAS, policy and both executors stay real.
const http = vi.hoisted(() => ({ defaults: {}, interceptors: { request: { use: vi.fn() } }, get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('axios', async original => ({ default: Object.assign(http,
  { getUri: (await original<typeof import('axios')>()).default.getUri,
    isAxiosError: (await original<typeof import('axios')>()).default.isAxiosError }) }));

const definitionId = '11111111-1111-4111-8111-111111111111';
const expectedRevision = { headerVersion: 2, bodyVersion: 3 };
const metadata = { title: 'Review', description: 'Keep this description' };
const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { agentTarget }, blocks: [
  { kind: 'step', id: 'b1', document: { text: 'First', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
  { kind: 'step', id: 'b2', document: { text: 'Second', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
  { kind: 'step', id: 'b3', document: { text: 'Third', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
] });
const ops: WorkflowDefinitionEditOpV1[] = [
  { kind: 'set_step_prompt', blockId: 'b2', text: 'Changed' },
  { kind: 'move_block', blockId: 'b3', direction: 'up' },
];

const roleSourceInventory = await createRoleSourceReaderV1({})();

function currentAuthority(permissionMode: 'default' | 'yolo') {
  const context = resolveCliAgentStartContextV1({ sessionId: 'origin', machineId: 'machine', directory: '/repo',
    backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, metadata: {},
    appliedChildSelection: { status: 'applied',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, modelId: null, connectedServices: null },
    starterDepth: 0, turnDepth: 0, callerPermissionMode: permissionMode, settings: accountSettingsParse({}),
    accountRoleOverrides: { status: 'ready', overrides: {} }, roleSourceInventory });
  if (!context || 'ok' in context) throw new Error('expected current host authority fixture');
  return context;
}

function harness(options: { authorityAvailable?: boolean; currentPermissionMode?: 'default' | 'yolo'; definition?: WorkflowDefinitionV1; dropCallerContext?: boolean; pluginDefinition?: WorkflowDefinitionV1 } = {}) {
  const pluginSources = options.pluginDefinition ? [projectWorkflowPluginSourceV1({ pluginId: 'external.recipes', pluginVersion: '1.0.0',
    definition: { id: 'nested', title: 'External recipe', definition: options.pluginDefinition } })] : [];
  let saved = {
    id: definitionId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    headerVersion: 2, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1,
    header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId, revision: expectedRevision, metadata }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: options.definition ?? definition }) }),
  };
  http.get.mockImplementation(async () => ({ status: 200, data: saved }));
  http.post.mockImplementation(async (_url: string, payload: Record<string, unknown>) => {
    if (payload.id === definitionId) {
      saved = { ...saved, header: String(payload.header), body: String(payload.body), headerVersion: 1, bodyVersion: 1 };
      return { status: 200, data: saved };
    }
    if (payload.expectedHeaderVersion !== saved.headerVersion || payload.expectedBodyVersion !== saved.bodyVersion) {
      return { status: 200, data: { success: false, error: 'version-mismatch' } };
    }
    saved = { ...saved, header: String(payload.header), body: String(payload.body),
      headerVersion: saved.headerVersion + 1, bodyVersion: saved.bodyVersion + 1 };
    return { status: 200, data: { success: true, headerVersion: saved.headerVersion, bodyVersion: saved.bodyVersion } };
  });
  const artifactStore = createAccountArtifactStore({ credentials: { token: 'test-token', encryption: null },
    getAccountEncryptionMode: async () => 'plain' });
  const definitions = createWorkflowDefinitionActions({ artifactStore,
      readPluginWorkflows: () => pluginSources,
      // Remote machine availability is a boundary; selection and admission stay real.
      resolveMaterializer: async () => ({ readUnpreparedAgent: () => undefined, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async actionId => actionId === 'workflow.starters.list'
          ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))) : null,
        readWorkflowDefinition: ref => resolveWorkflowDefinitionRefV1(formatWorkflowDefinitionRefV1(ref), { readPluginWorkflows: () => pluginSources }),
      } }),
    });
  const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true,
    definitions,
    resolveIngressContext: async () => ({ agentTarget }),
    runs: createWorkflowRunActionOwner({
      definitions,
      resolveAccountId: async () => 'owner',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async () => { throw new Error('Malformed Workflow reached Run storage'); } },
    }),
  });
  // This workflow-only harness never reaches the other Action transport dependencies.
  const executor = createActionExecutor({
    prepareHostReviewedChildren: async (request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0]) => request.actionId === 'workflow.run.start'
      ? workflowAction.prepareStartApproval({ actionId: request.actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {})
      : null,
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workflow.starters.list": Object.keys(ActionSurfaceSchema.shape), "workflow.definition.get": Object.keys(ActionSurfaceSchema.shape), "workflow.definition.edit": Object.keys(ActionSurfaceSchema.shape), "workflow.definition.create": Object.keys(ActionSurfaceSchema.shape), "workflow.definition.update": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), workflowAction: options.dropCallerContext
    ? (args: Parameters<typeof workflowAction>[0]) => workflowAction({ ...args, context: {} }) : workflowAction,
    resolveAgentStartContext: async () => options.authorityAvailable === false ? null : currentAuthority(options.currentPermissionMode ?? 'default'),
  } as unknown as ActionExecutorDeps);
  return { executor, workflowAction, definitions, saved: () => saved };
}

const human = { surface: 'cli' as const };
const agent = { surface: 'agent' as const, callerPermissionMode: 'default', sessionAgentSpawnPolicyV1: { v: 1 as const } };
const actionDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { permissionMode: 'default' },
  blocks: [{ kind: 'action', id: 'list', actionId: 'workflow.starters.list', input: {} }],
});
describe('workflow.definition.edit through the real Action and Artifact owners', () => {
  beforeEach(() => { http.get.mockReset(); http.post.mockReset(); http.delete.mockReset(); });
  afterEach(() => resetActiveAccountSettingsSnapshotForTests());

  const nestedStepPath = ['blocks', 0, 'body', 0, 'branches', 0, 'blocks', 0];
  const nestedFaults = [
    { fault: 'invalid id', stepId: '1check', field: ['id'], rule: /start with a letter/i, code: 'invalid_id',
      change: (step: Record<string, unknown>) => step },
    { fault: 'unknown field', stepId: 'check', field: ['unexpectedField'], rule: /unrecognized/i, code: 'unknown_field',
      change: (step: Record<string, unknown>) => ({ ...step, unexpectedField: 'private unknown value' }) },
    { fault: 'missing field', stepId: 'check', field: ['document'], rule: /expected|required/i, code: 'invalid_input',
      change: ({ document: _document, ...step }: Record<string, unknown>) => step },
    { fault: 'incompatible fields', stepId: 'check', field: ['showProvisionalResult'],
      rule: /a provisional result cannot be combined with a review hold/i, code: 'provisional_result_with_review',
      change: (step: Record<string, unknown>) => ({ ...step, showProvisionalResult: true, pauseForReview: true }) },
  ];
  const inlineActionContext: ActionExecutorContext = {
    ...agent, authority: 'account_automation', actionRequestId: 'repair-start',
    actionCaller: { kind: 'session', sessionId: 'origin', starterDepth: 0, turnDepth: 0 },
    runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home',
    defaultSessionId: 'origin', defaultSessionMachineId: 'machine', callerPermissionMode: 'default',
    externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } },
  };
  const repairsFor = (fixture: typeof nestedFaults[number]) => ({
    version: 1, defaults: { agentTarget }, blocks: [{
      kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body: [{
        kind: 'parallel', id: 'fanout', failurePolicy: 'fail_stop', branches: [{
          id: 'lane', blocks: [fixture.change({
            kind: 'step', id: fixture.stepId, document: { text: 'private step prompt', references: [], attachments: [] },
            input: [], result: { kind: 'text' },
          })],
        }],
      }],
    }],
  });

  const expectedNestedIssue = (fixture: typeof nestedFaults[number]) => ({
    code: fixture.code, path: '/' + [...nestedStepPath, ...fixture.field].join('/'),
    blockId: fixture.stepId, message: expect.stringMatching(fixture.rule),
  });

  it.each(nestedFaults)('reports a nested $fault to an Agent starting an inline Workflow', async fixture => {
    const { executor } = harness();
    const result = await executor.execute('workflow.run.start', {
      runId: definitionId, source: { kind: 'inline', definition: repairsFor(fixture) },
    }, inlineActionContext);
    expect(result).toMatchObject({
      ok: false, errorCode: 'invalid_input', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.invalid_input.text,
      failureCause: { phase: 'workflow.run.start' }, details: { issues: [{
        ...expectedNestedIssue(fixture), path: '/source/definition/' + [...nestedStepPath, ...fixture.field].join('/'),
      }] },
    });
    expect(JSON.stringify(result)).not.toMatch(/private step prompt|private unknown value/);
  });

  it('lets the Agent repair an inline input declaration without asking the person for a Run input value', async () => {
    const { executor } = harness();
    const result = await executor.execute('workflow.run.start', {
      runId: definitionId, source: { kind: 'inline', definition: { ...definition,
        inputs: [{ name: 'choice', valueType: 'string', required: 'private value' }],
      } },
    }, inlineActionContext);
    if (result.ok) throw new Error('Expected the invalid input declaration to be refused');
    const toolResult = formatHappierMcpToolFailure(result, { actionId: 'workflow.run.start' });
    const [answer] = toolResult.content;
    if (answer?.type !== 'text') throw new Error('Expected a refusal in the Agent tool response');
    expect(JSON.parse(answer.text)).toMatchObject({
      errorCode: 'invalid_input', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.invalid_input.text, details: { issues: [{
        path: '/source/definition/inputs/0/required', message: expect.stringMatching(/expected boolean/i),
      }] },
    });
    expect(answer.text).not.toContain('private value');
  });

  it('keeps content-bearing semantic diagnostics out of the Agent start refusal', async () => {
    const { executor } = harness();
    const input = { name: 'privateDeclaredInputName', valueType: 'string', required: false };
    const result = await executor.execute('workflow.run.start', {
      runId: definitionId, source: { kind: 'inline', definition: { ...definition, inputs: [input, input] } },
    }, inlineActionContext);
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_input',
      failureCause: { phase: 'workflow.run.start' } });
    expect(JSON.stringify(result)).not.toContain(input.name);
  });

  for (const action of ['workflow.definition.create', 'workflow.definition.update', 'workflow.validate'] as const) {
    it.each(nestedFaults)(`reports a nested $fault through ${action}`, async fixture => {
      const { executor } = harness();
      const result = await executor.execute(action, {
        definition: repairsFor(fixture),
        ...(action === 'workflow.validate' ? {} : { definitionId, metadata }),
        ...(action === 'workflow.definition.update' ? { expectedRevision } : {}),
      }, agent);
      const issues = [expectedNestedIssue(fixture)];
      expect(result).toMatchObject(action === 'workflow.validate'
        ? { ok: true, result: { valid: false, issues } }
        : { ok: false, errorCode: 'invalid_input', details: { issues } });
      expect(JSON.stringify(result)).not.toMatch(/private step prompt|private unknown value/);
      expect(http.post).not.toHaveBeenCalled();
    });
  }

  it.each(nestedFaults)('reports a nested $fault through workflow.definition.edit', async fixture => {
    const { executor } = harness();
    const [block] = repairsFor(fixture).blocks;
    const result = await executor.execute('workflow.definition.edit', {
      definitionId, expectedRevision, ops: [{ kind: 'replace_block', blockId: 'b1', block }],
    }, agent);
    const path = ['ops', 0, 'block', ...nestedStepPath.slice(2)];
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, errorCode: 'invalid_parameters', details: { issues: expect.arrayContaining([expect.objectContaining({
        path: fixture.code === 'unknown_field' ? path : [...path, ...fixture.field],
        message: expect.stringMatching(fixture.rule), code: expect.any(String),
      })]) },
    });
    expect(JSON.stringify(result)).not.toMatch(/private step prompt|private unknown value/);
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each(['workflow.run.start', 'workflow.definition.create', 'workflow.definition.update',
    'workflow.definition.edit', 'workflow.validate'] as const)('describes Workflow IDs in the %s input schema', action => {
    const { inputSchema } = actionSpecToActionDefinitionV1(getActionSpec(action));
    expect(JSON.stringify(inputSchema)).toMatch(/start with a letter.*check/i);
  });

  it.each(['plain', 'e2ee'] as const)('preserves newer Workflow fields through an older editor save in %s', async mode => {
    const credentials = { token: 'test-token', encryption: mode === 'plain' ? null : {
      type: 'legacy' as const, secret: new Uint8Array(32).fill(37),
    } };
    const resource = await createResourceDataKey({ credentials, mode, suite: 'legacy', purpose: 'artifact' });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey));
    const starterOrigin = 'builtin:improve-through-experiments';
    const savedDefinition = {
      ...definition, starterOrigin, defaults: { ...definition.defaults, newerDefault: true },
      inputs: [
        { name: 'removeInput', valueType: 'string', required: false, newerInputField: 'removed' },
        { name: 'readerProbe', valueType: 'string', required: false, default: 'before', description: 'Remove this description', newerInputField: true },
      ],
      blocks: [
        { ...definition.blocks[0], runWhen: 'success' },
        { ...definition.blocks[1], newerBlockField: 'removed' },
        { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [{
          id: 'branch', blocks: [{ ...definition.blocks[2], name: 'Remove this label', newerBlockField: true }],
        }] },
      ],
    };
    let stored = {
      id: definitionId, dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      ...expectedRevision, seq: 1, createdAt: 1, updatedAt: 1,
      header: encode({ kind: 'workflow-definition.v1', definitionId, revision: expectedRevision,
        newerHeader: 'card extension', metadata: { ...metadata, newerMetadata: 'private extension' } }),
      body: encode({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: savedDefinition, newerBody: true }) }),
    };
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: new URL(url).pathname.endsWith('/recipients') ? { artifactId: definitionId, ownerAccountId: 'owner',
        access: 'owner', encryptionMode: mode, dataEncryptionKey: stored.dataEncryptionKey,
        callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] } : stored,
    }));
    http.post.mockImplementation(async (_url: string, payload: Record<string, unknown>) => {
      if (payload.expectedHeaderVersion !== stored.headerVersion || payload.expectedBodyVersion !== stored.bodyVersion) {
        return { status: 200, data: { success: false, error: 'version-mismatch' } };
      }
      const revision = { headerVersion: stored.headerVersion + 1, bodyVersion: stored.bodyVersion + 1 };
      stored = { ...stored, ...revision, header: String(payload.header), body: String(payload.body) };
      return { status: 200, data: { success: true, ...revision } };
    });
    const artifactStore = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const definitions = createWorkflowDefinitionActions({ artifactStore, readPluginWorkflows: () => [] });
    await definitions.edit({ definitionId, expectedRevision, ops: [{ kind: 'rename', name: 'Renamed' }] }, undefined, human);

    const opened = await definitions.get({ definitionId });
    expect(opened.metadata).toEqual({ ...metadata, title: 'Renamed' });
    expect(opened.definition.blocks[0]).not.toHaveProperty('runWhen');
    const { starterOrigin: _originUnavailableToOlderEditor, ...olderEditorDefinition } = opened.definition;
    const input = opened.definition.inputs.find(value => value.name === 'readerProbe');
    const parallel = opened.definition.blocks.find(block => block.id === 'parallel');
    const step = parallel?.kind === 'parallel' ? parallel.branches[0]?.blocks[0] : undefined;
    if (!input || parallel?.kind !== 'parallel' || step?.kind !== 'step') throw new Error('expected retained Workflow rows');
    expect(input).not.toHaveProperty('newerInputField');
    expect(step).not.toHaveProperty('newerBlockField');
    const { description: _removedDescription, ...editedInput } = input;
    const { name: _removedLabel, ...editedStep } = step;
    await definitions.update({
      definitionId, expectedRevision: opened.revision, metadata: { title: opened.metadata.title },
      definition: {
        ...olderEditorDefinition,
        inputs: [{ ...editedInput, default: 'after' }],
        blocks: [
          { ...parallel, branches: [{ ...parallel.branches[0]!, blocks: [
            { ...editedStep, document: { ...editedStep.document, text: 'Changed' } },
          ] }] },
          opened.definition.blocks[0]!,
        ],
      },
    }, undefined, human);

    const retained = await artifactStore.read(definitionId);
    expect(retained?.header).toMatchObject({ newerHeader: 'card extension',
      metadata: { title: 'Renamed', newerMetadata: 'private extension' } });
    expect(retained?.header.metadata).not.toHaveProperty('description');
    expect(typeof retained?.body).toBe('string');
    const body = JSON.parse(String(retained?.body));
    expect(body).toMatchObject({ newerBody: true, definition: { starterOrigin, defaults: { newerDefault: true } } });
    expect(body.definition.inputs.map((row: { name: string }) => row.name)).toEqual(['readerProbe']);
    expect(body.definition.inputs[0]).not.toHaveProperty('description');
    expect(body.definition.inputs[0]).toMatchObject({ default: 'after', newerInputField: true });
    expect(body.definition.blocks.map((row: { id: string }) => row.id)).toEqual(['parallel', 'b1']);
    expect(body.definition.blocks[1]).not.toHaveProperty('runWhen');
    const retainedStep = body.definition.blocks[0].branches[0].blocks[0];
    expect(retainedStep).not.toHaveProperty('name');
    expect(retainedStep).toMatchObject({ id: 'b3', document: { text: 'Changed' }, newerBlockField: true });
  });

  it('uses native Session selection to admit an owner label edit while refusing an authority raise', async () => {
    const { workflowAction, definitions, saved } = harness({ definition: actionDefinition });
    const readArtifact = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (...args) => {
      const path = new URL(String(args[0])).pathname;
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      return readArtifact(...args);
    });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const sessionMetadata = { machineId: 'machine', path: '/repo', flavor: 'claude' };
    let selectionAvailable = false;
    const readAppliedChildSelection = (): ExecutionRunAppliedParentSelection => selectionAvailable
      ? { status: 'applied', backendTarget: agentTarget, modelId: null, connectedServices: null }
      : { status: 'unavailable' };
    const roles = createSessionRoleContext({ readMetadata: () => sessionMetadata,
      readOrganization: async () => ({ manager: undefined, origin: { kind: 'none' } }),
      readRoleSources: createRoleSourceReader({}),
      readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }), readAppliedChildSelection,
    });
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'origin',
      mode: 'plain', ctx: null, serverId: 'definition-home', serverHttpBaseUrl: 'https://definition-owner.test',
      getCurrentSessionMetadata: () => sessionMetadata, getCurrentSessionBackendTarget: () => agentTarget,
      getCurrentSessionWorkDepth: () => 0, getSessionRoleContext: () => roles,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workflow.definition.get": Object.keys(ActionSurfaceSchema.shape), "workflow.definition.edit": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), workflowAction, resolveAgentStartContext: deps.resolveAgentStartContext } as unknown as ActionExecutorDeps);
    const context = { ...agent, defaultSessionId: 'origin', actionCaller: {
      kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0,
    } };
    await expect(executor.execute('workflow.definition.get', { definitionId }, context)).resolves.toMatchObject({ ok: true });
    const rename = { definitionId, expectedRevision, ops: [{ kind: 'set_block_name', blockId: 'list', name: 'List starters' }] };
    const original = structuredClone(saved());
    await expect(executor.execute('workflow.definition.edit', rename, context)).resolves.toMatchObject({ ok: false,
      errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'engine_unavailable' } });
    expect(saved()).toEqual(original);
    expect(http.post).not.toHaveBeenCalled();
    selectionAvailable = true;
    await expect(executor.execute('workflow.definition.edit', rename, context)).resolves.toMatchObject({ ok: true });
    expect((await definitions.get({ definitionId })).definition.blocks[0]).toMatchObject({ name: 'List starters' });
    const renamed = structuredClone(saved());
    http.post.mockClear();
    await expect(executor.execute('workflow.definition.edit', { definitionId,
      expectedRevision: { headerVersion: 3, bodyVersion: 4 },
      ops: [{ kind: 'set_default', field: 'permissionMode', value: 'yolo' }],
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority',
      details: { cause: { code: 'permission_exceeds_ceiling' } } });
    expect(saved()).toEqual(renamed);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refuses a fieldless Action workflow permission escalation without changing the stored revision or body', async () => {
    const { executor, saved } = harness({ definition: actionDefinition });
    const before = structuredClone(saved());
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'set_default', field: 'permissionMode', value: 'yolo' }],
    }, agent)).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
      cause: { code: 'permission_exceeds_ceiling' },
    } });
    expect(saved()).toEqual(before);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('allows a within-ceiling Agent edit and a human permission raise on the same Action workflow', async () => {
    const { executor, definitions } = harness({ definition: actionDefinition });
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'set_default', field: 'permissionMode', value: 'read-only' }],
    }, agent)).resolves.toMatchObject({ ok: true });
    await expect(executor.execute('workflow.definition.edit', { definitionId,
      expectedRevision: { headerVersion: 3, bodyVersion: 4 },
      ops: [{ kind: 'set_default', field: 'permissionMode', value: 'yolo' }],
    }, human)).resolves.toMatchObject({ ok: true });
    expect((await definitions.get({ definitionId })).definition.defaults.permissionMode).toBe('yolo');
  });

  it('refuses a write when caller context is dropped between the Action family and the definition owner', async () => {
    const { executor, saved } = harness({ definition: actionDefinition, dropCallerContext: true });
    const before = structuredClone(saved());
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'set_default', field: 'permissionMode', value: 'yolo' }],
    }, agent)).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority' });
    expect(saved()).toEqual(before);
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each(['workflow.definition.create', 'workflow.definition.update'] as const)('guards the same fieldless ceiling through %s', async actionId => {
    const { executor, saved } = harness({ definition: actionDefinition });
    const before = structuredClone(saved());
    await expect(executor.execute(actionId, { definitionId, metadata,
      ...(actionId === 'workflow.definition.update' ? { expectedRevision } : {}),
      definition: { ...actionDefinition, defaults: { permissionMode: 'yolo' } },
    }, agent)).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
      cause: { code: 'permission_exceeds_ceiling' },
    } });
    expect(saved()).toEqual(before);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('checks the materialized ceiling of a nested external-plugin workflow with no Agent starts', async () => {
    const { executor, saved } = harness({ definition: WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'workflow', id: 'nested', workflowRef: 'plugin:external.recipes/nested', input: {} },
    ] }), pluginDefinition: { ...actionDefinition, defaults: { permissionMode: 'yolo' } } });
    const before = structuredClone(saved());
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'rename', name: 'Still checks the child' }],
    }, agent)).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
      cause: { code: 'permission_exceeds_ceiling' },
    } });
    expect(saved()).toEqual(before);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('saves an authored block name through the edit Action and clears it without changing the prompt', async () => {
    const { executor, definitions, saved } = harness();
    const initial = { ...definition, blocks: definition.blocks.map((block, index) => ({ ...block, name: index === 1 ? '  ' : '  From create  ' })) };
    await expect(executor.execute('workflow.definition.create', { definitionId, metadata, definition: initial }, human))
      .resolves.toMatchObject({ ok: true });
    expect((await definitions.get({ definitionId })).definition.blocks[0]).toMatchObject({ name: 'From create' });
    expect((await definitions.get({ definitionId })).definition.blocks[1]).not.toHaveProperty('name');
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      ops: [{ kind: 'set_block_name', blockId: 'b2', name: '  Implement  ' }],
    }, human)).resolves.toMatchObject({ ok: true, result: { changedBlockIds: ['b2'] } });
    expect((await definitions.get({ definitionId })).definition.blocks[1]).toMatchObject({ name: 'Implement', document: { text: 'Second' } });
    const updated = { ...definition, blocks: definition.blocks.map((block, index) => ({ ...block, name: index === 2 ? '  ' : '  From update  ' })) };
    await expect(executor.execute('workflow.definition.update', { definitionId,
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, metadata, definition: updated,
    }, human)).resolves.toMatchObject({ ok: true });
    expect((await definitions.get({ definitionId })).definition.blocks[0]).toMatchObject({ name: 'From update' });
    expect((await definitions.get({ definitionId })).definition.blocks[2]).not.toHaveProperty('name');
    await expect(executor.execute('workflow.definition.edit', { definitionId,
      expectedRevision: { headerVersion: 3, bodyVersion: 3 },
      ops: [{ kind: 'set_block_name', blockId: 'b2', name: '  ' }],
    }, human)).resolves.toMatchObject({ ok: true });
    expect((await definitions.get({ definitionId })).definition.blocks[1]).not.toHaveProperty('name');
    expect(saved().bodyVersion).toBe(4);
  });

  it('saves one atomic revision, preserves metadata and matches the local editor operations', async () => {
    const { executor, saved } = harness();
    const local = applyWorkflowDefinitionEditsV1({ ...definition, name: metadata.title }, ops);
    if (!local.ok) throw new Error('fixture operations invalid');
    const { name: _name, ...localDefinition } = local.draft;
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision, ops }, human)).resolves.toEqual({
      ok: true, result: { definition: localDefinition, revision: { headerVersion: 3, bodyVersion: 4 }, metadata, changedBlockIds: ['b2', 'b3'] },
    });
    expect(http.post).toHaveBeenCalledOnce();
    expect(decodePlainArtifactStoredContent(saved().header)).toMatchObject({ metadata, revision: { headerVersion: 3, bodyVersion: 4 } });
  });

  it.each([{ headerVersion: 1, bodyVersion: 3 }, { headerVersion: 2, bodyVersion: 2 }])('refuses stale structured revision %j without writing', async (revision) => {
    const { executor } = harness();
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision: revision, ops }, human))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict', details: { currentRevision: expectedRevision } });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('preserves the Workflow store transport error for Action normalization', async () => {
    const { definitions, saved } = harness();
    const cut = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const post = http.post.getMockImplementation()!;
    http.post.mockImplementation(async (url: string, payload: Record<string, unknown>, config: unknown) => {
      if (new URL(url).pathname === '/v1/artifacts/' + definitionId) throw cut;
      return post(url, payload, config);
    });
    const write = definitions.edit({ definitionId, expectedRevision, ops }, undefined, human);
    await expect(write).rejects.toBe(cut);
    await expect(write.catch(error => normalizeActionExecutorThrownError(error)))
      .resolves.toMatchObject({ errorCode: 'server_unreachable' });
    expect(saved().bodyVersion).toBe(3);
  }, 30_000);

  it('refuses a lost CAS race without replay or retry', async () => {
    const { executor, saved } = harness();
    http.post.mockResolvedValue({ status: 200, data: { success: false, error: 'version-mismatch' } });
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision, ops }, human))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(http.post).toHaveBeenCalledOnce();
    expect(saved().bodyVersion).toBe(3);
  });

  it('refuses an unknown target in the middle of a batch without saving the first operation', async () => {
    const { executor, saved } = harness();
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [ops[0], { kind: 'remove_block', blockId: 'missing' }, ops[1]] }, human))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input', details: { issues: [{ path: ['ops', 1] }] } });
    expect(http.post).not.toHaveBeenCalled();
    expect(saved().bodyVersion).toBe(3);
  });

  it('validates the resulting definition before writing', async () => {
    const { executor } = harness();
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'set_final_output', finalOutput: { kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [] } }] }, human))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('uses update’s agent guard while allowing the same human edit', async () => {
    const { executor } = harness();
    const input = { definitionId, expectedRevision, ops: [{ kind: 'set_step_setting', blockId: 'b2', field: 'modelSelection',
      value: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'denied-model' }, updatedAt: 1 } }] };
    const result = await executor.execute('workflow.definition.edit', input, { surface: 'agent',
      sessionAgentSpawnPolicyV1: { v: 1, allowModelOverride: false } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
        cause: { code: 'policy_denied_field', field: 'modelSelection' },
      } });
    expect(http.post).not.toHaveBeenCalled();
    await expect(executor.execute('workflow.definition.edit', input, human)).resolves.toMatchObject({ ok: true });
  });

  it('fails agent definition edits closed when current host authority is unavailable', async () => {
    const { executor } = harness({ authorityAvailable: false });
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision, ops }, {
      surface: 'agent', sessionAgentSpawnPolicyV1: { v: 1 },
    })).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
      cause: { code: 'target_unavailable' },
    } });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('does not release an Artifact read after nested definition materialization is cancelled', async () => {
    const { definitions } = harness();
    const controller = new AbortController();
    controller.abort(new Error('materialization_cancelled'));
    await expect(definitions.get({ definitionId, signal: controller.signal })).rejects.toThrow('materialization_cancelled');
    expect(http.get).not.toHaveBeenCalled();
  });

  it('refuses authored permissions above the active turn ceiling even when current Session mode is broader', async () => {
    const { executor } = harness({ currentPermissionMode: 'yolo' });
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'set_step_setting', blockId: 'b2', field: 'permissionMode', value: 'yolo' }],
    }, { surface: 'agent', callerPermissionMode: 'yolo', sessionAgentSpawnPolicyV1: { v: 1 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'definition_exceeds_authority', details: {
      cause: { code: 'permission_exceeds_ceiling' },
    } });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('renames only the title and keeps the description, with no changed block ids', async () => {
    const { executor, saved } = harness();
    await expect(executor.execute('workflow.definition.edit', { definitionId, expectedRevision,
      ops: [{ kind: 'rename', name: 'New name' }] }, human)).resolves.toMatchObject({ ok: true,
        result: { metadata: { ...metadata, title: 'New name' }, changedBlockIds: [] } });
    expect(decodePlainArtifactStoredContent(saved().header)).toMatchObject({ metadata: { ...metadata, title: 'New name' } });
  });
});
