import { WorkflowDefinitionListResultV1Schema } from './actionsV1.js';
import { describe, expect, it } from 'vitest';
import { refuseStartAgentV1 } from '../sessions/creation/restrictedStartAgentV1.js';
import { createDeepWorkflowDefinition } from './workflowDefinition.testkit.js';
import { z } from 'zod/mini';
import Ajv from 'ajv';

import {
  WORKFLOW_ACTION_IDS_V1,
  WorkflowActionInputSchemasV1,
  WorkflowActionOutputSchemasV1,
  WorkflowInvocationListRequestV1Schema,
  WorkflowInvocationListResultV1Schema,
  WorkflowRunListRequestV1Schema,
  WorkflowRunAcceptedContextV1Schema,
  WorkflowRunOriginV1Schema,
  WorkflowActionFailureV1Schema,
  parseWorkflowRunStartActionResultReferenceV1,
  projectWorkflowRunMembershipV1,
  validateWorkflowDefinition,
} from './index.js';

describe('workflow Action contracts', () => {
  it('reads a library page from a newer Home', () => {
    const page = { definitions: [] };
    expect(WorkflowDefinitionListResultV1Schema.parse({ ...page, future: true })).toEqual(page);
  });

  it('keeps saved and draft exports distinct when a newer Home adds fields', () => {
    const schema = WorkflowActionOutputSchemasV1['workflow.definition.export'];
    const document = { kind: 'happier.workflow', version: 1, definition: createDeepWorkflowDefinition(0) };
    const draft = { document, json: JSON.stringify(document) };
    const saved = { ...draft, definitionId: 'workflow-a', revision: { headerVersion: 1, bodyVersion: 2 },
      metadata: { title: 'Saved' } };
    expect(schema.parse({ ...draft, future: true })).toEqual(schema.parse(draft));
    expect(schema.parse({ ...saved, revision: { ...saved.revision, future: true }, future: true }))
      .toEqual(schema.parse(saved));
  });

  it('uses the same checkout-relative YAML reference for discovery, validation, authoring, and start', () => {
    const workflow = 'repo:.happier/workflows/check.yml';
    const runId = '11111111-1111-4111-8111-111111111111';
    const list = WorkflowActionInputSchemasV1['workflow.definition.list'];
    expect(list.safeParse({ includeRepo: true }).success).toBe(true);
    expect(list.safeParse({ repositoryOnly: true }).success).toBe(true);
    expect(list.safeParse({ repositoryOnly: true, includeRepo: true }).success).toBe(false);
    expect(list.safeParse({ repositoryOnly: true, definitionId: 'saved-checks' }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.definition.get'].safeParse({ workflow }).success).toBe(true);
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({ workflow }).success).toBe(true);
    expect(WorkflowActionInputSchemasV1['workflow.definition.update'].safeParse({ workflow, expectedHash: 'a'.repeat(64),
      definition: { blocks: ['Check'] } }).success).toBe(true);
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse({ runId, source: { kind: 'repo', workflow } }).success).toBe(true);
    for (const invalid of ['repo:.happier/workflows/../check.yaml', 'repo:.happier/workflows/nested/check.yaml',
      'repo:.happier\\workflows\\check.yaml', 'repo:/tmp/check.yaml', 'repo:.happier/workflows/check.json']) {
      expect(WorkflowActionInputSchemasV1['workflow.definition.get'].safeParse({ workflow: invalid }).success).toBe(false);
    }
  });
  it('projects the recursive authored ingress while retaining the shallow transport and path-addressed validator', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.validate'];
    const validate = new Ajv({ strict: false, validateFormats: false }).compile(z.toJSONSchema(schema, {
      io: 'input', target: 'draft-7', reused: 'ref',
    }));
    expect(validate({ definition: { blocks: ['Work'] } })).toBe(true);
    const invalid = { blocks: [{ kind: 'loop', id: 'loop', body: [{}],
      repetition: { kind: 'count', count: { kind: 'literal', value: 1 } } }] };
    // Transport defers detailed diagnostics to the iterative Workflow owner.
    expect(schema.safeParse({ definition: invalid }).success).toBe(true);
    expect(validateWorkflowDefinition(invalid).valid).toBe(false);
    expect(validate({ definition: invalid })).toBe(false);
    expect(validate({ definition: { blocks: [], extra: true } })).toBe(false);
    const nullDefaults = { defaults: null, blocks: ['Work'] };
    expect(validateWorkflowDefinition(nullDefaults, { context: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } }).valid).toBe(true);
    expect(validate({ definition: nullDefaults })).toBe(true);
  });
  it('accepts omitted wait conditions or a nonempty unique set, never a host snapshot sink', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.run.wait'];
    const runId = '11111111-1111-4111-8111-111111111111';
    expect(schema.parse({ runId })).toEqual({ runId });
    expect(schema.parse({ runId, conditions: ['terminal', 'attention', 'paused'] }).conditions)
      .toEqual(['terminal', 'attention', 'paused']);
    for (const conditions of [[], ['terminal', 'terminal'], ['needs_attention']]) {
      expect(schema.safeParse({ runId, conditions }).success).toBe(false);
    }
    expect(schema.safeParse({ runId, onWaitSnapshot: () => {} }).success).toBe(false);
  });
  it('requires the current list metadata map while preserving sparse untitled Runs', () => {
    const schema = WorkflowActionOutputSchemasV1['workflow.run.list'];
    expect(schema.safeParse({ runs: [] }).success).toBe(false);
    expect(schema.safeParse({ runs: [], metadataByRunId: {} }).success).toBe(true);
  });
  it('admits content-free activity membership while rejecting private selection and identifies its result', () => {
    const input = WorkflowActionInputSchemasV1['workflow.run.list'];
    const request = { attention: 'required', projection: 'membership' };
    expect(input.parse(request)).toEqual(request);
    expect(input.parse({ projection: 'membership' })).toEqual({ projection: 'membership' });
    for (const invalid of [
      { ...request, originDiscussionId: 'discussion-1' },
      { ...request, targetSessionId: 'session-1' },
      { ...request, underSessionId: 'session-1' },
      { ...request, invocationProvenance: [] },
    ]) expect(input.safeParse(invalid).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].parse({
      runs: [], metadataByRunId: {}, projection: 'membership', nextCursor: 'next',
    })).toEqual({ runs: [], metadataByRunId: {}, projection: 'membership', nextCursor: 'next' });
  });
  it('admits explicit Team selection only with an Artifact source grant binding', () => {
    const start = WorkflowActionInputSchemasV1['workflow.run.start'];
    const runId = '0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f11';
    const saved = { kind: 'saved', definitionId: 'definition-1', revision: { headerVersion: 1, bodyVersion: 1 } };
    expect(start.safeParse({ runId, source: { ...saved, visibleTeamId: 'team-1' } }).success).toBe(true);
    expect(start.safeParse({ runId, source: saved }).success).toBe(true);
    expect(start.safeParse({ runId, source: { ...saved, visibleTeamId: null } }).success).toBe(false);
    expect(start.safeParse({ runId, source: saved, visibleTeamId: 'team-1' }).success).toBe(false);
    expect(start.safeParse({ runId, source: { kind: 'inline', definition: { blocks: ['Work'] }, visibleTeamId: 'team-1' } }).success).toBe(false);
    const reviewed = { kind: 'inline', definition: { blocks: ['Reviewed draft'] }, sourceArtifactId: 'definition-1' };
    expect(start.parse({ runId, source: { ...reviewed, visibleTeamId: 'team-1' } }).source)
      .toEqual({ ...reviewed, visibleTeamId: 'team-1' });
    expect(start.safeParse({ runId, source: reviewed }).success).toBe(true);
    expect(start.safeParse({ runId, source: { ...reviewed, visibleTeamId: null } }).success).toBe(false);
    expect(start.safeParse({ runId, source: { ...reviewed, replay: { runId: 'source-run' } } }).success).toBe(false);
    expect(start.safeParse({ runId, source: { kind: 'inline', definition: { blocks: ['Work'] },
      visibleTeamId: 'team-1', replay: { runId: 'source-run' } } }).success).toBe(false);
    expect(start.safeParse({ runId, source: { kind: 'catalog', workflow: 'builtin:review-and-converge', visibleTeamId: 'team-1' } }).success).toBe(false);
  });
  it('requires the displayed row token and keeps plan follow-up exclusive to Use', () => {
    const target = { runId: 'run-1', invocation: { recordId: 'inv-1' }, expectedContentRevision: '2' };
    const use = WorkflowActionInputSchemasV1['workflow.run.invocations.complete_review'];
    expect(use.safeParse({ ...target, mode: 'use_result', value: null, followUp: { kind: 'editing' } }).success).toBe(true);
    expect(use.safeParse({ ...target, mode: 'generate' }).success).toBe(true);
    expect(use.safeParse({ ...target, mode: 'generate', followUp: { kind: 'editing' } }).success).toBe(false);
    expect(use.safeParse({ ...target, expectedContentRevision: '02', mode: 'use_result' }).success).toBe(false);
    expect(use.safeParse({ ...target, mode: 'use_result', expectedRevision: 9 }).success).toBe(false);
    const publish = WorkflowActionInputSchemasV1['workflow.run.invocations.publish_draft'];
    expect(publish.safeParse({ ...target, value: { answer: 7 } }).success).toBe(true);
    expect(publish.safeParse({ ...target, value: 7, by: 'user' }).success).toBe(false);
  });
  it('accepts a filter-bound saved source and the batched summary read', () => {
    expect(WorkflowRunListRequestV1Schema.safeParse({ sourceArtifactId: 'definition-1' }).success).toBe(true);
    const schema = Object.entries(WorkflowActionInputSchemasV1).find(([id]) => id === 'workflow.run.summaries')?.[1];
    expect(schema).toBeDefined();
    expect(schema?.safeParse({ sourceArtifactIds: ['definition-1', 'definition-2'], recent: 3 }).success).toBe(true);
    expect(schema?.safeParse({ sourceArtifactIds: ['definition-1', 'definition-1'], recent: 3 }).success).toBe(false);
    expect(schema?.safeParse({ sourceArtifactIds: ['definition-1'], recent: 0 }).success).toBe(false);
  });
  it('selects latest Automation statuses individually or combined without loosening malformed mixes', () => {
    const input = WorkflowActionInputSchemasV1['workflow.run.summaries'];
    const output = WorkflowActionOutputSchemasV1['workflow.run.summaries'];
    expect(input.parse({ automationIds: ['habit-a', 'habit-b'] })).toEqual({ automationIds: ['habit-a', 'habit-b'] });
    const combinedInput = { sourceArtifactIds: ['definition-a'], recent: 1, automationIds: ['habit-a'] };
    expect(input.parse(combinedInput)).toEqual(combinedInput);
    for (const invalid of [
      { automationIds: ['habit-a', 'habit-a'] },
      { automationIds: ['habit-a'], recent: 1 },
      { sourceArtifactIds: ['definition-a'] },
      { automationIds: ['habit-a'], sourceArtifactIds: ['definition-a'] },
      { automationIds: ['habit-a', 'habit-a'], sourceArtifactIds: ['definition-a'], recent: 1 },
      { automationIds: ['habit-a'], sourceArtifactIds: ['definition-a', 'definition-a'], recent: 1 },
    ]) expect(input.safeParse(invalid).success).toBe(false);
    const result = { automationSummaries: [{ automationId: 'habit-a', lastRun: {
      id: 'run-a', state: 'succeeded', workflowCustodyState: 'settled', attentionRequired: false,
      failureUnseen: false, invocationAttentionRequired: false,
      createdAt: '2026-10-21T00:00:00.000Z',
      startedAt: '2026-10-21T00:01:00.000Z',
    } }, { automationId: 'habit-b', lastRun: null }], remainingAutomationIds: [] };
    expect(output.parse(result)).toEqual(result);
    expect(output.safeParse({ ...result, remainingSourceArtifactIds: [] }).success).toBe(false);
    const combinedResult = {
      summaries: [{ sourceArtifactId: 'definition-a', lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null }],
      remainingSourceArtifactIds: [],
      ...result,
    };
    expect(output.parse(combinedResult)).toEqual(combinedResult);
    expect(output.safeParse({ summaries: combinedResult.summaries, remainingSourceArtifactIds: [], automationSummaries: combinedResult.automationSummaries }).success).toBe(false);
  });
  it('preserves canonical opaque Automation identity at the summary request and result boundary', () => {
    const automationIds = ['a'.repeat(256), 'e\u0301'];
    expect(WorkflowActionInputSchemasV1['workflow.run.summaries'].parse({ automationIds })).toEqual({ automationIds });
    const result = { automationSummaries: automationIds.map(automationId => ({ automationId, lastRun: null })), remainingAutomationIds: automationIds };
    expect(WorkflowActionOutputSchemasV1['workflow.run.summaries'].parse(result)).toEqual(result);
  });
  it('preserves canonical opaque Automation identity in list selection, public origin and accepted context', () => {
    for (const automationId of ['a'.repeat(256), 'e\u0301']) {
      expect(WorkflowRunListRequestV1Schema.parse({ automationId })).toEqual({ automationId });
      expect(WorkflowRunOriginV1Schema.parse({ kind: 'automation', automationId })).toEqual({ kind: 'automation', automationId });
      const context = { startedBy: 'trigger', source: { kind: 'automation', automationId }, inputs: {}, machineId: 'machine-1',
        executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } };
      expect(WorkflowRunAcceptedContextV1Schema.parse(context)).toEqual(context);
    }
  });
  it('admits typed partial edits with structured currentness and a closed result', () => {
    const input = { definitionId: 'definition-1', expectedRevision: { headerVersion: 2, bodyVersion: 3 },
      ops: [{ kind: 'set_step_prompt', blockId: 'step-1', text: 'Changed' }] };
    expect(WorkflowActionInputSchemasV1['workflow.definition.edit'].parse(input)).toEqual(input);
    expect(WorkflowActionInputSchemasV1['workflow.definition.edit'].safeParse({ ...input, ops: [] }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.definition.edit'].safeParse({ ...input, expectedRevision: 2 }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.definition.edit'].safeParse({ ...input, metadata: { title: 'Unowned' } }).success).toBe(false);
    const definition = validateWorkflowDefinition({ blocks: ['Work'] }, { context: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } }).normalizedDefinition;
    const result = { definition, revision: { headerVersion: 3, bodyVersion: 4 },
      metadata: { title: 'Renamed', description: 'Exact saved description' }, changedBlockIds: ['step-1'] };
    expect(WorkflowActionOutputSchemasV1['workflow.definition.edit'].parse(result)).toEqual(result);
    const { metadata: _metadata, ...withoutMetadata } = result;
    expect(WorkflowActionOutputSchemasV1['workflow.definition.edit'].safeParse(withoutMetadata).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.definition.edit'].safeParse({ ...result, metadata: { ...result.metadata, unexpected: true } }).success).toBe(false);
  });
  it('accepts the own Agent refusal without admitting diagnostic text or fields', () => {
    const refusal = refuseStartAgentV1('deleted-agent');
    expect(WorkflowActionFailureV1Schema.parse(refusal)).toEqual(refusal);
    expect(WorkflowActionFailureV1Schema.safeParse({ ...refusal, error: 'PRIVATE' }).success).toBe(false);
    expect(WorkflowActionFailureV1Schema.safeParse({
      ...refusal, details: { ...refusal.details, diagnostic: 'PRIVATE' },
    }).success).toBe(false);
  });

  it('requires the exact Run recovery handle on self-wait failures only', () => {
    expect(WorkflowActionFailureV1Schema.safeParse({
      ok: false,
      errorCode: 'workflow_wait_self_dependency',
      error: 'release the calling turn',
    }).success).toBe(false);
    expect(WorkflowActionFailureV1Schema.parse({
      ok: false,
      errorCode: 'workflow_wait_self_dependency',
      error: 'release the calling turn',
      details: { runId: 'run-1' },
    }).details).toEqual({ runId: 'run-1' });
    expect(WorkflowActionFailureV1Schema.safeParse({
      ok: false,
      errorCode: 'run_not_found',
      error: 'missing',
      details: { runId: 'run-1' },
    }).success).toBe(false);
  });
  it('initializes the canonical workflow definition schema through the workflow public barrel', () => {
    expect(WORKFLOW_ACTION_IDS_V1).toContain('workflow.validate');
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({}).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({ definition: undefined }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({
      definition: {
        blocks: ['Summarize the current work'],
      },
    }).success).toBe(true);
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({
      definition: {
        blocks: ['Summarize the current work'],
        unknownTopLevelField: true,
      },
    }).success).toBe(false);
  });

  it('carries a deeply nested ingress definition to the canonical typed validator stack-safely', () => {
    const agentTarget = {
      kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    };
    let nested: Record<string, unknown> = {
      kind: 'step',
      id: 'leaf',
      document: { text: 'finish', references: [], attachments: [] },
    };
    for (let depth = 1_199; depth >= 0; depth -= 1) {
      nested = {
        kind: 'if',
        id: `gate_${depth}`,
        when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [nested],
        otherwise: [],
      };
    }
    const request = { definition: { defaults: { agentTarget }, blocks: [nested] } };

    let parsed: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.validate']['safeParse']> | undefined;
    expect(() => { parsed = WorkflowActionInputSchemasV1['workflow.validate'].safeParse(request); }).not.toThrow();
    expect(parsed?.success).toBe(true);
    if (!parsed?.success) throw new Error('expected the ingress carrier to parse');
    const validation = validateWorkflowDefinition(parsed.data.definition);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);
    expect(validation.normalizedDefinition?.blocks).toHaveLength(1);
    let current: unknown = validation.normalizedDefinition?.blocks[0];
    for (let depth = 0; depth < 1_200; depth += 1) {
      expect((current as { kind: string; id: string }).kind).toBe('if');
      expect((current as { id: string }).id).toBe(`gate_${depth}`);
      const thenBlocks = (current as { then: unknown[] }).then;
      expect(thenBlocks).toHaveLength(1);
      current = thenBlocks[0];
    }
    expect((current as { kind: string; id: string }).kind).toBe('step');
    expect((current as { id: string }).id).toBe('leaf');
    expect(WorkflowActionOutputSchemasV1['workflow.validate'].safeParse(validation).success).toBe(true);
  });

  it('represents semantic invalidity with its structurally canonical normalized definition', () => {
    const definition = createDeepWorkflowDefinition();
    const validation = validateWorkflowDefinition({ ...definition, finalOutput: {
      kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [],
    } });
    expect(validation.valid).toBe(false);
    expect(validation.normalizedDefinition).toBeDefined();
    expect(validation.issues.some((issue) => issue.code === 'missing_reference')).toBe(true);
    expect(WorkflowActionOutputSchemasV1['workflow.validate'].safeParse(validation).success).toBe(true);
  });

  it('selects one exact Run through the list owner without a detail read', () => {
    // Background refresh and transcript initial materialization need one
    // exact Run summary plus its sparse private metadata — never usage,
    // checkpoints, definitions or invocation history. The list owner carries
    // that lean projection when the caller selects the Run by id.
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ runId: 'run-1' }).success).toBe(true);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].parse({ runId: 'run-1', limit: 1 }).runId).toBe('run-1');
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ runId: '' }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ runId: 'r'.repeat(192) }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].parse({ underSessionId: 'lead' }).underSessionId).toBe('lead');
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ underSessionId: '' }).success).toBe(false);
  });

  it('uses canonical identifiers at public Action boundaries', () => {
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({
      definition: { blocks: ['Summarize the current work'] },
      inputs: { '$private': 'not an authored input' },
    }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.validate'].safeParse({
      definition: { blocks: ['Summarize the current work'] },
      target: { machineId: 'm'.repeat(192) },
    }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({
      originSessionId: 's'.repeat(192),
    }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse({
      runId: 'not-a-caller-allocated-uuid',
      source: { kind: 'inline', definition: { blocks: ['Work'] } },
    }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({
      cursor: 'a'.repeat(1025),
    }).success).toBe(false);
    for (const cursor of ['', 'next page', 'next+page=']) {
      expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ cursor }).success).toBe(false);
      expect(WorkflowActionInputSchemasV1['workflow.run.invocations.list'].safeParse({
        runId: 'run-1',
        cursor,
      }).success).toBe(false);
      expect(WorkflowActionInputSchemasV1['workflow.definition.list'].safeParse({ cursor }).success).toBe(false);
    }
  });

  it('admits selected invocation content and rejects ambiguous selector combinations', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.run.invocations.list'];
    const runId = '11111111-1111-4111-8111-111111111111';
    expect(schema.safeParse({ runId, includeContent: true }).success).toBe(true);
    expect(schema.safeParse({ runId, includeContent: false, parentRecordId: '22222222-2222-4222-8222-222222222222' }).success).toBe(true);
    expect(schema.safeParse({ runId, includeContent: true, parentRecordId: '22222222-2222-4222-8222-222222222222' }).success).toBe(true);
    const parentRecordId = '22222222-2222-4222-8222-222222222222';
    expect(schema.safeParse({ runId, includeContent: true, invocationId: parentRecordId }).success).toBe(true);
    expect(schema.safeParse({ runId, includeContent: true, parentRecordIds: [parentRecordId] }).success).toBe(true);
    expect(schema.safeParse({ runId, parentRecordId, memberOrdinal: '499' }).success).toBe(true);
    for (const invalid of [{ memberOrdinal: '499' }, { parentRecordIds: [] },
      { invocationId: parentRecordId, parentRecordId }, { invocationId: parentRecordId, lifecycles: ['completed'] },
      { parentRecordIds: [parentRecordId], parentRecordId }, { parentRecordIds: [parentRecordId], invocationId: parentRecordId }]) {
      expect(schema.safeParse({ runId, ...invalid }).success).toBe(false);
    }
  });

  it('projects accepted execution context without the admitted authorization', () => {
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: 'run-1', origin: { kind: 'direct' }, state: 'succeeded', revision: 1,
      machineId: 'machine-1', workflowCustodyState: 'settled', originDeliveryAckRevision: null,
      availability: {
        pause: false, resumeBoundary: false,
          restoreWorkspace: false, cancel: false, inspectExecution: true,
        disabledReasons: [],
      },
      createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:00.000Z',
    } as const;
    const definition = {
      version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } as const;
    const acceptedContext = {
      startedBy: 'user',
      source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
      metadata: { title: 'Frozen title' },
      executionTarget: { kind: 'session' },
      materializedLeaves: [],
      frozenChildren: {},
      workspaceTarget: { project: { machineId: 'machine-1', directory: '/workspace', checkoutRootPath: '/workspace' } },
      origin: { kind: 'direct' },
    } as const;
    const result = { run, callerAccess: { canEdit: true }, definition, authoredDefinition: definition, acceptedContext, checkpoint: null };
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({ ...result, definition: createDeepWorkflowDefinition() }).success).toBe(true);
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse(result).success).toBe(true);
    const { frozenChildren: _frozenChildren, ...incompleteContext } = acceptedContext;
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({
      ...result, acceptedContext: incompleteContext,
    }).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({
      ...result,
      result: 'done',
    }).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({
      ...result,
      finalOutputInvocationId: 'inv-final',
    }).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({
      ...result,
      result: 'done',
      finalOutputInvocationId: 'inv-final',
    }).success).toBe(true);
    expect(WorkflowActionOutputSchemasV1['workflow.run.get'].safeParse({
      ...result,
      acceptedContext: {
        ...acceptedContext,
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }).success).toBe(false);
    expect(projectWorkflowRunMembershipV1({
      ...run,
      usageSummary: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 },
    })).not.toHaveProperty('usageSummary');
  });

  it('keeps public Run summaries title-free while carrying private display metadata beside list rows', () => {
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: 'run-1', origin: { kind: 'direct' }, state: 'running', revision: 1,
      machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
          restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:00.000Z',
    } as const;
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].parse({
      runs: [run],
      metadataByRunId: { 'run-1': { kind: 'available', value: { title: 'Frozen title' } } },
    }).metadataByRunId).toEqual({ 'run-1': { kind: 'available', value: { title: 'Frozen title' } } });
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].safeParse({ runs: [{ ...run, title: 'leak' }] }).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].safeParse({
      runs: [run], metadataByRunId: { 'run-1': { kind: 'unavailable', reason: 'content_unavailable' } },
    }).success).toBe(true);
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].safeParse({
      runs: [run],
      metadataByRunId: {
        'run-1': { kind: 'unavailable', reason: 'content_unavailable' },
        'off-page-run': { kind: 'available', value: { title: 'Not in this page' } },
      },
    }).success).toBe(false);
    expect(WorkflowActionOutputSchemasV1['workflow.run.list'].safeParse({ runs: [run] }).success).toBe(false);
  });

  it('keeps physical retry allocation behind the Workflow owner', () => {
    const retry = {
      runId: 'run-1', expectedRevision: 2,
      invocation: { recordId: 'physical-attempt-2' },
      causalInvocationIds: ['physical-attempt-2'],
      conversation: 'same_conversation', input: { kind: 'original' },
    } as const;
    expect(WorkflowActionInputSchemasV1['workflow.run.invocations.retry'].safeParse(retry).success).toBe(true);
    for (const callerOwnedField of [
      { sequence: '4' },
      { logicalInvocationRecordId: 'logical-1' },
      { workspace: { directory: '/other' } },
      { nextRecordId: 'physical-attempt-3' },
    ]) {
      expect(WorkflowActionInputSchemasV1['workflow.run.invocations.retry'].safeParse({
        ...retry,
        ...callerOwnedField,
      }).success).toBe(false);
    }
  });

  it('projects authorized opened progress without exposing the storage envelope', () => {
    const invocation = {
      index: {
        id: 'invocation-1', runId: 'run-1', sequence: '0', parentRecordId: null,
        memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'completed',
        createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:01.000Z',
      },
      progress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: 'invocation-1',
        result: 'done',
      },
      parentRevision: 1,
    } as const;

    expect(WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].safeParse({ invocation }).success)
      .toBe(true);
    expect(WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].safeParse({
      invocation: { ...invocation, progress: undefined, contentEnvelope: 'private-storage-envelope' },
    }).success).toBe(false);
  });

  it('accepts the V3 handbook start and admission-response examples', () => {
    const start = {
      runId: '0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f11',
      source: {
        kind: 'inline',
        definition: {
          version: 1,
          inputs: [],
          defaults: {
            agentTarget: {
              kind: 'agent',
              identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
            conversation: { kind: 'shared_run' },
          },
          blocks: [
            {
              kind: 'step', id: 'a',
              document: { text: 'Analyze', references: [], attachments: [] },
              input: [], result: { kind: 'text' },
            },
            {
              kind: 'step', id: 'b',
              document: { text: 'Implement from the supplied analysis', references: [], attachments: [] },
              execution: { conversation: { kind: 'shared_run' } },
              input: [{
                kind: 'result', producer: { blockId: 'a', scope: { kind: 'current' } }, path: [],
              }],
              result: { kind: 'text' },
            },
          ],
          finalOutput: {
            kind: 'result', producer: { blockId: 'b', scope: { kind: 'current' } }, path: [],
          },
        },
      },
      inputs: {},
      onComplete: { kind: 'originating_session' },
    } as const;
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse(start).success).toBe(true);

    const response = {
      run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: start.runId,
        origin: { kind: 'direct', originSessionId: 'sess-7' },
        state: 'running', revision: 3, machineId: 'machine-1',
        workflowCustodyState: 'pending', originDeliveryAckRevision: 0,
        availability: {
          pause: true, resumeBoundary: false,
            restoreWorkspace: false, cancel: true, inspectExecution: true,
          disabledReasons: [],
        },
        createdAt: '2026-09-08T12:00:00.000Z',
        updatedAt: '2026-09-08T12:00:01.000Z',
      },
      admission: 'created',
    } as const;
    expect(WorkflowActionOutputSchemasV1['workflow.run.start'].safeParse(response).success).toBe(true);
    expect(parseWorkflowRunStartActionResultReferenceV1(response)).toEqual({
      runId: start.runId,
      origin: { kind: 'direct', originSessionId: 'sess-7' },
    });
    const newerResponse = { ...response, newField: true, run: { ...response.run,
      availability: { ...response.run.availability, newControl: true } } };
    const reference = { runId: start.runId, origin: { kind: 'direct', originSessionId: 'sess-7' } };
    expect(parseWorkflowRunStartActionResultReferenceV1(newerResponse, 'answer')).toEqual(reference);
    expect(parseWorkflowRunStartActionResultReferenceV1({ ok: true, result: newerResponse, newField: true }, 'answer')).toEqual(reference);
    expect(parseWorkflowRunStartActionResultReferenceV1({
      ok: true, result: { ...newerResponse, run: { ...newerResponse.run, state: 'new_state' } },
    }, 'answer')).toBeNull();
    expect(parseWorkflowRunStartActionResultReferenceV1({
      ok: false,
      errorCode: 'run_not_found',
      error: 'missing',
    })).toBeNull();
  });

  it('accepts only a strict optional Run-level execution target selector', () => {
    const base = {
      runId: '0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f11',
      source: { kind: 'inline', definition: { blocks: ['Work'] } },
    } as const;
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse(base).success).toBe(true);
    for (const kind of ['session', 'detached_run'] as const) {
      expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse({
        ...base,
        executionTarget: { kind },
      }).success).toBe(true);
    }
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse({
      ...base,
      executionTarget: { kind: 'attached_run' },
    }).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.start'].safeParse({
      ...base,
      executionTarget: { kind: 'session', sessionId: 'forged' },
    }).success).toBe(false);
  });

  it('reads active Workflow waits for an exact Discussion', () => {
    const selection = { originDiscussionId: 'discussion-1', includeActiveWaits: true };
    expect(WorkflowRunListRequestV1Schema.safeParse({ includeActiveWaits: true }).success).toBe(false);
    expect(WorkflowRunListRequestV1Schema.safeParse({ ...selection, projection: 'membership' }).success).toBe(false);
    expect(WorkflowRunListRequestV1Schema.parse(selection)).toEqual(selection);
  });

  it('refuses a finish order for Machine control at the order field', () => {
    const request = { projection: 'machine_control', machineId: 'machine-1' } as const;
    expect(WorkflowRunListRequestV1Schema.safeParse(request).success).toBe(true);
    const result = WorkflowRunListRequestV1Schema.safeParse({ ...request, order: 'finished_at' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.map(issue => issue.path)).toEqual([['order']]);
  });

  it('round-trips lifecycle and attention filters with decimal BigInt counters', () => {
    expect(WorkflowRunListRequestV1Schema.parse({ attention: 'required' }).attention).toBe('required');
    expect(WorkflowRunListRequestV1Schema.safeParse({ attention: 'suggested' }).success).toBe(false);

    const filtered = WorkflowInvocationListRequestV1Schema.parse({
      runId: 'run-1',
      lifecycles: ['waiting_for_approval', 'outcome_uncertain'],
    });
    expect(filtered.lifecycles).toEqual(['waiting_for_approval', 'outcome_uncertain']);
    expect(WorkflowInvocationListRequestV1Schema.safeParse({
      runId: 'run-1',
      lifecycles: ['unknown_lifecycle'],
    }).success).toBe(false);
    expect(WorkflowInvocationListRequestV1Schema.safeParse({
      runId: 'run-1',
      lifecycles: [],
    }).success).toBe(false);

    const page = WorkflowInvocationListResultV1Schema.parse({
      invocations: [{
        id: 'inv-1', runId: 'run-1', sequence: '0', parentRecordId: null,
        memberOrdinal: '12', attempt: '2', contentRevision: '0', lifecycle: 'running',
        createdAt: '2026-09-08T00:00:00.000Z', updatedAt: '2026-09-08T00:00:00.000Z',
      }],
      parentRevision: 4,
    });
    expect(page.parentRevision).toBe(4);
    expect(page.invocations[0]).toMatchObject({ sequence: '0', memberOrdinal: '12', attempt: '2' });
    expect(typeof page.invocations[0]?.sequence).toBe('string');
  });
});
