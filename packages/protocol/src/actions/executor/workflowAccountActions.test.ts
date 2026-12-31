import { describe, expect, it } from 'vitest';
import { z } from '../../zodRuntimePolicy.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '../actionExecutionResult.js';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError, type WorkflowActionFailureDiagnosticV1 } from './workflowAccountActions.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { parseWorkflowDocumentJsonIngressV1, parseWorkflowDocumentV1 } from '../../workflows/workflowDocumentV1.js';
import { resolveBuiltinWorkflowDefinitionV1 } from '../../workflows/builtins/catalog.js';
import { WorkflowActionFailureV1Schema, WorkflowHttpErrorDetailsV1Schema, WorkflowOperationErrorCodeV1Schema } from '../../workflows/workflowProgressV1.js';
import { bindAgentExistingExecutionRunAuthority, resolveWorkflowActionContext } from './callerContext.js';

const definitionId = '11111111-1111-4111-8111-111111111111';
const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'wait',
  document: { text: 'Continue', references: [], attachments: [] } }] };

function executor(invalidStoredHeader = false, readFailure?: unknown,
  isWorkflowFeatureEnabled: () => boolean | Promise<boolean> = () => true,
  artifactStore: Partial<WorkflowDefinitionArtifactOperations> = {},
  onFailureDiagnostic?: (diagnostic: WorkflowActionFailureDiagnosticV1) => void) {
  const unexpected = (): never => { throw new Error('unexpected_effect'); };
  // Artifact and Run persistence are the only boundaries; all family, reader,
  // validation and admission logic stays real.
  const definitions = createWorkflowDefinitionActions({ encodeListCursor: unexpected,
    assertDefinitionWriteAllowed: unexpected, artifactStore: {
    read: async () => {
      if (readFailure !== undefined) throw readFailure;
      return { artifactId: definitionId, ownerAccountId: 'account', access: 'owner',
      revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: invalidStoredHeader ? 7 : 'Saved Wait' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) };
    },
    list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
    ...artifactStore,
  } });
  const runs = createWorkflowAccountRunActionOwner({ definitions, storage: { execute: async () => {
    if (readFailure !== undefined) throw readFailure;
    return unexpected();
  } },
    resolveAccountId: async () => 'account', resolveEncryption: async () => ({ kind: 'available',
      witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    normalizeAbsolutePath: unexpected, randomBytes: unexpected });
  return createWorkflowActionExecutor({ isWorkflowFeatureEnabled, definitions, runs, onFailureDiagnostic });
}

describe('workflow Action refusal classification', () => {
  it('keeps the plugin runtime refusal when a Workflow start cannot load the Task action', () => {
    const code = 'plugin_account_execution_artifact_unavailable';
    const recovery = 'Update Happier to install the bundled plugin’s Account runtime, then try again.';
    const details = { name: 'PluginError', code, message: recovery, actionHandlerInvocation: 'notStarted' };
    const pluginFailure = createActionExecuteFailureError({
      ok: false, errorCode: code, error: recovery, effectAttempted: false, details,
    });

    const result = normalizeWorkflowActionThrownError(pluginFailure, undefined, true, 'workflow.run.start');

    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({
      ok: false, errorCode: code, error: recovery, effectAttempted: false,
      failureCause: { phase: 'workflow.run.start', errorCode: code },
    });
    expect(result).not.toHaveProperty('details');
  });

  it.each([
    { name: 'initial malformed repository source', code: 'invalid_input', phase: 'workflow.definition.get', details: {
      code: 'workflow_document_invalid_yaml', issues: [], yamlLocation: { line: 5, column: 1 },
      workflow: 'repo:.happier/workflows/repair.yaml', path: '.happier/workflows/repair.yaml',
      digest: 'a'.repeat(64), yaml: 'kind: happier.workflow\nversion: 1\nversion: 1\n',
    } },
    { name: 'repository filesystem CAS refusal', code: 'currentness_conflict', phase: 'workflow.definition.update',
      details: { errorCode: 'hash_mismatch' } },
    { name: 'a checker that cannot be kept read-only', code: 'role_policy_unenforceable', phase: 'workflow.run.start',
      details: { code: 'role_policy_unenforceable', blockId: 'check', field: 'checker' } },
  ])('retains $name through the real Workflow failure normalizer', ({ code, phase, details }) => {
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error(code), { code, details }), undefined, true, phase);
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: code, details });
    // These are closed identity/mutation details: arbitrary fields never survive the boundary.
    const malformed = normalizeWorkflowActionThrownError(Object.assign(new Error(code), {
      code, details: { ...details, unrecognizedAuthority: 'must-not-survive' },
    }), undefined, true, phase);
    expect(malformed).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    expect(malformed).not.toHaveProperty('details');
  });
  it('keeps the existing typed Workflow refusal when a direct start includes a private choice name', () => {
    const code = 'target_unavailable';
    const details = { code, reason: 'profile_unavailable' };
    const named = { ...details, name: 'Release checklist' };
    expect(ActionExecuteFailureSchema.parse({ ok: false, errorCode: code, error: code, details: named }))
      .toHaveProperty('details.name', named.name);
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error(code), { code, details: named }),
      undefined, true, 'workflow.run.start');
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: code, details });
    expect(result).not.toHaveProperty('details.name');
  });
  it('explains the Copy once refusal in public direct Run failures', () => {
    const code = 'target_unavailable';
    const details = { code, reason: 'workspace_unavailable', errorCode: 'project_files_copy_unavailable' };
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error(code), { code, details }),
      undefined, true, 'workflow.run.start');
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: code, details });
    expect(result.error).toContain('Copy once');
    expect(result.error).toContain('Git clone');
    expect(result.error).toContain('No folder');
  });
  it.each([
    [z.string(), 42, ''],
    [z.object({ inputs: z.array(z.object({ 'a~/b': z.string() })) }), { inputs: [{ 'a~/b': 42 }] }, '/inputs/0/a~0~1b'],
  ])('returns schema-readable repair issues for Run start admission validation (%#)', (schema, input, path) => {
    const parsed = schema.safeParse(input);
    if (parsed.success) throw new Error('expected_invalid_admission_input');
    const failure = normalizeWorkflowActionThrownError(parsed.error, undefined, true, 'workflow.run.start');
    expect(WorkflowActionFailureV1Schema.parse(failure)).toMatchObject({
      ok: false, errorCode: 'invalid_input', details: { issues: [{
        code: 'invalid_input', path, severity: 'error', message: expect.any(String),
      }] },
    });
    expect(normalizeWorkflowActionThrownError(parsed.error, undefined, true, 'workflow.run.get'))
      .toMatchObject({ ok: false, errorCode: 'storage_unavailable', failureCause: {
        phase: 'workflow.run.get', errorClass: expect.any(String), errorCode: null, httpStatus: null,
      } });
  });
  it.each([
    ['older Home', { error: 'An enabled Automation requires at least one enabled execution assignment' }],
    ['typed Home', { error: 'automation_assignment_required' }],
  ])('retains the missing execution assignment from the HTTP 400 when turning a schedule on (%s)', (_home, body) => {
    const refusal = Object.assign(new Error(body.error), { code: body.error, status: 400 });
    const failure = normalizeWorkflowActionThrownError(refusal, undefined, false, 'workflow.trigger.update');

    expect(failure).toMatchObject({
      ok: false, errorCode: 'invalid_input', details: { code: 'automation_assignment_required' },
      error: 'This schedule has no computer assigned, so choose a computer for the schedule before turning it on.',
    });
  });
  it('uses the assignment refusal as the message even after the HTTP adapter wraps it', () => {
    const refusal = Object.assign(new Error('Workflow request failed (HTTP 400; automation_assignment_required)'), {
      code: 'invalid_input', details: { code: 'automation_assignment_required' },
    });

    expect(normalizeWorkflowActionThrownError(refusal, undefined, false, 'workflow.trigger.update')).toMatchObject({
      ok: false, errorCode: 'invalid_input', details: { code: 'automation_assignment_required' },
      error: 'This schedule has no computer assigned, so choose a computer for the schedule before turning it on.',
    });
  });
  it('carries Home’s chat placement refusal through Workflow authoring', () => {
    const code = 'session_trigger_project_mismatch';
    const raw = Object.assign(new Error(code), { code, status: 400 });
    const details = { code };

    expect(WorkflowHttpErrorDetailsV1Schema.safeParse({ status: 400, code }).success).toBe(true);
    expect(normalizeWorkflowActionThrownError(raw, undefined, false, 'workflow.trigger.update'))
      .toMatchObject({ ok: false, errorCode: 'invalid_input', details });
  });
  it('retains the original code and class of an unclassified trigger failure', () => {
    const error = Object.assign(new TypeError('Failed to open trigger material'), { code: 'unclassified_trigger_failure' });
    const result = normalizeWorkflowActionThrownError(error, undefined, false, 'workflow.trigger.update');
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({
      ok: false, errorCode: 'storage_unavailable',
      failureCause: { phase: 'workflow.trigger.update', errorClass: 'TypeError', errorCode: error.code },
    });
  });
  it('consumes nullable RPC absence while preserving causal authority refusals and ceilings', () => {
    const context = { surface: 'agent' as const, callerPermissionMode: 'yolo' };
    expect(resolveWorkflowActionContext({ ...context, causalPermissionAuthority: null }))
      .toEqual(resolveWorkflowActionContext(context));
    for (const causalPermissionAuthority of [undefined, {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'invalid-mode',
    }]) {
      expect(resolveWorkflowActionContext({ ...context, causalPermissionAuthority }))
        .toMatchObject({ ok: false, error: { errorCode: 'causal_permission_authority_invalid' } });
    }
    const authority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const };
    expect(resolveWorkflowActionContext({ ...context, causalPermissionAuthority: authority }))
      .toMatchObject({ ok: true, context: { callerPermissionMode: 'read-only', causalPermissionAuthority: authority } });
    expect(bindAgentExistingExecutionRunAuthority({ ...context, causalPermissionAuthority: null }, undefined))
      .toMatchObject({ ok: false, error: { errorCode: 'causal_permission_authority_invalid' } });
  });

  it('preserves renewed approval required by the Run owner through the strict Workflow failure consumer', () => {
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error('approval_required'), { code: 'approval_required' }));
    expect(WorkflowActionFailureV1Schema.parse(result)).toEqual({ ok: false, errorCode: 'approval_required', error: expect.stringMatching(/needs approval/i),
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null } });
    expect(WorkflowOperationErrorCodeV1Schema.parse(result.errorCode)).toBe('approval_required');
  });
  it('preserves the earlier-step replay refusal through the strict Workflow start failure consumer', () => {
    const refusal = Object.assign(new Error('The changed Role choices apply to an earlier step.'), {
      code: 'workflow_seed_cut_invalid',
    });
    const result = normalizeWorkflowActionThrownError(refusal, undefined, true, 'workflow.run.start');
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({
      ok: false, errorCode: 'workflow_seed_cut_invalid',
    });
  });
  it('preserves the typed wait refusal and its transport diagnostic through the strict Workflow consumer', async () => {
    const diagnostics: WorkflowActionFailureDiagnosticV1[] = [];
    const actions = executor(false, Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }),
      () => true, {}, diagnostic => { diagnostics.push(diagnostic); });
    const failureCause = { phase: 'workflow.run.wait', errorClass: 'Error', errorCode: 'storage_unavailable', httpStatus: null };
    const result = await actions({ actionId: 'workflow.run.wait', input: { runId: 'run-1' }, context: { surface: 'cli' } });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable', failureCause });
    expect(diagnostics).toContainEqual(expect.objectContaining({ errorCode: 'storage_unavailable',
      originalCode: 'ECONNRESET', operation: 'workflow.run.wait' }));
  });
  it('preserves unavailable Artifact encryption material through the Workflow list Action', async () => {
    const code = 'artifact_encryption_material_unavailable';
    const workflowAction = executor(false, undefined, () => true, {
      list: async () => { throw Object.assign(new Error('Artifact encryption material is unavailable'), { code }); },
    });
    const actions = createActionExecutor({ workflowAction } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.list', {}, { surface: 'ui' });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({
      ok: false, errorCode: code, failureCause: { phase: 'workflow.definition.list', errorCode: code },
    });
  });
  it('preserves the missing daemon runtime cause through the strict Workflow failure consumer', async () => {
    const actions = executor(false, Object.assign(new Error('Daemon runtime unavailable'), {
      code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
    }));
    const result = await actions({ actionId: 'workflow.definition.get', input: { definitionId }, context: {} });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false,
      errorCode: 'target_unavailable', details: { code: 'target_unavailable',
        reason: 'requester_runtime_unavailable', errorCode: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE' } });
  });
  it.each([
    new DOMException('Read cancelled', 'AbortError'),
    Object.assign(new Error('Read cancelled'), { code: 'ERR_CANCELED' }),
    Object.assign(new Error('Read cancelled'), { code: 'cancelled' }),
  ])('preserves pre-effect Artifact read cancellation through the strict Action consumer (%s)', async error => {
    const controller = new AbortController();
    const workflowAction = executor(false, undefined, () => true, { read: async () => {
      expect(controller.signal.aborted).toBe(false);
      controller.abort(error);
      throw error;
    } });
    const actions = createActionExecutor({ workflowAction } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.get', { definitionId }, { surface: 'ui', signal: controller.signal });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'cancelled' });
  });

  it('preserves cancellation during feature preparation before a write owner is entered', async () => {
    const controller = new AbortController();
    const workflowAction = executor(false, undefined, async () => {
      expect(controller.signal.aborted).toBe(false);
      controller.abort();
      controller.signal.throwIfAborted();
      return true;
    });
    const actions = createActionExecutor({ workflowAction } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.create', { definitionId, metadata: { title: 'Saved Wait' }, definition },
      { surface: 'ui', signal: controller.signal });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'cancelled' });
  });

  it('preserves a typed currentness conflict and its revision through both failure boundaries', async () => {
    const error = Object.assign(new Error('Stale revision'), { code: 'currentness_conflict', details: { revision: 7 } });
    const actions = createActionExecutor({ workflowAction: executor(false, error) } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.get', { definitionId }, { surface: 'ui' });
    expect(WorkflowActionFailureV1Schema.parse(result)).toEqual({ ok: false, errorCode: 'currentness_conflict',
      error: error.message, details: { revision: 7 },
      failureCause: { phase: 'workflow.definition.get', errorClass: 'Error', errorCode: null, httpStatus: null } });
  });

  it('does not prove cancellation when an Artifact delete commits but its receipt is aborted', async () => {
    const controller = new AbortController();
    let deletedArtifactId: string | undefined;
    const workflowAction = executor(false, undefined, () => true, { delete: async (artifactId, options) => {
      expect(options?.signal).toBe(controller.signal);
      deletedArtifactId = artifactId;
      controller.abort();
      throw controller.signal.reason;
    } });
    const actions = createActionExecutor({ workflowAction } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.delete', { definitionId }, { surface: 'ui', signal: controller.signal,
      // The human has confirmed this exact dangerous Action at the host boundary.
      authority: 'present_user', actionCaller: { kind: 'host' },
      presentUserConfirmation: { actionId: 'workflow.definition.delete' } });
    expect(deletedArtifactId, JSON.stringify(result)).toBe(definitionId);
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
  });

  it('keeps a failed feature observation retryable through the real Action failure consumer', async () => {
    const workflowAction = executor(false, undefined, async () => {
      throw Object.assign(new Error('Feature request timed out'), { code: 'ECONNABORTED' });
    });
    const actions = createActionExecutor({ workflowAction } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.run.start', {
      runId: definitionId, source: { kind: 'inline', definition },
    }, { surface: 'ui' });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    // The same consumer must still reject an actual unreadable Artifact as content.
    await expect(createActionExecutor({ workflowAction: executor(true) } as unknown as ActionExecutorDeps)
      .execute('workflow.definition.get', { definitionId }, { surface: 'ui' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
  it('retains a closed HTTP refusal through the family and outer Action boundary', async () => {
    const details = { status: 400, code: 'FST_ERR_VALIDATION' };
    const error = Object.assign(new Error('Workflow request failed (HTTP 400; FST_ERR_VALIDATION)'), {
      code: 'workflow_http_error', details, response: { status: 400 },
    });
    const actions = createActionExecutor({ workflowAction: executor(false, error) } as unknown as ActionExecutorDeps);
    await expect(actions.execute('workflow.definition.get', { definitionId }, { surface: 'api' }))
      .resolves.toEqual({ ok: false, effectAttempted: false, errorCode: 'workflow_http_error', error: error.message, details,
        failureCause: { phase: 'workflow.definition.get', errorClass: 'Error', errorCode: null, httpStatus: 400 } });
  });
  it('does not infer no effect from a server failure or a lost response', () => {
    for (const response of [{ status: 503 }, undefined]) {
      const error = Object.assign(new Error('Workflow write receipt unavailable'), { code: 'workflow_http_error',
        details: { status: 503 }, ...(response ? { response } : {}) });
      expect(normalizeWorkflowActionThrownError(error)).not.toHaveProperty('effectAttempted');
    }
  });
  it('keeps typed target diagnostics through the family and outer Action failure boundary', async () => {
    const details = { code: 'target_unavailable' as const, reason: 'agent_probe_failed' as const,
      agentId: 'claude', errorCode: 'cli-detection-failed', blockId: 'writer' };
    const actions = createActionExecutor({ workflowAction: executor(false,
      Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details })) } as unknown as ActionExecutorDeps);
    await expect(actions.execute('workflow.definition.get', { definitionId }, { surface: 'ui' }))
      .resolves.toEqual({ ok: false, errorCode: 'target_unavailable', error: expect.stringMatching(/machine or agent.*available/i), details,
        // An operation record keeps only the cause, so the reason has to be in it as well.
        failureCause: { phase: 'workflow.definition.get', errorClass: 'Error', errorCode: null, httpStatus: null, nativeErrorReason: 'agent_probe_failed' } });
    expect(normalizeWorkflowActionThrownError(Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' })))
      .toMatchObject({ errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'selection_unavailable' } });
  });
  it('explains a missing folder in the Workflow start Action result', async () => {
    const details = { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode: 'workspace_unavailable' } as const;
    const actions = createActionExecutor({ workflowAction: executor(false,
      Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details })) } as unknown as ActionExecutorDeps);
    await expect(actions.execute('workflow.run.start', {
      runId: definitionId,
      source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } },
    }, { surface: 'cli' }))
      .resolves.toMatchObject({
        ok: false, errorCode: 'target_unavailable', details, error: expect.stringMatching(/folder.*choose an accessible folder/i),
      });
  });
  it('imports a document through the Action seam as unsaved content without persistence or execution', async () => {
    const actions = createActionExecutor({ workflowAction: executor() } as unknown as ActionExecutorDeps);
    const json = JSON.stringify({ kind: 'happier.workflow', version: 1, definition });
    await expect(actions.execute('workflow.definition.import', { json }, { surface: 'mcp' }))
      .resolves.toEqual({ ok: true, result: { ...parseWorkflowDocumentJsonIngressV1(json), classification: 'unsaved_definition' } });
    await expect(actions.execute('workflow.definition.import', { json: '{' }, { surface: 'mcp' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'workflow_document_invalid_json', details: { ok: false, code: 'workflow_document_invalid_json', issues: [] } });
    await expect(actions.execute('workflow.definition.import', { json: JSON.stringify({ kind: 'happier.workflow', version: 2, definition }) }, { surface: 'mcp' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'workflow_document_unsupported_version', details: { ok: false, code: 'workflow_document_unsupported_version' } });
  });

  it('exports the saved definition through its authorized Artifact reader as canonical portable JSON', async () => {
    const actions = createActionExecutor({ workflowAction: executor() } as unknown as ActionExecutorDeps);
    const result = await actions.execute('workflow.definition.export', { definitionId }, { surface: 'mcp' });
    expect(result).toMatchObject({ ok: true, result: { definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
      document: { kind: 'happier.workflow', version: 1, definition }, json: expect.any(String) } });
    if (!result.ok || !result.result || typeof result.result !== 'object' || !('json' in result.result)) throw new Error('missing_export');
    expect(JSON.parse(String(result.result.json))).toEqual({ kind: 'happier.workflow', version: 1, title: 'Saved Wait', definition });
    await expect(createActionExecutor({ workflowAction: executor(true) } as unknown as ActionExecutorDeps)
      .execute('workflow.definition.export', { definitionId }, { surface: 'mcp' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
  it('exports a built-in by catalog reference for an agent without opening an Account Artifact', async () => {
    const actions = createActionExecutor({ workflowAction: executor(false, new Error('unexpected_artifact_read')) } as unknown as ActionExecutorDeps);
    const builtin = resolveBuiltinWorkflowDefinitionV1('plan-with-a-panel');
    if (!builtin) throw new Error('missing_builtin_fixture');
    const document = parseWorkflowDocumentV1({ kind: 'happier.workflow', version: 1, definition: builtin.definition });
    const result = await actions.execute('workflow.definition.export', { workflow: 'builtin:plan-with-a-panel' }, { surface: 'agent' });
    expect(result).toMatchObject({ ok: true, result: { document, json: expect.any(String) } });
    await expect(actions.execute('workflow.definition.export', { workflow: 'builtin:no-such-workflow' }, { surface: 'agent' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
  it('exports an unsaved mounted draft through the same Action codec without reading or saving an Artifact', async () => {
    const actions = createActionExecutor({ workflowAction: executor(false, new Error('must_not_read_saved_content')) } as unknown as ActionExecutorDeps);
    const draft = { ...definition, blocks: [{ ...definition.blocks[0]!, document: { text: 'Unsaved changes', references: [], attachments: [] } }] };
    const details = { title: 'Unsaved review', description: 'Read this before continuing.' };
    const result = await actions.execute('workflow.definition.export', { draft, ...details }, { surface: 'agent' });
    expect(result).toMatchObject({ ok: true, result: { document: { kind: 'happier.workflow', version: 1, ...details, definition: draft } } });
    if (!result.ok || !result.result || typeof result.result !== 'object' || !('json' in result.result)) throw new Error('missing_export');
    expect(parseWorkflowDocumentJsonIngressV1(String(result.result.json))).toEqual({ ok: true,
      document: { kind: 'happier.workflow', version: 1, ...details, definition: draft } });
    await expect(actions.execute('workflow.definition.export', { draft: { ...draft, blocks: [draft.blocks[0], draft.blocks[0]] } }, { surface: 'agent' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
  });
  it.each([
    ['missing Session snapshot', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'not_found', httpStatus: 404 }), 'target_unavailable'],
    ['forbidden Session snapshot', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'forbidden', httpStatus: 403 }), 'target_unavailable'],
    ['network Session snapshot failure', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'network_error' }), 'storage_unavailable'],
    ['failed Session snapshot request', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'request_failed' }), 'storage_unavailable'],
    ['server Session snapshot failure', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'http_error', httpStatus: 503 }), 'storage_unavailable'],
    ['unproven Session absence', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'invalid_response', httpStatus: 404 }), 'storage_unavailable'],
    ['Session authentication refusal', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'unauthorized' }), 'not_authenticated'],
    ['Session currentness conflict', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'currentness_conflict' }), 'currentness_conflict'],
    ['Session cancellation', Object.assign(new Error('Session snapshot unavailable'), { name: 'SessionSnapshotReadError', errorCode: 'cancelled' }), 'cancelled'],
    ['typed errorCode refusal', Object.assign(new Error('Source unavailable'), { errorCode: 'source_unavailable' }), 'source_unavailable'],
    ['typed Action parameter refusal', Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' }), 'invalid_input'],
    ['Artifact owner-only delete refusal', Object.assign(new Error('workflow_definition_delete_forbidden'), { code: 'artifact_access_forbidden' }), 'run_access_denied'],
    ['Artifact read missing', Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' }), 'content_unavailable'],
    ['Automation stored content refusal', Object.assign(new Error('automation_stored_content_unavailable'), { code: 'automation_stored_content_unavailable' }), 'content_unavailable'],
    ['Automation template revision conflict', Object.assign(new Error('automation_template_version_conflict'), { code: 'automation_template_version_conflict' }), 'currentness_conflict'],
    ['Automation trigger revision conflict', Object.assign(new Error('automation_trigger_revision_conflict'), { code: 'automation_trigger_revision_conflict' }), 'currentness_conflict'],
    ['Automation version mismatch', Object.assign(new Error('version_mismatch'), { code: 'version_mismatch' }), 'currentness_conflict'],
    ['requester custody refusal', Object.assign(new Error('credential_scope_denied'), { code: 'credential_scope_denied' }), 'run_access_denied'],
    ['storage transport errorCode', Object.assign(new Error('Storage unreachable'), { errorCode: 'network_error' }), 'storage_unavailable'],
    ['uncoded server failure', new Error('Failed to fetch artifact'), 'storage_unavailable'],
    ['unknown transport code', Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }), 'storage_unavailable'],
    ['unknown server code', Object.assign(new Error('Transaction acquisition unavailable'), { code: 'P2028' }), 'storage_unavailable'],
    ['typed storage refusal', Object.assign(new Error('Storage unavailable'), { code: 'storage_unavailable' }), 'storage_unavailable'],
    ['unreadable Account role overrides', Object.assign(new Error('account_role_overrides_unavailable'), { code: 'account_role_overrides_unavailable' }), 'content_unavailable'],
    ['typed unopened content refusal', Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' }), 'content_unavailable'],
    ['retained Session custody missing', Object.assign(new Error('session_key_required'), { code: 'session_key_required' }), 'content_unavailable'],
    ['template encryption material missing', Object.assign(new Error('encryption_material_unavailable'), { code: 'encryption_material_unavailable' }), 'content_unavailable'],
    ['template envelope mode mismatch', Object.assign(new Error('encryption_mode_mismatch'), { code: 'encryption_mode_mismatch' }), 'content_unavailable'],
    ['template decryption failed', Object.assign(new Error('invalid_template'), { code: 'invalid_template' }), 'content_unavailable'],
  ])('classifies %s through the Workflow Action boundary', async (_case, error, errorCode) => {
    const actions = createActionExecutor({ workflowAction: executor(false, error) } as unknown as ActionExecutorDeps);
    await expect(actions.execute('workflow.definition.get', { definitionId }, { surface: 'ui' }))
      .resolves.toMatchObject({ ok: false, errorCode });
  });

  it('projects Session snapshot failures with the existing Session target reason, not storage diagnostics', () => {
    const events: WorkflowActionFailureDiagnosticV1[] = [];
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error('Session snapshot unavailable'), {
      name: 'SessionSnapshotReadError', errorCode: 'not_found', httpStatus: 404,
    }), { operation: 'workflow.trigger.add', durationMs: 1, emit: event => events.push(event) });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { code: 'target_unavailable', reason: 'session_unavailable' } });
    expect(events).toEqual([]);
    // An unrelated storage transport may use the same errorCode field.
    expect(normalizeWorkflowActionThrownError(Object.assign(new Error('Storage unreachable'), { errorCode: 'network_error' })))
      .toMatchObject({ errorCode: 'storage_unavailable' });
    // The computer has no key for encrypted content: the Home did answer.
    expect(normalizeWorkflowActionThrownError(Object.assign(new Error('Sealed'), { code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' })))
      .toMatchObject({ errorCode: 'content_unavailable' });
  });

  it.each(['network_error', 'http_error'] as const)('emits the existing storage diagnostic for a %s Session read', errorCode => {
    const events: WorkflowActionFailureDiagnosticV1[] = [];
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error('Session snapshot unavailable'), {
      name: 'SessionSnapshotReadError', errorCode, ...(errorCode === 'http_error' ? { httpStatus: 503 } : {}),
    }), { operation: 'workflow.trigger.add', durationMs: 1, emit: event => events.push(event) });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    expect(events).toEqual([{ event: 'workflow_action_failure', errorCode: 'storage_unavailable',
      originalCode: null, httpStatus: null, operation: 'workflow.trigger.add', durationMs: 1 }]);
  });

  it('explains a stale Event declaration in the Workflow Action result', () => {
    const failure = normalizeWorkflowActionThrownError(Object.assign(new Error('event_contribution_not_current'), {
      code: 'event_contribution_not_current',
    }));
    expect(failure).toMatchObject({
      errorCode: 'currentness_conflict',
      error: expect.stringMatching(/declaration.*changed/i),
      details: { reason: 'event_contribution_not_current' },
    });
  });

  it('preserves the Account role preparation cause in the content-free diagnostic', () => {
    const events: WorkflowActionFailureDiagnosticV1[] = [];
    const result = normalizeWorkflowActionThrownError(Object.assign(new Error('private catalog contents'), {
      code: 'account_role_overrides_unavailable',
    }), { operation: 'workflow.run.start', durationMs: 12, emit: event => events.push(event) });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'content_unavailable',
      details: { reason: 'account_role_overrides_unavailable' } });
    expect(events).toEqual([{ event: 'workflow_action_failure', errorCode: 'content_unavailable',
      originalCode: 'account_role_overrides_unavailable', httpStatus: null, operation: 'workflow.run.start', durationMs: 12 }]);
  });

  it.each([401, 403])('retains the refused Wait storage phase in the content-free HTTP %s diagnostic', async httpStatus => {
    const events: WorkflowActionFailureDiagnosticV1[] = [];
    const unexpected = (): never => { throw new Error('unexpected_effect'); };
    const owner = createWorkflowAccountRunActionOwner({
      definitions: { get: unexpected }, resolveAccountId: async () => 'account',
      resolveEncryption: unexpected, normalizeAbsolutePath: unexpected, randomBytes: unexpected,
      // HTTP is the genuine boundary. Keep the owner's transport refusal
      // translation and the shared Action failure projector real.
      storage: { execute: async () => { throw Object.assign(new Error('private request, token and content'), {
        code: 'ERR_BAD_REQUEST', response: { status: httpStatus, data: { private: 'response-body' } },
        config: { headers: { Authorization: 'private-token' } },
        workflowStorageOperation: { operation: 'wait', durationMs: 149_000 },
      }); } },
    });
    let refusal: unknown;
    try {
      await owner.execute({ actionId: 'workflow.run.wait', input: { runId: definitionId, timeoutSeconds: 300 }, context: {} });
    } catch (error) { refusal = error; }
    expect(refusal).toMatchObject({ code: 'run_access_denied' });
    const result = normalizeWorkflowActionThrownError(refusal, {
      operation: 'workflow.run.wait', durationMs: 150_000, emit: event => events.push(event),
    });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    expect(events).toEqual([{ event: 'workflow_action_failure', errorCode: 'run_access_denied',
      originalCode: 'ERR_BAD_REQUEST', httpStatus, operation: 'wait', durationMs: 149_000 }]);
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('reports invalid requests separately from unavailable private content', async () => {
    const execute = executor();
    await expect(execute({ actionId: 'workflow.definition.get', input: { definitionId: '' }, context: { surface: 'ui' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    const input = { runId: definitionId, source: { kind: 'inline' as const, definition }, extra: true };
    await expect(execute({ actionId: 'workflow.run.start', input, context: { surface: 'ui' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
  });

  it('keeps invalid persisted content unavailable and readable content available', async () => {
    await expect(executor(true)({ actionId: 'workflow.definition.get', input: { definitionId }, context: { surface: 'ui' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable', details: { reason: 'invalid_header' } });
    await expect(executor()({ actionId: 'workflow.definition.get', input: { definitionId }, context: { surface: 'ui' } }))
      .resolves.toMatchObject({ definitionId, definition });
  });
});
