import * as z from 'zod/mini';
import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import { roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '../actions/actionIds.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/invocation.js';

import {
  WorkflowDefinitionSchema,
  WorkflowWaitLeafV1Schema,
  WorkflowWaitMetadataV1Schema,
  WorkflowBlockSchema,
  WorkflowInsertBlockV1Schema,
  WorkflowIngressSchema,
  WorkflowSessionAuthoringSelectionSchema,
  WorkflowInputDefinitionSchema,
  WorkflowStepSchema,
  WorkflowStepSelectionV1Schema,
  workflowInputTitle,
  workflowInputToFieldHint,
  type WorkflowDefinitionV1,
  readWorkflowPullRequestPolicyV1,
} from './workflowV1.js';
import {
  assignWorkflowIngressBlockId,
  normalizeWorkflowIngress,
  validateWorkflowDefinition,
} from './workflowValidationV1.js';
import {
  parseWorkflowDocumentJsonIngressV1,
  parseWorkflowDocumentJsonV1,
  parseWorkflowDocumentYamlIngressV1,
  serializeWorkflowDocumentJsonV1,
  serializeWorkflowDocumentYamlV1,
} from './workflowDocumentV1.js';
import { WorkflowBlockIdProtocolSchema } from './workflowBlockIdProtocol.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { createDeepWorkflowDefinition, deepWorkflowLeafPath } from './workflowDefinition.testkit.js';
import { WorkflowConditionSchema, type WorkflowCondition } from './workflowReferenceV1.js';
import { buildWorkflowResultFieldsContract } from './workflowResultFieldsV1.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

const CLAUDE_AGENT_TARGET = {
  kind: 'agent' as const,
  identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
};

function textStep(id: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    kind: 'step' as const,
    id,
    document: { text, references: [], attachments: [] },
    ...extra,
  };
}

function codesOf(result: ReturnType<typeof validateWorkflowDefinition>): string[] {
  return result.issues.map((issue) => issue.code);
}

it('preserves the authorized Home check source and exact read pin in the saved Workflow', () => {
  const homeViewCheck = {
    automationId: 'source-automation', triggerId: 'source-trigger',
    viewRef: { artifactId: 'owner-view', revision: { headerVersion: 4, bodyVersion: 3 } },
    granularity: 'day',
  };
  const definition = { version: 1, inputs: [], defaults: {}, homeViewCheck, blocks: [textStep('look', 'Look into it')] };
  const document = { kind: 'happier.workflow', version: 1, definition };
  expect(WorkflowDefinitionSchema.safeParse(definition)).toMatchObject({ success: true, data: { homeViewCheck } });
  expect(normalizeWorkflowIngress(document.definition)).toMatchObject({ definition: { homeViewCheck } });
  expect(WorkflowDefinitionSchema.safeParse({ ...definition, homeViewCheck: { ...homeViewCheck, number: 42 } }).success)
    .toBe(false);
});

it('refuses turn purpose supplied in an authored Workflow step', () => {
  const definition = { version: 1, inputs: [], defaults: { agentTarget: CLAUDE_AGENT_TARGET },
    blocks: [textStep('fix', 'Apply changes', { turnPurpose: 'improve_fix' })] };
  expect(validateWorkflowDefinition(definition)).toMatchObject({ valid: false });
});

describe('Workflow failure and cleanup documents', () => {
  it('preserves pull request publication choices through authored YAML and normalized execution', async () => {
    const pullRequests = { status: false, comment: 'always', pictures: 'failed' } as const;
    const document = { kind: 'happier.workflow', version: 1, definition: {
      version: 1, purpose: 'suite', pullRequests, inputs: [], defaults: {},
      blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] } }],
    } };
    const yaml = await serializeWorkflowDocumentYamlV1(document);
    expect(await parseWorkflowDocumentYamlIngressV1(yaml)).toEqual({ ok: true, document });
    expect(parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1(document))).toEqual(document);
    expect(createStoredReadSchema(WorkflowDefinitionSchema).parse(document.definition)).toEqual(document.definition);
    expect(normalizeWorkflowIngress(document.definition)).toMatchObject({ kind: 'parsed', definition: { pullRequests } });
    expect(readWorkflowPullRequestPolicyV1(pullRequests)).toEqual({ status: false, comment: 'always', pictures: 'failed', posts: true });
    expect(readWorkflowPullRequestPolicyV1(undefined).pictures).toBe('none');
  });

  it('keeps an explicit automatic repair opt-out in the repository file and stored suite', async () => {
    const document = { kind: 'happier.workflow', version: 1, definition: {
      version: 1, purpose: 'suite', automaticLocatorRepair: false, inputs: [], defaults: {},
      blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] } }],
    } };
    expect(await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1(document)))
      .toEqual({ ok: true, document });
    expect(parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1(document))).toEqual(document);
    const stored = createStoredReadSchema(WorkflowDefinitionSchema).parse(document.definition);
    expect(normalizeWorkflowIngress(stored)).toEqual({ kind: 'parsed', definition: document.definition });
  });

  it('round-trips explicit handlers in JSON and YAML and refuses a finally alias', async () => {
    const wait = (id: string) => ({
      kind: 'wait', id, document: { text: id, references: [], attachments: [] },
    });
    const document = { kind: 'happier.workflow', version: 1, definition: {
      version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'group', id: 'check', body: [
        { ...wait('check-state'), onFailure: { then: 'continue', steps: [wait('explain')] } },
      ], always: [wait('release')] }],
      onRunFailure: [wait('notify')], alwaysAtEnd: [wait('close')],
    } };
    const json = serializeWorkflowDocumentJsonV1(document);
    expect(parseWorkflowDocumentJsonV1(json)).toEqual(document);
    const yaml = await serializeWorkflowDocumentYamlV1(document);
    expect(await parseWorkflowDocumentYamlIngressV1(yaml)).toEqual({ ok: true, document });
    expect(await parseWorkflowDocumentYamlIngressV1(yaml.replace('alwaysAtEnd:', 'finally:')))
      .toMatchObject({ ok: false, code: 'workflow_document_invalid_definition' });
  });
});

describe('workflow input option sources', () => {
  it.each(['session', 'detached_run'] as const)('retains qualified Project context in saved Workflow %s launches', (kind) => {
    const projectContext = { projectRef: { serverId: 'home', projectKey: 'repository' },
      sourceRef: { serverId: 'home', sourceId: 'source' } };
    const authored = { version: 1, defaults: { agentTarget: CLAUDE_AGENT_TARGET, projectContext }, blocks: [
      textStep('work', 'Work', { execution: { executionTarget: { kind }, projectContext } }),
    ] };
    expect(validateWorkflowDefinition(authored)).toMatchObject({ valid: true });
    const definition = WorkflowDefinitionSchema.parse(authored);
    expect(WorkflowDefinitionSchema.parse(JSON.parse(JSON.stringify(definition))))
      .toMatchObject({ defaults: { projectContext }, blocks: [{ execution: { projectContext } }] });
  });
  it('round-trips Workflow defaults and step approval references without copying profile rules', () => {
    const definition = WorkflowDefinitionSchema.parse({ version: 1, defaults: { approvalProfileId: 'profile:default' },
      blocks: [textStep('review', 'Review', { execution: { approvalProfileId: null } }),
        { kind: 'action', id: 'effect', actionId: 'workflow.trigger.list', execution: { approvalProfileId: 'profile:effect' } }],
    });
    expect(WorkflowDefinitionSchema.parse(JSON.parse(JSON.stringify(definition)))).toMatchObject({
      defaults: { approvalProfileId: 'profile:default' }, blocks: [
        { execution: { approvalProfileId: null } }, { execution: { approvalProfileId: 'profile:effect' } },
      ],
    });
    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({ approvalProfileId: { defaultMode: 'allow' } }).success).toBe(false);
  });
  it('retains unattended tool restrictions in the canonical workflow selection', () => {
    const policy = { allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny' };
    expect(WorkflowSessionAuthoringSelectionSchema.parse(policy)).toMatchObject(policy);
    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({ ...policy, unlistedTools: 'allow' }).success).toBe(false);
  });
  it('adapts declared choices without importing Workflow defaults into field selection', () => {
    expect(workflowInputToFieldHint({ name: 'channel', valueType: 'string', required: true,
      optionsSourceId: 'notifications.channels.available' })).toMatchObject({
        path: 'channel', widget: 'select', required: true, requireExplicitSelection: true,
        optionsSourceId: 'notifications.channels.available',
      });
    expect(workflowInputToFieldHint({ name: 'mode', valueType: 'string', required: false,
      default: 'safe', enum: ['safe', 'fast'], presentation: { title: 'Mode', optionLabels: { safe: 'Safe mode' } } }))
      .toEqual({ path: 'mode', title: 'Mode', widget: 'select', required: false, requireExplicitSelection: true,
        options: [{ value: 'safe', label: 'Safe mode' }, { value: 'fast', label: 'fast' }] });
    expect(WorkflowInputDefinitionSchema.safeParse({ name: 'channel', valueType: 'string', required: true,
      default: 'push', optionsSourceId: 'notifications.channels.available' }).success).toBe(false);
  });
  it('names an input without a declared title from its key, in one place', () => {
    const input = { name: 'qa_note', valueType: 'string', required: false } as const;
    expect(workflowInputTitle(input)).toBe('Qa note');
    expect(workflowInputTitle({ ...input, name: 'repoName' })).toBe('Repo name');
    expect(workflowInputTitle({ ...input, presentation: { title: 'Note for QA' } })).toBe('Note for QA');
    expect(workflowInputToFieldHint(input).title).toBe('Qa note');
  });
  it('preserves a declared string enum and rejects incompatible types and defaults', () => {
    const input = { name: 'apply', valueType: 'string', required: false, default: 'fix', enum: ['fix', 'report'] };
    expect(WorkflowInputDefinitionSchema.parse(input)).toEqual(input);
    expect(WorkflowInputDefinitionSchema.safeParse({ ...input, default: 'anything' }).success).toBe(false);
    expect(WorkflowInputDefinitionSchema.safeParse({ ...input, valueType: 'json' }).success).toBe(false);
  });
  it('uses registered Action option sources as picker aids without replacing value types', () => {
    const definition = { defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      inputs: [{ name: 'reviewers', valueType: 'json', required: false, optionsSourceId: 'review.engines.available' }],
      blocks: [textStep('work', 'Work')] };
    const result = validateWorkflowDefinition(definition);
    expect(result.valid).toBe(true);
    expect(result.normalizedDefinition?.inputs[0]).toMatchObject({ valueType: 'json', optionsSourceId: 'review.engines.available' });
    expect(codesOf(validateWorkflowDefinition({ ...definition,
      inputs: [{ ...definition.inputs[0], optionsSourceId: 'unregistered.options' }] }))).toContain('invalid_input');
  });
});

describe('workflow definition normalization', () => {
  it('requires every service command argv element to be literal without changing target bindings', () => {
    const command = (argv: unknown) => ({ kind: 'action', id: 'command', actionId: 'machines.services.exec', input: {
      serverId: { kind: 'literal', value: 'home' }, machineId: { kind: 'input', name: 'machine' },
      target: { kind: 'input', name: 'target' }, mode: { kind: 'literal', value: 'run' }, argv,
    } });
    for (const argv of [
      { kind: 'literal', value: ['tool', '', '${event.text}'] },
      { kind: 'list', items: [{ kind: 'literal', value: 'tool' }, { kind: 'literal', value: '' }] },
    ]) expect(WorkflowBlockSchema.safeParse(command(argv)).success).toBe(true);
    for (const argv of [
      { kind: 'input', name: 'argv' },
      { kind: 'result', producer: { blockId: 'event', scope: { kind: 'current' } }, path: ['argv'] },
      { kind: 'list', items: [{ kind: 'literal', value: 'tool' }, { kind: 'input', name: 'eventText' }] },
      { kind: 'list', items: [{ kind: 'result', producer: { blockId: 'event', scope: { kind: 'current' } }, path: ['command'] },
        { kind: 'literal', value: 'fixed-argument' }] },
    ]) {
      const result = WorkflowBlockSchema.safeParse(command(argv));
      expect(result.success).toBe(false);
    }
    expect(WorkflowBlockSchema.safeParse({ kind: 'action', id: 'host', actionId: 'machines.command.run',
      input: { command: { kind: 'list', items: [{ kind: 'literal', value: 'echo hello' }] } } }).success).toBe(false);
  });
  it('allows only a whole declared ordinary string Run input as shell syntax', () => {
    const command = { kind: 'input', name: 'measure' };
    const definition = { defaults: {}, inputs: [{ name: 'measure', valueType: 'string', required: true }],
      blocks: [{ kind: 'action', id: 'measure', actionId: 'machines.command.run', input: { command } }] };
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    expect(validateWorkflowDefinition({ ...definition, inputs: [{ ...definition.inputs[0], valueType: 'json' }] }).valid).toBe(false);
    expect(validateWorkflowDefinition({ ...definition, inputs: [{ ...definition.inputs[0], default: 'bench' }] }).valid).toBe(false);
    expect(validateWorkflowDefinition({ ...definition, blocks: [{ ...definition.blocks[0],
      input: { command: { ...command, path: ['shell'] } } }] }).valid).toBe(false);
    expect(validateWorkflowDefinition({ ...definition, blocks: [{ ...definition.blocks[0],
      input: { command: { kind: 'event', path: ['command'] } } }] }).valid).toBe(false);
  });
  it('admits inputless fresh Session creation while refusing reused conversations and hidden input', () => {
    const definition = { defaults: { agentTarget: CLAUDE_AGENT_TARGET, conversation: { kind: 'fresh' } },
      blocks: [textStep('create', '', { inputMode: 'none' })] };
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    expect(validateWorkflowDefinition({ ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'existing_session', sessionId: 'session', machineId: 'machine' } } }).valid).toBe(true);
    expect(validateWorkflowDefinition({ ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'origin_session' } } }).valid).toBe(false);
    expect(validateWorkflowDefinition({ ...definition, blocks: [textStep('create', 'hidden prompt', { inputMode: 'none' })] }).valid).toBe(false);
    expect(validateWorkflowDefinition({ ...definition, defaults: { ...definition.defaults,
      executionTarget: { kind: 'detached_run' } } }).valid).toBe(false);
  });
  it('requires actual text for a required Action value while preserving optional empty values and future bindings', () => {
    const definition = (message: unknown) => ({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {
        message, title: { kind: 'literal', value: '' }, channels: { kind: 'literal', value: [] },
      } }] });
    for (const value of ['', '  \n ']) {
      const result = validateWorkflowDefinition(definition({ kind: 'literal', value }));
      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'invalid_input', path: '/blocks/0/input/message', blockId: 'notify' }));
    }
    expect(validateWorkflowDefinition(definition({ kind: 'literal', value: 'Done' })).valid).toBe(true);
    expect(validateWorkflowDefinition({ ...definition({ kind: 'input', name: 'message' }),
      inputs: [{ name: 'message', valueType: 'string', required: true }] }).valid).toBe(true);
  });
  it('returns every issue in one pass: structural empty prompts together with Action field issues (DESIGN-7 P3)', () => {
    const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [
      textStep('draft', ''),
      { kind: 'wait', id: 'hold', document: { text: '', references: [], attachments: [] } },
      { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: '' } } },
    ] });
    expect(result.valid).toBe(false);
    const paths = result.issues.filter((entry) => entry.severity === 'error').map((entry) => entry.path);
    // The two prompts (structural) and the blank required Message (semantic) are counted at once,
    // so "N things to fix" and Start's refusal never grow after the prompts are written.
    expect(paths).toEqual(expect.arrayContaining(['/blocks/0/document/text', '/blocks/1/document/text', '/blocks/2/input/message']));
    expect(new Set(paths).size).toBe(paths.length);
    // A stand-in used only to reach the semantic walk never surfaces as a normalized definition.
    expect(result.normalizedDefinition).toBeUndefined();
    // With the prompts written, the count is exactly what is left.
    const written = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [
      textStep('draft', 'Write it'),
      { kind: 'wait', id: 'hold', document: { text: 'Check', references: [], attachments: [] } },
      { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: '' } } },
    ] });
    expect(written.issues.filter((entry) => entry.severity === 'error').map((entry) => entry.path)).toEqual(['/blocks/2/input/message']);
  });
  it('counts an unreadable input default together with an empty prompt and the condition that no longer compares', () => {
    const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      // An editor draft stands in a default it cannot read as NaN.
      inputs: [{ name: 'ready', valueType: 'boolean', required: false, default: Number.NaN }],
      blocks: [
        { kind: 'if', id: 'gate', when: { kind: 'compare', left: { kind: 'input', name: 'ready' }, operator: 'eq', right: { kind: 'literal', value: 'yes' } },
          then: [textStep('draft', '')] },
      ] }, { forAuthoring: true });
    expect(result.valid).toBe(false);
    expect(result.normalizedDefinition).toBeUndefined();
    expect(result.issues.filter((entry) => entry.severity === 'error').map((entry) => entry.path).sort())
      .toEqual(['/blocks/0/then/0/document/text', '/blocks/0/when', '/inputs/0/default']);
  });
  it('retains contextual issues with an empty prompt and other structural failures without a persistable stand-in', () => {
    const contextual = {
      code: 'unsupported_persisted_attachment' as const,
      severity: 'error' as const,
      path: '/blocks/draft/document/attachments/0/content',
      message: 'The attachment still has staged bytes.',
      blockId: 'draft',
    };
    for (const blocks of [[textStep('draft', '')], [{ kind: 'step', id: 'draft', document: { text: 42 } }]]) {
      const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks }, {
        targetIssues: [contextual], targetValidation: 'unavailable',
      });
      expect(result.valid).toBe(false);
      expect(result.normalizedDefinition).toBeUndefined();
      expect(result.issues).toContainEqual(contextual);
      expect(result.issues.some((entry) => entry.path === '/blocks/0/document/text')).toBe(true);
      expect(result.targetValidation).toBe('unavailable');
    }
    const written = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [textStep('draft', 'Write it')] }, {
      targetIssues: [contextual],
    });
    expect(written.valid).toBe(false);
    expect(written.issues).toEqual([contextual]);
  });
  it('uses the same missing-value contract for required child inputs, without rejecting optional blank text', () => {
    const definition = (title: string) => ({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [{
      kind: 'workflow', id: 'child', workflowRef: 'builtin:open-a-pull-request', input: {
        base: { kind: 'literal', value: 'main' }, title: { kind: 'literal', value: title }, body: { kind: 'literal', value: '' },
      },
    }] });
    expect(validateWorkflowDefinition(definition('  ')).issues).toContainEqual(expect.objectContaining({
      code: 'invalid_input', path: '/blocks/0/input/title', blockId: 'child',
    }));
    expect(validateWorkflowDefinition(definition('Release')).valid).toBe(true);
  });
  it('opens retained literal engine choices as flat selections and preserves bindings', () => {
    const engine = { agentTarget: CLAUDE_AGENT_TARGET, effort: 'low' };
    const retained = { engine };
    expect(createStoredReadSchema(WorkflowStepSelectionV1Schema).parse(retained)).toMatchObject({
      agentTarget: CLAUDE_AGENT_TARGET,
      sessionConfigOptionOverrides: { overrides: { reasoning_effort: { value: 'low' } } },
    });
    expect(createStoredReadSchema(WorkflowStepSelectionV1Schema).parse({ engine: { role: 'reviewer' } }))
      .toEqual({ roleId: 'reviewer' });
    expect(createStoredReadSchema(WorkflowStepSelectionV1Schema).parse({ engine: { kind: 'input', name: 'reviewer' } }))
      .toMatchObject({ engine: { kind: 'input', name: 'reviewer' } });
  });
  it('round-trips run when through canonical, ingress, insertion and stored block parsing', () => {
    for (const runWhen of ['success', 'failure', 'always']) {
      const block = { ...textStep('work', 'Prompt'), runWhen };
      expect(WorkflowBlockSchema.parse(block)).toMatchObject({ runWhen });
      expect(WorkflowInsertBlockV1Schema.parse(block)).toMatchObject({ runWhen });
      expect(createStoredReadSchema(WorkflowBlockSchema).parse({ ...block, future: true })).toMatchObject({ runWhen });
      expect(validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [block] }).valid).toBe(true);
    }
    expect(WorkflowBlockSchema.safeParse({ ...textStep('work', 'Prompt'), runWhen: 'cancelled' }).success).toBe(false);
    expect(WorkflowBlockSchema.parse(textStep('work', 'Prompt'))).not.toHaveProperty('runWhen');
    const evaluator = { ...textStep('judge', 'Decide'), result: { kind: 'decision', decisions: ['continue', 'done'] }, runWhen: 'failure' };
    expect(WorkflowBlockSchema.safeParse({ kind: 'loop', id: 'repeat', body: [textStep('work', 'Work')],
      repetition: { kind: 'evaluate', maxIterations: 2, history: 'none', evaluator } }).success).toBe(false);
  });
  it('round-trips authored names on every block kind while stored readers drop unknown fields', () => {
    const leaf = textStep('work', 'Prompt');
    const blocks = [leaf,
      { kind: 'action', id: 'notify', actionId: 'notifications.notify_me' },
      { kind: 'workflow', id: 'child', workflowRef: 'builtin:keep-going' },
      { kind: 'wait', id: 'hold', document: leaf.document },
      { kind: 'parallel', id: 'panel', failurePolicy: 'fail_stop', branches: [{ id: 'lane', blocks: [leaf] }] },
      { kind: 'loop', id: 'repeat', body: [leaf], repetition: { kind: 'count', count: { kind: 'literal', value: 2 } } },
      { kind: 'if', id: 'choice', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [leaf] },
    ];
    const name = 'Authored name '.repeat(12).trim();
    for (const block of blocks) {
      const named = WorkflowBlockSchema.parse({ ...block, name: `  ${name}  ` });
      expect(named).toMatchObject({ name });
      expect(WorkflowBlockSchema.parse(JSON.parse(JSON.stringify(named)))).toEqual(named);
      expect(createStoredReadSchema(WorkflowBlockSchema).parse({ ...named, futureField: true })).toEqual(named);
      expect(WorkflowBlockSchema.safeParse({ ...named, futureField: true }).success).toBe(false);
      expect(createStoredReadSchema(WorkflowBlockSchema).safeParse({ ...named, name: 12 }).success).toBe(false);
      expect(WorkflowBlockSchema.parse({ ...block, name: '  ' })).not.toHaveProperty('name');
      const { id: _id, ...insert } = block;
      expect(WorkflowInsertBlockV1Schema.parse({ ...insert, name: '  ' })).not.toHaveProperty('name');
      expect(WorkflowBlockSchema.parse(block)).not.toHaveProperty('name');
    }
    const evaluator = WorkflowBlockSchema.parse({ kind: 'loop', id: 'evaluate', name: 'Check progress', body: [leaf],
      repetition: { kind: 'evaluate', maxIterations: 2, history: 'none', evaluator: { ...leaf, id: 'judge', name: '  Judge  ' } } });
    expect(evaluator).toMatchObject({ repetition: { evaluator: { name: 'Judge' } } });
    const blankEvaluator = { kind: 'loop', id: 'evaluate', body: [leaf], repetition: {
      kind: 'evaluate', maxIterations: 2, history: 'none', evaluator: { ...leaf, id: 'judge', name: '  ' },
    } };
    expect(WorkflowBlockSchema.parse(blankEvaluator)).not.toHaveProperty('repetition.evaluator.name');
    expect(WorkflowInsertBlockV1Schema.parse(blankEvaluator)).not.toHaveProperty('repetition.evaluator.name');
    expect(WorkflowStepSchema.parse({ ...leaf, name: '  ' })).not.toHaveProperty('name');
  });

  it('admits deeply nested conditions without imposing a nesting limit', () => {
    let condition: WorkflowCondition = { kind: 'exists', value: { kind: 'literal', value: true } };
    for (let depth = 0; depth < 12_000; depth += 1) {
      condition = depth % 3 === 0 ? { kind: 'not', condition }
        : { kind: depth % 3 === 1 ? 'all' : 'any', conditions: [condition] };
    }
    expect(WorkflowDefinitionSchema.safeParse({ version: 1,
      blocks: [textStep('work', 'Work', { onlyWhen: condition })] }).success).toBe(true);
    expect(sameStrictJsonValue(WorkflowConditionSchema.parse(condition), condition)).toBe(true);
    expect(WorkflowConditionSchema.safeParse({ kind: 'not', condition, unknownField: true }).success).toBe(false);
    const opened = createStoredReadSchema(WorkflowConditionSchema).parse({ kind: 'not', condition, unknownField: true });
    expect(sameStrictJsonValue(opened, { kind: 'not', condition })).toBe(true);
    expect(createStoredReadSchema(WorkflowConditionSchema).parse({ kind: 'not', extension: true,
      condition: { kind: 'exists', value: { kind: 'literal', value: true }, extension: true } }))
      .toEqual({ kind: 'not', condition: { kind: 'exists', value: { kind: 'literal', value: true } } });
  });

  it('admits a metric-series anomaly condition with a user-supplied robust-score cutoff', () => {
    const condition = { kind: 'anomaly', series: { kind: 'result',
      producer: { blockId: 'metricSeries', scope: { kind: 'current' } }, path: [] },
      robustScoreThreshold: 3.5, minAbsoluteChange: 5, minPercentChange: 10,
      seasonality: 'weekday', cooldownMs: 86_400_000 };
    expect(WorkflowConditionSchema.safeParse(condition).success).toBe(true);
    expect(WorkflowConditionSchema.safeParse({ ...condition, robustScoreThreshold: -1 }).success).toBe(false);
    expect(WorkflowConditionSchema.safeParse({ ...condition, series: { kind: 'literal', value: 7 } }).success).toBe(false);
  });

  it.each([
    { kind: 'anomaly', robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'weekday' },
    { kind: 'percent_change', direction: 'increase', percentThreshold: 20, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none' },
    { kind: 'threshold', direction: 'above', threshold: 50, seasonality: 'none' },
  ])('requires $kind to directly guard Notify me', policy => {
    const condition = { ...policy, series: { kind: 'result', producer: { blockId: 'metricSeries' } }, cooldownMs: 86_400_000 };
    const source = textStep('metricSeries', 'Read series');
    const notify = { kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
      input: { message: { kind: 'literal', value: 'Metric changed' } }, onlyWhen: condition };
    const validate = (guarded: unknown) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [source, guarded],
    });
    expect(validate(notify)).toMatchObject({ valid: true });
    expect(codesOf(validate({ ...notify, onlyWhen: { kind: 'all', conditions: [condition] } }))).toContain('invalid_condition');
    expect(codesOf(validate({ ...notify, actionId: 'workflow.trigger.list' }))).toContain('invalid_condition');
    expect(codesOf(validate(textStep('other', 'Respond', { onlyWhen: condition })))).toContain('invalid_condition');
  });

  it('admits a recurring metric-series range as an Action input binding', () => {
    const binding = { kind: 'metric_series_range', granularity: 'week', seasonality: 'weekday', previewDays: 30 };
    const action = { kind: 'action', id: 'series', actionId: 'happier.analytics-views/actions/read-series',
      input: { range: binding } };
    expect(WorkflowDefinitionSchema.safeParse({ version: 1, defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [action] }).success).toBe(true);
    expect(WorkflowDefinitionSchema.safeParse({ version: 1, defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{ ...action, input: { range: { ...binding, granularity: undefined } } }] }).success).toBe(false);
  });

  it('keeps item counter references path-free and reports their lexical scope', () => {
    const outOfScope = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('root', 'Work', { input: [{ kind: 'item', field: 'count' }] })] });
    expect(codesOf(outOfScope)).toContain('invalid_reference_scope');
    const inScope = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{ kind: 'loop', id: 'items', repetition: { kind: 'items',
        items: { kind: 'literal', value: ['A'] }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [textStep('work', 'Work', { input: [{ kind: 'item', field: 'count' }] })] }] });
    expect(inScope.valid).toBe(true);
    expect(inScope.normalizedDefinition?.blocks[0]).toMatchObject({ body: [{ input: [{ kind: 'item', field: 'count' }] }] });
  });
  it('normalizes role-backed Agent and non-Agent leaves through the canonical owner', () => {
    const result = validateWorkflowDefinition({ version: 1,
      roles: [{ roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Build carefully'), runsAs: { kind: 'session' } }],
      defaults: { roleId: 'builder' },
      blocks: [textStep('build', 'Build'),
        { kind: 'action', id: 'notify', actionId: 'user.notify', input: { message: { kind: 'literal', value: 'Done' } } },
        { kind: 'workflow', id: 'child', workflowRef: 'builtin:keep-going', input: {} },
        { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }],
    });
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(WorkflowDefinitionSchema.safeParse(result.normalizedDefinition).success).toBe(true);
  });
  it('authors who runs a step in the Session spawn vocabulary', () => {
    const accepts = (selection: unknown) => WorkflowStepSelectionV1Schema.safeParse(selection).success;
    expect(accepts({ roleId: 'judge' })).toBe(true);
    expect(accepts({ agentTarget: CLAUDE_AGENT_TARGET, sessionConfigOptionOverrides: { v: 1, updatedAt: 0,
      overrides: { reasoning_effort: { value: 'high', updatedAt: 0 } } } })).toBe(true);
    expect(accepts({ engine: { kind: 'input', name: 'engines' } })).toBe(true);
    expect(accepts({ environmentVariables: { TOKEN: 'value' } })).toBe(true);
    // The retired arms and the workflow-only environment spelling are gone, not aliased.
    expect(accepts({ engine: { role: 'judge' } })).toBe(false);
    expect(accepts({ engine: { agentTarget: CLAUDE_AGENT_TARGET, effort: 'high' } })).toBe(false);
    expect(accepts({ launchEnvironment: { values: { TOKEN: 'value' }, unset: [] } })).toBe(false);
    // A Role or a binding decides the Agent; the same selection cannot also name one.
    expect(accepts({ roleId: 'judge', agentTarget: CLAUDE_AGENT_TARGET })).toBe(false);
    expect(accepts({ roleId: 'judge', engine: { kind: 'input', name: 'engines' } })).toBe(false);
    expect(accepts({ engine: { kind: 'input', name: 'engines' }, sessionConfigOptionOverrides: { v: 1, updatedAt: 0,
      overrides: { reasoning_effort: { value: 'high', updatedAt: 0 } } } })).toBe(false);
  });
  it('accepts portable origin conversation selection without embedded Session authority', () => {
    const originStep = textStep('origin', 'Continue the originating conversation', {
      input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'origin_session' } },
    });
    expect(WorkflowStepSchema.safeParse(originStep).success).toBe(true);
    expect(WorkflowStepSchema.safeParse({ ...originStep,
      execution: { conversation: { kind: 'origin_session', sessionId: 'literal-origin' } },
    }).success).toBe(false);
  });
  it('rejects cyclic block input without rejecting repeated acyclic branches', () => {
    const loop = { kind: 'loop', id: 'loop', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body: [] as unknown[] };
    loop.body.push(loop);
    const parsed = WorkflowBlockSchema.safeParse(loop);
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('expected cyclic block rejection');
    expect(parsed.error.issues[0]?.path).toEqual(['body', 0]);
    const leaf = textStep('work', 'Work');
    expect(WorkflowBlockSchema.safeParse({ ...loop, body: [leaf, leaf] }).success).toBe(true);
  });
  it('advertises recursive canonical block constraints to Action schema consumers', () => {
    const jsonSchema = z.toJSONSchema(WorkflowBlockSchema, { io: 'input', target: 'draft-7' });
    const validate = new Ajv({ strict: false }).compile(jsonSchema);
    expect(validate(createDeepWorkflowDefinition(12).blocks[0])).toBe(true);
    expect(validate({ kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'literal', value: true } },
      then: [textStep('bad', 'Work', { timeoutMs: 0 })], otherwise: [] })).toBe(false);
    expect(validate({ kind: 'loop', id: 'loop', body: ['Work'], repetition: { kind: 'count', count: { kind: 'literal', value: 1 } } })).toBe(false);
    expect(validate(textStep('work', 'Work', { unknown: true }))).toBe(false);
    const condition = { kind: 'all', conditions: [{ kind: 'not', condition: {
      kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false },
    } }] };
    expect(validate(textStep('work', 'Work', { onlyWhen: condition }))).toBe(true);
    expect(validate(textStep('work', 'Work', { onlyWhen: { ...condition, conditions: [
      { kind: 'not', condition: { kind: 'exists', value: { kind: 'literal', value: true }, extra: true } },
    ] } }))).toBe(false);
  });
  it('parses deep canonical structure and ingress with the same defaults and overrides', () => {
    const definition = createDeepWorkflowDefinition();
    const canonical = WorkflowDefinitionSchema.parse(definition);
    const ingress = WorkflowIngressSchema.parse(definition);
    const normalized = validateWorkflowDefinition(ingress);
    expect(normalized.valid).toBe(true);
    expect(sameStrictJsonValue(canonical, normalized.normalizedDefinition)).toBe(true);
    expect(sameStrictJsonValue(ingress, canonical)).toBe(true);
  });

  it('keeps canonical requirements distinct from shorthand ingress', () => {
    expect(WorkflowDefinitionSchema.safeParse({ version: 1, blocks: ['Work'] }).success).toBe(false);
    expect(WorkflowDefinitionSchema.safeParse({ blocks: [textStep('work', 'Work')] }).success).toBe(false);
    expect(WorkflowDefinitionSchema.safeParse({ version: 1, blocks: [{ kind: 'step', document: { text: 'Work' } }] }).success).toBe(false);
    expect(validateWorkflowDefinition({ blocks: ['Work'] }, { context: { agentTarget: CLAUDE_AGENT_TARGET } }).valid).toBe(true);
  });

  it('retains the exact malformed deep child path at canonical and ingress boundaries', () => {
    const definition = createDeepWorkflowDefinition();
    const path = deepWorkflowLeafPath();
    let leaf: unknown = definition;
    for (const segment of path) leaf = (leaf as Record<string | number, unknown>)[segment];
    (leaf as Record<string, unknown>).timeoutMs = 0;
    const parsed = WorkflowDefinitionSchema.safeParse(definition);
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('expected invalid timeout');
    expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual([...path, 'timeoutMs']);
    const normalized = normalizeWorkflowIngress(definition);
    expect(normalized.kind).toBe('issues');
    if (normalized.kind !== 'issues') throw new Error('expected invalid timeout');
    expect(normalized.issues.map((issue) => issue.path)).toContain(`/${[...path, 'timeoutMs'].join('/')}`);
  });

  it('round-trips deep canonical definitions through document export and import', () => {
    const definition = createDeepWorkflowDefinition();
    const serialized = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition });
    const imported = parseWorkflowDocumentJsonV1(serialized);
    expect(sameStrictJsonValue(imported.definition, definition)).toBe(true);
  });
  it('rejects a terminal newline in an authored block identity', () => {
    expect(WorkflowBlockIdProtocolSchema.safeParse('analyze\n').success).toBe(false);
  });

  it('expands a prompt-only string block into one canonical step with a deterministic id', () => {
    const result = validateWorkflowDefinition(
      { version: 1, defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: ['Analyze the repository.'] },
    );

    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    const blocks = result.normalizedDefinition?.blocks ?? [];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: 'step',
      id: 'wf--step-0',
      document: { text: 'Analyze the repository.', references: [], attachments: [] },
      input: [],
      result: { kind: 'text' },
    });
    expect(blocks[0]).not.toHaveProperty('execution');
  });

  it('expands a prompt-only string at every block-list position with a scoped id', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        {
          kind: 'parallel',
          id: 'checks',
          failurePolicy: 'collect_outcomes',
          branches: [{ id: 'lint', blocks: ['Run the linter'] }],
        },
        {
          kind: 'loop',
          id: 'each',
          repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
          body: ['Do the work'],
        },
        {
          kind: 'if',
          id: 'gate',
          when: { kind: 'exists', value: { kind: 'literal', value: true } },
          then: ['Handle the true case'],
          otherwise: ['Handle the other case'],
        },
      ],
    });

    expect(result.issues).toEqual([]);
    const blocks = result.normalizedDefinition?.blocks ?? [];
    const parallel = blocks[0] as { branches: ReadonlyArray<{ blocks: ReadonlyArray<{ id: string }> }> };
    const loop = blocks[1] as { body: ReadonlyArray<{ id: string }> };
    const conditional = blocks[2] as { then: ReadonlyArray<{ id: string }>; otherwise: ReadonlyArray<{ id: string }> };

    expect(parallel.branches[0]!.blocks[0]!.id).toBe('wf-checks_lint-step-0');
    expect(loop.body[0]!.id).toBe('wf-each_body-step-0');
    expect(conditional.then[0]!.id).toBe('wf-gate_then-step-0');
    expect(conditional.otherwise[0]!.id).toBe('wf-gate_otherwise-step-0');
  });

  it('never lets an assigned nested id collide with an authored id elsewhere', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        textStep('wf-each_body-step-0', 'Authored first'),
        {
          kind: 'loop',
          id: 'each',
          repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
          body: ['Assigned second'],
        },
      ],
    });
    expect(result.issues).toEqual([]);
    const loop = result.normalizedDefinition?.blocks[1] as { body: ReadonlyArray<{ id: string }> };
    expect(loop.body[0]!.id).toBe('wf-each_body-step-0-2');
  });

  it('keeps the ingress dialect structurally identical to the definition apart from strings', () => {
    // Guards the one deliberate duplication: the ingress union exists only to
    // permit prompt-only strings, so any structured block the definition accepts
    // must round-trip through ingress unchanged, and vice versa.
    const structured = {
      version: 1,
      inputs: [],
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        {
          kind: 'parallel',
          id: 'checks',
          failurePolicy: 'collect_outcomes',
          maxConcurrent: 2,
          branches: [{ id: 'lint', blocks: [textStep('run-lint', 'lint')] }],
        },
        {
          kind: 'if',
          id: 'gate',
          when: { kind: 'exists', value: { kind: 'literal', value: true } },
          then: [textStep('yes', 'yes')],
          otherwise: [],
        },
      ],
    };

    const asDefinition = WorkflowDefinitionSchema.safeParse(structured);
    const asIngress = WorkflowIngressSchema.safeParse(structured);
    expect(asDefinition.success).toBe(true);
    expect(asIngress.success).toBe(true);
    expect(asIngress.data).toEqual(asDefinition.data);

    // A block the definition rejects is rejected by ingress too.
    const invalid = { ...structured, blocks: [{ kind: 'parallel', id: 'x', branches: [] }] };
    expect(WorkflowDefinitionSchema.safeParse(invalid).success).toBe(false);
    expect(WorkflowIngressSchema.safeParse(invalid).success).toBe(false);
  });

  it('is idempotent: re-normalizing an assigned id produces the same definition', () => {
    const first = validateWorkflowDefinition(
      { defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: ['One', 'Two'] },
    );
    const second = validateWorkflowDefinition(first.normalizedDefinition);
    expect(second.normalizedDefinition).toEqual(first.normalizedDefinition);
    expect(second.valid).toBe(true);
  });

  it('never renames an authored object id and suffixes only on a real collision', () => {
    const taken = new Set(['wf--step-0']);
    expect(assignWorkflowIngressBlockId({ parentPath: '', ordinal: 0, takenIds: taken })).toBe('wf--step-0-2');
    expect(assignWorkflowIngressBlockId({ parentPath: '', ordinal: 1, takenIds: taken })).toBe('wf--step-1');

    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('wf--step-0', 'Authored'), 'Ingress'],
    });
    const ids = (result.normalizedDefinition?.blocks ?? []).map((block) => block.id);
    expect(ids).toEqual(['wf--step-0', 'wf--step-1']);
  });

  it('inherits the trusted calling Session Agent only when the definition has none', () => {
    const withoutAgent = validateWorkflowDefinition({ blocks: ['Analyze'] });
    expect(withoutAgent.valid).toBe(false);
    expect(codesOf(withoutAgent)).toContain('target_unavailable');

    const withContext = validateWorkflowDefinition(
      { blocks: ['Analyze'] },
      { context: { agentTarget: CLAUDE_AGENT_TARGET, machineId: 'machine-1' } },
    );
    expect(withContext.valid).toBe(true);
    expect(withContext.normalizedDefinition?.defaults.agentTarget).toEqual(CLAUDE_AGENT_TARGET);

    // An explicit authored value wins; the host context never overwrites it.
    const other = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const withAuthored = validateWorkflowDefinition(
      { defaults: { agentTarget: other }, blocks: ['Analyze'] },
      { context: { agentTarget: CLAUDE_AGENT_TARGET } },
    );
    expect(withAuthored.normalizedDefinition?.defaults.agentTarget).toEqual(other);
  });

  it('enforces the canonical block-id grammar without inventing a length quota', () => {
    const missingId = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{ kind: 'step', document: { text: 'x' } }],
    });
    expect(missingId.valid).toBe(false);
    expect(codesOf(missingId)).toContain('invalid_id');

    const unknownField = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { nope: true })],
    });
    expect(codesOf(unknownField)).toContain('unknown_field');

    const reserved = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('$root', 'x')],
    });
    expect(reserved.valid).toBe(false);
    expect(codesOf(reserved)).toContain('invalid_id');

    const longButValidId = `step_${'a'.repeat(300)}`;
    const withoutInventedLengthQuota = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep(longButValidId, 'x')],
    });
    expect(withoutInventedLengthQuota.issues).toEqual([]);
    expect(withoutInventedLengthQuota.normalizedDefinition?.blocks[0]?.id).toBe(longButValidId);
  });

  it('rejects a parallel display-name field outside the canonical definition', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('named', 'x', { displayName: 'Display name' })],
    });
    expect(result.valid).toBe(false);
    expect(codesOf(result)).toContain('unknown_field');
  });

  it('reports a duplicate id once with its exact path', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('same', 'a'), textStep('same', 'b')],
    });
    const duplicate = result.issues.filter((issue) => issue.code === 'duplicate_id');
    expect(duplicate).toHaveLength(1);
    expect(duplicate[0]?.path).toBe('/blocks/1/id');
    expect(duplicate[0]?.blockId).toBe('same');
  });

  it('preserves an omitted step timeout as no authored deadline', () => {
    const explicit = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('timed', 'x', { timeoutMs: 60_000 })],
    });
    expect(explicit.issues).toEqual([]);
    expect(explicit.normalizedDefinition?.blocks[0]).toMatchObject({ timeoutMs: 60_000 });

    // Omission must survive normalization unchanged: an omitted authored
    // timeout means "no authored observation deadline" and must never be
    // normalized to a fallback value by this schema.
    const omitted = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: ['Analyze'],
    });
    expect(omitted.issues).toEqual([]);
    expect(omitted.normalizedDefinition?.blocks[0]).not.toHaveProperty('timeoutMs');

    const baseStep = {
      kind: 'step' as const,
      id: 'a',
      document: { text: 'x', references: [], attachments: [] },
    };
    for (const timeoutMs of [0, -1_000, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(WorkflowStepSchema.safeParse({ ...baseStep, timeoutMs }).success).toBe(false);
    }
  });
});

describe('workflow reference scopes', () => {
  it('accepts a Wait answer as a result and rejects its use as a folder source', () => {
    const producer = { blockId: 'source', scope: { kind: 'current' } };
    const wait = { kind: 'wait', id: 'source', document: { text: 'Reply', references: [], attachments: [] }, result: { kind: 'text' } };
    const validate = (source: unknown, consumer: Record<string, unknown>) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [source, textStep('read', 'Read', consumer)],
    });
    const input = [{ kind: 'result', producer, path: [] }];
    const workspace = { kind: 'from_step', producer };
    expect(validate(wait, { input }).issues).toEqual([]);
    expect(validate(textStep('source', 'Reply'), { input, execution: { workspace } }).issues).toEqual([]);
    expect(validate(wait, { input, execution: { workspace } }).issues).toContainEqual(expect.objectContaining({
      code: 'missing_reference', path: '/blocks/1/execution/workspace',
    }));
  });

  it('rejects a structural folder source and preserves a guard checking for an absent folder', () => {
    const group = { kind: 'group', id: 'source', body: [textStep('work', 'Work')] };
    const folder = { kind: 'workspace', producer: { blockId: 'source', scope: { kind: 'current' } }, field: 'directory' };
    const validate = (consumer: Record<string, unknown>) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [group, textStep('read', 'Read', consumer)],
    });
    expect(validate({ onlyWhen: { kind: 'exists', value: folder } }).issues).toEqual([]);
    expect(validate({ input: [folder] }).issues).toContainEqual(expect.objectContaining({
      code: 'missing_reference', path: '/blocks/1/input/0',
    }));
  });

  const linear: unknown = {
    version: 1,
    inputs: [{ name: 'topic', valueType: 'string', required: true, description: 'Subject to analyze' }],
    defaults: { agentTarget: CLAUDE_AGENT_TARGET, conversation: { kind: 'shared_run' } },
    blocks: [
      textStep('analyze', 'Analyze the supplied topic and list risks.', {
        input: [{ kind: 'input', name: 'topic' }],
        result: { kind: 'text' },
      }),
      textStep('implement', 'Implement the safe plan from the supplied analysis.', {
        input: [
          { kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] },
          { kind: 'workspace', producer: { blockId: 'analyze', scope: { kind: 'current' } }, field: 'directory' },
        ],
        result: { kind: 'text' },
      }),
    ],
    finalOutput: { kind: 'result', producer: { blockId: 'implement', scope: { kind: 'current' } }, path: [] },
  };

  it('accepts the canonical linear two-step definition', () => {
    const result = validateWorkflowDefinition(linear);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.normalizedDefinition?.finalOutput?.producer.blockId).toBe('implement');
  });

  it('rejects a forward reference and an unknown producer with distinct codes', () => {
    const forward = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        textStep('a', 'first', {
          input: [{ kind: 'result', producer: { blockId: 'b', scope: { kind: 'current' } } }],
        }),
        textStep('b', 'second'),
      ],
    });
    expect(codesOf(forward)).toContain('invalid_reference_scope');

    const unknown = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', {
        input: [{ kind: 'result', producer: { blockId: 'ghost', scope: { kind: 'current' } } }],
      })],
    });
    expect(codesOf(unknown)).toContain('missing_reference');
  });

  it('rejects a reference to an undeclared input', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { input: [{ kind: 'input', name: 'missing' }] })],
    });
    expect(codesOf(result)).toContain('missing_reference');
    expect(result.issues[0]?.path).toBe('/blocks/0/input/0/name');
  });

  it('accepts the nested parallel-items plus evaluator example verbatim', () => {
    const result = validateWorkflowDefinition({
      version: 1,
      inputs: [{ name: 'files', valueType: 'json', required: true }],
      defaults: { agentTarget: CLAUDE_AGENT_TARGET, conversation: { kind: 'fresh' } },
      blocks: [
        {
          kind: 'loop',
          id: 'review-files',
          repetition: {
            kind: 'items',
            items: { kind: 'input', name: 'files' },
            execution: 'parallel',
            failurePolicy: 'collect_outcomes',
            maxConcurrent: 4,
          },
          body: [
            textStep('inspect', 'Inspect the current item and report findings.', {
              input: [{ kind: 'item', field: 'value' }],
              result: {
                kind: 'json',
                schema: { type: 'object', properties: { passed: { type: 'boolean' } }, required: ['passed'] },
              },
            }),
            textStep('repair', 'Apply a repair only when inspection did not pass.', {
              input: [
                { kind: 'item', field: 'value' },
                { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: [] },
              ],
              result: { kind: 'text' },
              onlyWhen: {
                kind: 'compare',
                operator: 'eq',
                left: { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: ['passed'] },
                right: { kind: 'literal', value: false },
              },
            }),
          ],
        },
        {
          kind: 'loop',
          id: 'judge',
          repetition: {
            kind: 'evaluate',
            maxIterations: 3,
            history: 'latest',
            evaluator: textStep('judge-step', 'Continue only if unresolved risk remains.', {
              input: [{ kind: 'result', producer: { blockId: 'review-files', scope: { kind: 'outer', levels: 1 } }, path: [] }],
              result: { kind: 'decision', decisions: ['continue', 'stop'] },
            }),
          },
          body: [
            textStep('summarize', 'Summarize the collected file outcomes.', {
              execution: { conversation: { kind: 'shared_run' } },
              input: [{ kind: 'result', producer: { blockId: 'review-files', scope: { kind: 'outer', levels: 1 } }, path: [] }],
              result: { kind: 'text' },
            }),
          ],
        },
        textStep('publish', 'Return the final review summary.', {
          input: [{ kind: 'result', producer: { blockId: 'judge', scope: { kind: 'current' } }, path: [] }],
          result: { kind: 'text' },
        }),
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'publish', scope: { kind: 'current' } }, path: [] },
    });

    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('rejects the current item outside a for-each loop and an out-of-range outer scope', () => {
    const item = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { input: [{ kind: 'item', field: 'value' }] })],
    });
    expect(codesOf(item)).toContain('invalid_reference_scope');

    const outer = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        textStep('first', 'x'),
        textStep('second', 'y', {
          input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'outer', levels: 2 } } }],
        }),
      ],
    });
    expect(codesOf(outer)).toContain('invalid_reference_scope');
  });

  it('resolves previous_iteration only for an enclosing loop', () => {
    const build = (loopBlockId: string) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'each',
        repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
        body: [
          textStep('work', 'do work'),
          textStep('review', 'review', {
            input: [{ kind: 'result', producer: { blockId: 'work', scope: { kind: 'previous_iteration', loopBlockId } } }],
          }),
        ],
      }],
    });

    expect(build('each').issues).toEqual([]);
    expect(codesOf(build('nope'))).toContain('invalid_reference_scope');
  });

  it('rejects a final output that is nested inside another block', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'each',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [textStep('inner', 'x')],
      }],
      finalOutput: { kind: 'result', producer: { blockId: 'inner', scope: { kind: 'current' } }, path: [] },
    });
    expect(codesOf(result)).toContain('invalid_reference_scope');
  });

  it('rejects previous parallel items even at concurrency one while preserving nested sequential loops', () => {
    const previous = (blockId: string, loopBlockId: string) => ({
      kind: 'result', producer: { blockId, scope: { kind: 'previous_iteration', loopBlockId } },
    });
    const build = (execution: 'parallel' | 'sequential', nested: boolean) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop', id: 'each',
        repetition: {
          kind: 'items', items: { kind: 'literal', value: ['A', 'A', 'B'] },
          execution, failurePolicy: 'fail_stop', ...(execution === 'parallel' ? { maxConcurrent: 1 } : {}),
        },
        body: nested ? [{
          kind: 'loop', id: 'inner', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
          body: [textStep('work', 'work', { input: [previous('work', 'inner')] })],
        }] : [textStep('work', 'work', { input: [previous('work', 'each')] })],
      }],
    });
    expect(codesOf(build('parallel', false))).toContain('invalid_reference_scope');
    expect(build('sequential', false).issues).toEqual([]);
    expect(build('parallel', true).issues).toEqual([]);
  });

  it('accepts optional result inputs and refuses them in conditions, final output and loop sources', () => {
    const optional = { kind: 'result', producer: { blockId: 'source', scope: { kind: 'current' } }, path: [], optional: true };
    const build = (extra: Record<string, unknown>, finalOutput?: unknown) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('source', 'source'), textStep('consumer', 'consume', extra)],
      ...(finalOutput === undefined ? {} : { finalOutput }),
    });
    expect(build({ input: [optional] }).issues).toEqual([]);
    expect(codesOf(build({ onlyWhen: { kind: 'exists', value: optional } }))).toContain('invalid_reference_scope');
    expect(codesOf(build({}, optional))).toContain('invalid_reference_scope');
    const loop = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('source', 'source'), {
        kind: 'loop', id: 'loop', repetition: { kind: 'count', count: optional }, body: [textStep('work', 'work')],
      }],
    });
    expect(codesOf(loop)).toContain('invalid_reference_scope');
  });

  it('binds trailing counts to a prior producer in the nearest loop body', () => {
    const count = {
      kind: 'loop_trailing_count', producer: { blockId: 'check', scope: { kind: 'current' } },
      path: ['verdict'], equals: 'no_progress',
    };
    const inside = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop', id: 'rounds',
        repetition: { kind: 'until', maxIterations: 4, stopWhen: {
          kind: 'compare', operator: 'gte', left: count, right: { kind: 'literal', value: 3 },
        } },
        body: [textStep('check', 'check'), {
          kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'literal', value: true } },
          then: [textStep('report', 'report', { input: [count] })],
        }],
      }],
    });
    expect(inside.issues).toEqual([]);
    const outside = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('check', 'check'), textStep('report', 'report', { input: [count] })],
    });
    expect(codesOf(outside)).toContain('invalid_reference_scope');
  });

  it('validates trailing counts of current and previous iterations as numbers within their loop', () => {
    const count = {
      kind: 'loop_trailing_count', producer: { blockId: 'check', scope: { kind: 'current' } },
      path: ['verdict'], equals: 'no_progress',
    };
    const build = (left: unknown, right: unknown) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('root-check', 'root'), {
        kind: 'loop', id: 'outer-loop',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [textStep('outer-check', 'outer'), {
          kind: 'loop', id: 'inner-loop',
          repetition: { kind: 'until', maxIterations: 3, stopWhen: {
            kind: 'compare', operator: 'gte', left, right,
          } },
          body: [textStep('check', 'check')],
        }],
      }],
    });
    expect(build(count, { kind: 'literal', value: 2 }).issues).toEqual([]);
    expect(codesOf(build(count, { kind: 'literal', value: '2' }))).toContain('invalid_condition');
    expect(codesOf(build({
      ...count, producer: { blockId: 'outer-check', scope: { kind: 'outer', levels: 1 } },
    }, { kind: 'literal', value: 2 }))).toContain('invalid_reference_scope');
    const previous = {
      ...count, producer: { blockId: 'check', scope: { kind: 'previous_iteration', loopBlockId: 'inner-loop' } },
    };
    expect(build(previous, { kind: 'literal', value: 2 }).issues).toEqual([]);
    expect(codesOf(build({
      ...previous, producer: { ...previous.producer, scope: { kind: 'previous_iteration', loopBlockId: 'missing-loop' } },
    }, { kind: 'literal', value: 2 }))).toContain('invalid_reference_scope');
  });

  it('keeps the authored final output stable regardless of block ordering in the response', () => {
    const result = validateWorkflowDefinition(linear);
    const reversedIssueOrder = validateWorkflowDefinition({
      ...(result.normalizedDefinition as WorkflowDefinitionV1),
      blocks: [...(result.normalizedDefinition?.blocks ?? [])],
    });
    expect(reversedIssueOrder.normalizedDefinition?.finalOutput?.producer.blockId).toBe('implement');
  });
});

describe('workflow container policies', () => {
  it('persists explicit failure policy and container concurrency, and rejects concurrency on sequential items', () => {
    const parallel = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'parallel',
        id: 'checks',
        failurePolicy: 'collect_outcomes',
        maxConcurrent: 2,
        branches: [
          { id: 'left', blocks: [textStep('a', 'x')] },
          { id: 'right', blocks: [textStep('b', 'y')] },
        ],
      }],
    });
    expect(parallel.issues).toEqual([]);
    const block = parallel.normalizedDefinition?.blocks[0];
    expect(block).toMatchObject({ failurePolicy: 'collect_outcomes', maxConcurrent: 2 });

    const omitted = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'parallel',
        id: 'checks',
        failurePolicy: 'fail_stop',
        branches: [{ id: 'only', blocks: [textStep('a', 'x')] }],
      }],
    });
    expect(omitted.issues).toEqual([]);
    expect(omitted.normalizedDefinition?.blocks[0]).not.toHaveProperty('maxConcurrent');

    const sequential = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'each',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: [1, 2] },
          execution: 'sequential',
          failurePolicy: 'fail_stop',
          maxConcurrent: 3,
        },
        body: [textStep('inner', 'x')],
      }],
    });
    expect(codesOf(sequential)).toContain('invalid_max_concurrent');
  });

  it('lets a later sibling reference a named parallel branch result', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [
        {
          kind: 'parallel',
          id: 'checks',
          failurePolicy: 'collect_outcomes',
          branches: [{ id: 'lint', blocks: [textStep('run-lint', 'lint')] }],
        },
        textStep('report', 'report', {
          input: [{ kind: 'result', producer: { blockId: 'lint', scope: { kind: 'current' } } }],
        }),
      ],
    });
    expect(result.issues).toEqual([]);
  });

  it('requires evaluator continuation and permits declared decisions on ordinary steps', () => {
    const badEvaluator = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'judge',
        repetition: {
          kind: 'evaluate',
          maxIterations: 2,
          history: 'none',
          evaluator: textStep('judge-step', 'decide', { result: { kind: 'text' } }),
        },
        body: [textStep('work', 'x')],
      }],
    });
    expect(codesOf(badEvaluator)).toContain('invalid_result_contract');

    const strayDecision = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { result: { kind: 'decision', decisions: ['continue', 'done', 'stuck'] } })],
    });
    expect(strayDecision.valid).toBe(true);
    for (const decisions of [['done', 'stuck'], ['continue']]) {
      expect(codesOf(validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [{
        kind: 'loop', id: 'judge', body: [textStep('work', 'x')], repetition: {
          kind: 'evaluate', maxIterations: 2, history: 'none',
          evaluator: textStep('judge-step', 'decide', { result: { kind: 'decision', decisions } }),
        },
      }] }))).toContain('invalid_result_contract');
    }
  });

  it('accepts a previous-round Agent evaluator as a conversation producer', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop', id: 'rounds', repetition: {
          kind: 'evaluate', maxIterations: 2, history: 'none',
          evaluator: textStep('judge-step', 'decide', { result: { kind: 'decision', decisions: ['continue', 'done'] } }),
        },
        body: [textStep('work', 'continue', {
          onlyWhen: { kind: 'compare', operator: 'gt', left: { kind: 'iteration', field: 'index' }, right: { kind: 'literal', value: 0 } },
          execution: { conversation: { kind: 'from_step', producer: {
            blockId: 'judge-step', scope: { kind: 'previous_iteration', loopBlockId: 'rounds' },
          } } },
        })],
      }],
    });
    expect(result.issues).toEqual([]);
  });

  it('rejects statically impossible repetition bounds', () => {
    const zeroCount = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'each',
        repetition: { kind: 'count', count: { kind: 'literal', value: 0 } },
        body: [textStep('inner', 'x')],
      }],
    });
    expect(zeroCount.valid).toBe(true);
    expect(zeroCount.issues).toEqual([]);

    const notAList = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop',
        id: 'each',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: 'nope' },
          execution: 'sequential',
          failurePolicy: 'fail_stop',
        },
        body: [textStep('inner', 'x')],
      }],
    });
    expect(codesOf(notAList)).toContain('invalid_repetition');
  });

  it('accepts a depth-1200 document below the stored envelope boundary stack-safely', () => {
    let nested: Record<string, unknown> = textStep('leaf', 'finish');
    for (let depth = 1_199; depth >= 0; depth -= 1) {
      nested = {
        kind: 'if',
        id: `gate_${depth}`,
        when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [nested],
        otherwise: [],
      };
    }
    const input = {
      kind: 'happier.workflow',
      version: 1,
      definition: {
        version: 1,
        defaults: { agentTarget: CLAUDE_AGENT_TARGET },
        blocks: [nested],
      },
    };
    const json = JSON.stringify(input);
    const encodedBytes = new TextEncoder().encode(json).byteLength;
    expect(encodedBytes).toBeGreaterThan(0);
    expect(encodedBytes).toBeLessThan(512 * 1024);

    let result: ReturnType<typeof parseWorkflowDocumentJsonIngressV1> | undefined;
    expect(() => { result = parseWorkflowDocumentJsonIngressV1(json); }).not.toThrow();
    expect(result?.ok).toBe(true);
    if (result?.ok !== true) throw new Error(`expected depth-1200 document to normalize: ${JSON.stringify(result)}`);
    expect(result.document.definition.blocks).toHaveLength(1);
    let current: unknown = result.document.definition.blocks[0];
    for (let depth = 0; depth < 1_200; depth += 1) {
      expect((current as { kind: string; id: string }).kind).toBe('if');
      expect((current as { id: string }).id).toBe(`gate_${depth}`);
      const thenBlocks = (current as { then: unknown[] }).then;
      expect(thenBlocks).toHaveLength(1);
      current = thenBlocks[0];
    }
    expect((current as { kind: string; id: string }).kind).toBe('step');
    expect((current as { id: string }).id).toBe('leaf');
  });

  it('rejects an ordering comparison between incompatible literals', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', {
        onlyWhen: {
          kind: 'compare',
          operator: 'gt',
          left: { kind: 'literal', value: 'text' },
          right: { kind: 'literal', value: 3 },
        },
      })],
    });
    expect(codesOf(result)).toContain('invalid_condition');
  });

  it('allows text for text and untyped inputs and still opens a saved number comparison', () => {
    const definition = {
      version: 1,
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [{ name: 'measurement', valueType: 'number', required: false },
        { name: 'label', valueType: 'string', required: false },
        { name: 'details', valueType: 'json', required: false }],
      blocks: [textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'measurement' },
        right: { kind: 'literal', value: '-' },
      } })],
    };
    expect(WorkflowDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(codesOf(validateWorkflowDefinition(definition))).toContain('missing_required_input');
    for (const left of [{ kind: 'input', name: 'label' }, { kind: 'input', name: 'details', path: ['unknown'] }]) {
      const blocks = [textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator: 'eq', left, right: { kind: 'literal', value: '-' },
      } })];
      expect(validateWorkflowDefinition({ ...definition, blocks }).valid).toBe(true);
    }
  });

  it('leaves JSON and projected inputs untyped when authoring comparisons', () => {
    const source = textStep('source', 'Report', { result: { kind: 'json', schema: { type: 'object' } } });
    const check = (left: unknown, value: unknown, forAuthoring = true) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [
        { name: 'options', valueType: 'json', required: true },
        { name: 'label', valueType: 'string', required: true },
        { name: 'participants', valueType: 'json', inputType: { hostType: 'agentParticipant' }, multiple: true, required: true },
        { name: 'enabled', valueType: 'boolean', required: true },
      ],
      blocks: [source, textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator: 'eq', left, right: { kind: 'literal', value },
      } })],
    }, { forAuthoring });
    for (const left of [
      { kind: 'input', name: 'options' },
      { kind: 'input', name: 'options', path: ['unknown'] },
      { kind: 'input', name: 'label', path: ['unknown'] },
      { kind: 'input', name: 'participants' },
      { kind: 'input', name: 'participants', path: [0] },
      { kind: 'result', producer: { blockId: source.id }, path: ['unknown'] },
    ]) {
      expect(check(left, 5).issues).toEqual([]);
    }
    const enabled = { kind: 'input', name: 'enabled' };
    expect(check(enabled, true).issues).toEqual([]);
    expect(check(enabled, 'true', false).issues).toEqual([]);
    expect(codesOf(check(enabled, 'true'))).toContain('invalid_condition');
  });

  it.each([5, true])('flags a retained text comparison after changing the item list to %s', item => {
    const validate = (items: unknown[], value: unknown) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'loop', id: 'each',
        repetition: { kind: 'items', items: { kind: 'literal', value: items }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [textStep('work', 'Work', { onlyWhen: {
          kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value' }, right: { kind: 'literal', value },
        } })],
      }],
    });
    expect(validate([String(item)], String(item)).valid).toBe(true);
    expect(validate([item, String(item)], String(item)).valid).toBe(true);
    expect(validate([item], item).valid).toBe(true);
    expect(codesOf(validate([item], String(item)))).toContain('invalid_condition');
  });

  it.each([{ itemType: 'number', value: 5 }, { itemType: 'boolean', value: true }] as const)(
    'flags retained text for a $itemType selected from a declared list result',
    ({ itemType, value }) => {
      const source = textStep('source', 'Report', { result: buildWorkflowResultFieldsContract([
        { name: 'items', type: 'list', itemType, required: true },
      ]) });
      const items = { kind: 'result', producer: { blockId: source.id }, path: ['items'] };
      const condition = (left: unknown, operand: unknown) => ({
        kind: 'compare', operator: 'eq', left, right: { kind: 'literal', value: operand },
      });
      const validate = (blocks: unknown[]) => validateWorkflowDefinition({
        defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [source, ...blocks],
      });
      for (const index of [1, 'last']) {
        const left = { ...items, path: ['items', index] };
        expect(validate([textStep('work', 'Work', { onlyWhen: condition(left, value) })]).valid).toBe(true);
        expect(codesOf(validate([textStep('work', 'Work', { onlyWhen: condition(left, String(value)) })])))
          .toContain('invalid_condition');
      }
      const nested = (operand: unknown) => ({
        kind: 'loop', id: 'each',
        repetition: { kind: 'items', items, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [{
          kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
          body: [textStep('work', 'Work', { onlyWhen: condition({ kind: 'item', field: 'value' }, operand) })],
        }],
      });
      expect(validate([nested(value)]).valid).toBe(true);
      expect(codesOf(validate([nested(String(value))]))).toContain('invalid_condition');
    },
  );

  it('refuses text for a declared numeric Event operand but accepts it when the declaration is unavailable', () => {
    const event = { pluginId: 'example.measurements', localId: 'recorded' };
    const definition = {
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator: 'neq', left: { kind: 'trigger_event', event, path: ['count'] },
        right: { kind: 'literal', value: '.' },
      } })],
    };
    const validated = validateWorkflowDefinition(definition, {
      triggerEvents: [{ event, payloadSchema: { type: 'object', properties: { count: { type: 'integer' } } } }],
    });
    expect(codesOf(validated)).toContain('missing_required_input');
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
  });

  it('refuses a text literal for a numeric metric series period value', () => {
    const source = { kind: 'action', id: 'series',
      actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1), input: {} };
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [source, textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator: 'gt', left: { kind: 'result', producer: { blockId: 'series' },
          path: ['periods', 'last', 'value'] }, right: { kind: 'literal', value: '' },
      } })],
    });
    expect(codesOf(result)).toContain('missing_required_input');
  });

  it.each(['count', 'threshold'])('rejects a retained ordering when the %s input changes from number to text', changed => {
    const definition = {
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: ['count', 'threshold'].map(name => ({ name, valueType: 'number', required: true })),
      blocks: [{ kind: 'if', id: 'check', when: {
        kind: 'compare', operator: 'gt', left: { kind: 'input', name: 'count' }, right: { kind: 'input', name: 'threshold' },
      }, then: [textStep('work', 'Work')], otherwise: [] }],
    };
    expect(validateWorkflowDefinition(definition, { forAuthoring: true }).issues).toEqual([]);
    const revised = { ...definition, inputs: definition.inputs.map(input =>
      input.name === changed ? { ...input, valueType: 'string' } : input) };
    expect(validateWorkflowDefinition(revised, { forAuthoring: false }).issues).toEqual([]);
    expect(validateWorkflowDefinition(revised, { forAuthoring: true }).issues).toEqual([
      expect.objectContaining({ code: 'invalid_condition', blockId: 'check', path: '/blocks/0/when' }),
    ]);
  });

  it.each(['gt', 'eq', 'neq'])('validates a declared text step result against an input with %s', operator => {
    const source = textStep('source', 'Report', { result: buildWorkflowResultFieldsContract([
      { name: 'date', type: 'text', required: true },
    ]) });
    const check = (valueType: string) => validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [{ name: 'date', valueType, required: true }],
      blocks: [source, textStep('work', 'Work', { onlyWhen: {
        kind: 'compare', operator, left: { kind: 'result', producer: { blockId: source.id }, path: ['date'] },
        right: { kind: 'input', name: 'date' },
      } })],
    }, { forAuthoring: true });
    expect(check('string').issues).toEqual([]);
    expect(check('json').issues).toEqual([]);
    expect(codesOf(check('number'))).toEqual(operator === 'gt' ? ['invalid_condition'] : []);
  });

  it('accepts an ordering comparison between homogeneous string literals', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', {
        onlyWhen: {
          kind: 'compare',
          operator: 'lt',
          left: { kind: 'literal', value: 'apple' },
          right: { kind: 'literal', value: 'banana' },
        },
      })],
    });
    expect(result.valid).toBe(true);
    expect(codesOf(result)).not.toContain('invalid_condition');
  });
});

describe('workflow declared inputs', () => {
  it('rejects a required input that also declares a default', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [{ name: 'topic', valueType: 'string', required: true, default: 'x' }],
      blocks: ['Analyze'],
    });
    expect(result.valid).toBe(false);
  });

  it('rejects a default whose type does not match the declared value type', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [{ name: 'count', valueType: 'number', required: false, default: 'ten' }],
      blocks: ['Analyze'],
    });
    expect(codesOf(result)).toContain('invalid_input');
  });

  it('preserves declaration order through normalization', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      inputs: [
        { name: 'zulu', valueType: 'string', required: true },
        { name: 'alpha', valueType: 'boolean', required: false, default: false },
      ],
      blocks: ['Analyze'],
    });
    expect((result.normalizedDefinition?.inputs ?? []).map((input) => input.name)).toEqual(['zulu', 'alpha']);
  });
});

describe('workflow authoring selection round trip', () => {
  it('rejects malformed and unknown-field MCP selections in executable definitions', () => {
    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({
      capabilitySelection: { mcp: 'managed' },
    }).success).toBe(false);
    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({
      capabilitySelection: { mcp: [] },
    }).success).toBe(false);
    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: true,
        forceIncludeServerIds: [],
        forceExcludeServerIds: [],
        unexpectedPolicy: true,
      } },
    }).success).toBe(false);
  });

  it('round-trips the exact authored MCP selection policy', () => {
    for (const selection of [
      {
        v: 1 as const,
        managedServersEnabled: true,
        forceIncludeServerIds: ['project-tools'],
        forceExcludeServerIds: ['global-tools'],
      },
      {
        v: 1 as const,
        managedServersEnabled: false,
        forceIncludeServerIds: ['explicit-tools'],
        forceExcludeServerIds: ['managed-tools'],
      },
    ]) {
      expect(WorkflowSessionAuthoringSelectionSchema.parse({
        capabilitySelection: { mcp: selection },
      })).toEqual({ capabilitySelection: { mcp: selection } });
    }
  });

  it('distinguishes omission, explicit null and an override equal to the default', () => {
    const parsed = WorkflowSessionAuthoringSelectionSchema.parse({
      permissionMode: null,
      profileId: 'reviewer',
    });
    expect(Object.hasOwn(parsed, 'permissionMode')).toBe(true);
    expect(parsed.permissionMode).toBeNull();
    expect(Object.hasOwn(parsed, 'modelSelection')).toBe(false);
    expect(Object.hasOwn(parsed, 'agentTarget')).toBe(false);

    const equalOverride = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET, permissionMode: 'default' },
      blocks: [textStep('a', 'x', { execution: { permissionMode: 'default' } })],
    });
    expect(equalOverride.issues).toEqual([]);
    const step = equalOverride.normalizedDefinition?.blocks[0] as { execution?: Record<string, unknown> };
    expect(step.execution).toEqual({ permissionMode: 'default' });
  });

  it('round-trips the full canonical selection without collapsing structured values', () => {
    const execution = {
      agentTarget: CLAUDE_AGENT_TARGET,
      modelSelection: {
        v: 1 as const,
        ref: {
          agentTargetKey: 'agent:happier.agent.claude/claude',
          providerConnectionId: 'provider-1',
          modelId: 'claude-opus',
        },
        updatedAt: 41,
      },
      profileId: 'reviewer',
      permissionMode: 'read_only',
      acpSessionModeId: 'plan',
      sessionConfigOptionOverrides: {
        v: 1 as const,
        updatedAt: 43,
        overrides: {
          reasoning: { value: 'high', updatedAt: 42 },
        },
      },
      transcriptStorage: 'direct' as const,
      capabilitySelection: { mcp: { v: 1 as const, managedServersEnabled: false, forceIncludeServerIds: ['a'], forceExcludeServerIds: [] } },
      connectedServices: {
        v: 1 as const,
        bindingsByServiceId: {
          'happier.test.connected/service': { source: 'native' as const },
        },
      },
      terminal: { mode: 'tmux' as const, tmux: { sessionName: 'review', isolated: true } },
      windowsRemoteSessionLaunchMode: 'windows_terminal' as const,
      windowsRemoteSessionConsole: 'hidden' as const,
      windowsTerminalWindowName: 'review',
      runtimeDescriptorV1: null,
      conversation: { kind: 'from_step' as const, producer: { blockId: 'analyze', scope: { kind: 'current' as const } } },
      workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } },
    };
    const definition = {
      version: 1,
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('analyze', 'a'), textStep('implement', 'b', { execution })],
    };

    const result = validateWorkflowDefinition(definition);
    expect(result.issues).toEqual([]);
    const roundTripped = WorkflowDefinitionSchema.parse(
      JSON.parse(JSON.stringify(result.normalizedDefinition)),
    );
    expect((roundTripped.blocks[1] as { execution?: unknown }).execution).toEqual({
      ...execution,
      connectedServices: {
        ...execution.connectedServices,
        v: 2,
      },
    });
  });

  it('preserves inherited Session cwd and rejects only explicit worktree forks before Run admission', () => {
    const existingSession = { kind: 'existing_session' as const, sessionId: 'session-1', machineId: 'machine-1' };
    const newWorktree = { kind: 'new_worktree' as const, source: { kind: 'original' as const } };

    const inherited = validateWorkflowDefinition({
      version: 1,
      defaults: { agentTarget: CLAUDE_AGENT_TARGET, conversation: existingSession, workspace: newWorktree },
      blocks: [textStep('work', 'work')],
    });
    expect(inherited.valid).toBe(true);

    for (const definition of [
      {
        version: 1,
        defaults: { agentTarget: CLAUDE_AGENT_TARGET },
        blocks: [textStep('work', 'work', { execution: { conversation: existingSession, workspace: newWorktree } })],
      },
      {
        version: 1,
        defaults: { agentTarget: CLAUDE_AGENT_TARGET, conversation: existingSession, workspace: newWorktree },
        blocks: [textStep('work', 'work', { execution: { workspace: newWorktree } })],
      },
      {
        version: 1,
        defaults: { agentTarget: CLAUDE_AGENT_TARGET },
        blocks: [textStep('work', 'work', { execution: { conversation: { kind: 'origin_session' }, workspace: newWorktree } })],
      },
    ]) {
      const result = validateWorkflowDefinition(definition);
      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(expect.objectContaining({
        code: 'conversation_workspace_mismatch',
        path: '/blocks/0/execution/workspace',
        blockId: 'work',
      }));
    }
  });

  it('preserves canonical Connected Service binding choices without admitting credential material', () => {
    const qualifiedServiceId = 'happier.test.connected/service';
    const bindings = {
      v: 1 as const,
      bindingsByServiceId: {
        [qualifiedServiceId]: { source: 'native' as const },
        'happier.test.connected/profile': {
          source: 'connected' as const,
          selection: 'profile' as const,
          profileId: 'reviewer:primary',
        },
        'happier.test.connected/group': {
          source: 'connected' as const,
          selection: 'group' as const,
          groupId: 'reviewers.primary',
          profileId: 'reviewer:fallback',
        },
      },
    };
    const accepted = WorkflowSessionAuthoringSelectionSchema.parse({ connectedServices: bindings });
    expect(accepted.connectedServices).toEqual({ ...bindings, v: 2 });

    expect(WorkflowSessionAuthoringSelectionSchema.safeParse({
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          [qualifiedServiceId]: {
            source: 'connected',
            profileId: 'reviewer:primary',
            credential: 'must-not-enter-portable-definition-json',
          },
        },
      },
    }).success).toBe(false);
  });

  it('scopes launch environment to new Sessions and rejects Machine placement while accepting per-leaf execution classes', () => {
    // Session spawn vocabulary (owner 2026-11-15): environment reaches only a launch it can configure.
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { execution: { environmentVariables: { TOKEN: 'secret' } } })],
    });
    expect(codesOf(result)).toContain('target_unavailable');
    expect(validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { execution: { conversation: { kind: 'fresh' }, environmentVariables: { TOKEN: 'secret' } } })],
    }).valid).toBe(true);

    const machine = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET, executionTarget: { kind: 'machine', machineId: 'm1' } },
      blocks: ['Analyze'],
    });
    expect(codesOf(machine)).toContain('invalid_input');

    const runtimeKind = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [textStep('a', 'x', { execution: { executionTarget: { kind: 'detached_run' } } })],
    });
    expect(runtimeKind.valid).toBe(true);
  });

  it.each([
    { kind: 'action', actionId: 'notifications.notify_me', input: {} },
    { kind: 'workflow', workflowRef: 'builtin:child', input: {} },
    { kind: 'wait', document: { text: 'Choose', references: [], attachments: [] } },
  ])('refuses explicit Agent-only launch selection on a $kind leaf', (leaf) => {
    for (const execution of [
      { environmentVariables: { TOKEN: 'value' } },
      { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } },
      { title: 'Nightly review' },
      { secretReferenceOverlay: { v: 1, bindings: { TOKEN: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } } },
    ]) {
      const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET },
        blocks: [{ ...leaf, id: 'non-agent', execution }],
      });
      expect(result.valid).toBe(false);
      expect(codesOf(result)).toContain('invalid_input');
    }
  });

  it('imports and saves ordinary attachment data in JSON defaults and Action inputs', () => {
    const payload = { attachments: [{ content: 'Release notes' }] };
    const source = {
      kind: 'happier.workflow', version: 1,
      definition: { version: 1, inputs: [{ name: 'release', valueType: 'json', required: false, default: payload }], defaults: {}, blocks: [
        { kind: 'action', id: 'publish', actionId: 'publisher.release.publish',
          input: { release: { kind: 'literal', value: payload } } },
      ] },
    };
    const imported = parseWorkflowDocumentJsonIngressV1(JSON.stringify(source));
    if (!imported.ok) throw new Error(JSON.stringify(imported));
    expect(imported.document.definition).toMatchObject(source.definition);
    expect(JSON.parse(serializeWorkflowDocumentJsonV1(imported.document))).toMatchObject(source);
  });

  it('blocks a staged-media attachment with the exact repairable reason', () => {
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'step',
        id: 'a',
        document: {
          text: 'look at this',
          references: [],
          attachments: [{
            v: 1,
            instanceId: 'attachment-1',
            attachment: { pluginId: 'happier.media', localId: 'image' },
            key: 'image-1',
            value: { url: 'staged' },
            presentation: { label: 'Screenshot', typeLabel: 'Image' },
            content: { kind: 'stagedMedia', transferId: 'transfer-1' },
          }],
        },
      }],
    });
    expect(result.valid).toBe(false);
    expect(codesOf(result)).toEqual(['unsupported_persisted_attachment']);
    expect(result.issues[0]?.path).toContain('/attachments/0/content');
  });

  it('preserves canonical composer references and contentless attachments', () => {
    const attachment = {
      v: 1,
      instanceId: 'attachment-1',
      attachment: { pluginId: 'happier.media', localId: 'image' },
      key: 'image-1',
      value: { mediaId: 'media-1' },
      presentation: { label: 'Screenshot', typeLabel: 'Image' },
    };
    const reference = { kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts' };
    const result = validateWorkflowDefinition({
      defaults: { agentTarget: CLAUDE_AGENT_TARGET },
      blocks: [{
        kind: 'step',
        id: 'a',
        document: { text: 'look at @src/index.ts', references: [reference], attachments: [attachment] },
      }],
    });
    expect(result.issues).toEqual([]);
    const document = (result.normalizedDefinition?.blocks[0] as { document: { references: unknown[]; attachments: unknown[] } }).document;
    expect(document.references).toEqual([reference]);
    expect(document.attachments).toEqual([attachment]);
  });
});

describe('workflow validation result contract', () => {
  it('returns the normalized definition even when target diagnostics are unavailable', () => {
    const result = validateWorkflowDefinition(
      { defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: ['Analyze'] },
      { targetValidation: 'unavailable' },
    );
    expect(result.targetValidation).toBe('unavailable');
    expect(result.normalizedDefinition).toBeDefined();
    expect(result.valid).toBe(true);
  });

  it('surfaces caller-supplied target issues without withholding the definition', () => {
    const result = validateWorkflowDefinition(
      { defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: ['Analyze'] },
      {
        targetValidation: 'checked',
        targetIssues: [{
          code: 'target_unavailable',
          path: '/defaults/agentTarget',
          message: 'That Agent is not installed on the selected machine.',
          severity: 'error',
        }],
      },
    );
    expect(result.valid).toBe(false);
    expect(result.normalizedDefinition).toBeDefined();
  });

  it('does not reject a large valid definition by an invented quota', () => {
    const blocks = Array.from({ length: 500 }, (_, index) => `Review file number ${index}`);
    const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks });
    expect(result.valid).toBe(true);
    expect(result.normalizedDefinition?.blocks).toHaveLength(500);
  });

  it('rejects an empty root block list because an automation with no action is not a workflow', () => {
    const result = validateWorkflowDefinition({ defaults: { agentTarget: CLAUDE_AGENT_TARGET }, blocks: [] });
    expect(result.valid).toBe(false);
  });

  it('normalizes the ingress dialect through one entry point', () => {
    const outcome = normalizeWorkflowIngress(
      { blocks: ['Analyze'] },
      { agentTarget: CLAUDE_AGENT_TARGET },
    );
    expect(outcome.kind).toBe('parsed');
  });

  describe('portable runtime selection', () => {
    const portableCodex = { v: 1, agentId: 'codex', agent: { backendMode: 'acp' } };

    it('keeps portable Agent runtime intent in an authored selection', () => {
      for (const portable of [
        portableCodex,
        { v: 1, agentId: 'opencode', agent: { backendMode: 'server' } },
        {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            home: 'connectedService',
            connectedServiceId: 'service-1',
            connectedServiceProfileId: 'profile-1',
            connectedServiceGroupId: 'group-1',
          },
        },
      ]) {
        const parsed = WorkflowSessionAuthoringSelectionSchema.safeParse({ runtimeDescriptorV1: portable });
        expect(parsed.success, JSON.stringify(portable)).toBe(true);
        if (parsed.success) expect(parsed.data.runtimeDescriptorV1).toEqual(portable);
      }
      expect(WorkflowSessionAuthoringSelectionSchema.safeParse({ runtimeDescriptorV1: null }).success).toBe(true);
    });

    it('rejects runtime identity, host reachability, credentials and unknown descriptor fields', () => {
      const nonportable: ReadonlyArray<readonly [string, unknown]> = [
        ['codex provider session', { v: 1, agentId: 'codex', agent: { backendMode: 'acp', providerSessionId: 'conversation-1' } }],
        ['codex home path', { v: 1, agentId: 'codex', agent: { backendMode: 'acp', homePath: '/Users/alice/.codex' } }],
        ['opencode server url', { v: 1, agentId: 'opencode', agent: { backendMode: 'server', serverBaseUrl: 'http://127.0.0.1:4096' } }],
        ['opencode provider session', { v: 1, agentId: 'opencode', agent: { backendMode: 'server', providerSessionId: 'conversation-1' } }],
        ['agent extra runtime handle', {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'acp',
            agentExtra: {
              owner: 'codex',
              schemaId: 'codex.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: { providerSessionId: 'conversation-1', homePath: '/Users/alice/.codex' },
            },
          },
        }],
        ['environment bag', { v: 1, agentId: 'codex', agent: { backendMode: 'acp', environmentVariables: { TOKEN: 'secret' } } }],
        ['password field', { v: 1, agentId: 'codex', agent: { backendMode: 'acp', password: 'secret' } }],
        ['unknown nested field', { v: 1, agentId: 'codex', agent: { backendMode: 'acp', unexpected: { nested: true } } }],
        ['unknown envelope field', { v: 1, agentId: 'codex', agent: { backendMode: 'acp' }, machineHomePath: '/Users/alice' }],
      ];
      for (const [label, descriptor] of nonportable) {
        expect(
          WorkflowSessionAuthoringSelectionSchema.safeParse({ runtimeDescriptorV1: descriptor }).success,
          label,
        ).toBe(false);
      }
    });

    it('round-trips a portable selection through the canonical document without disclosing runtime identity', () => {
      const definition = WorkflowDefinitionSchema.parse(validateWorkflowDefinition({
        defaults: { agentTarget: CLAUDE_AGENT_TARGET, runtimeDescriptorV1: portableCodex },
        blocks: ['Analyze'],
      }).normalizedDefinition);
      const json = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition });
      expect(json).not.toContain('providerSessionId');
      expect(json).not.toContain('homePath');
      expect(parseWorkflowDocumentJsonV1(json).definition.defaults.runtimeDescriptorV1).toEqual(portableCodex);
    });

    it('refuses to parse an imported document whose descriptor carries nonportable runtime identity', () => {
      const definition = WorkflowDefinitionSchema.parse(validateWorkflowDefinition({
        defaults: { agentTarget: CLAUDE_AGENT_TARGET, runtimeDescriptorV1: portableCodex },
        blocks: ['Analyze'],
      }).normalizedDefinition);
      const tampered = JSON.parse(serializeWorkflowDocumentJsonV1({
        kind: 'happier.workflow', version: 1, definition,
      })) as { definition: { defaults: { runtimeDescriptorV1: Record<string, unknown> } } };
      tampered.definition.defaults.runtimeDescriptorV1 = {
        v: 1, agentId: 'codex', agent: { backendMode: 'acp', providerSessionId: 'conversation-1' },
      };
      expect(() => parseWorkflowDocumentJsonV1(JSON.stringify(tampered)))
        .toThrowError(expect.objectContaining({ code: 'workflow_document_invalid' }));
    });

    it('reports the exact validation path for a nonportable authored descriptor', () => {
      const result = validateWorkflowDefinition({
        defaults: {
          agentTarget: CLAUDE_AGENT_TARGET,
          runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'acp', homePath: '/Users/alice/.codex' } },
        },
        blocks: ['Analyze'],
      });
      expect(result.valid).toBe(false);
      expect(result.issues.some((entry) => entry.path.startsWith('/defaults/runtimeDescriptorV1'))).toBe(true);
    });
  });
});


it('keeps Workflow Wait links within supported stored resource intents', () => {
  const links = [
    { label: 'Review', intent: { kind: 'artifact', artifactId: 'review-work' } },
    { label: 'Preview', intent: { kind: 'external_url', url: 'https://preview.example.test/' } },
    { label: 'Pull request', intent: { kind: 'pullRequest', url: 'https://forge.example.test/repo/pull/1' } },
    { label: 'Changes', intent: { kind: 'workspace_source_control', workspaceId: 'checkout', machineId: 'desk' } },
  ];
  const wait = { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] }, links };
  expect(WorkflowWaitLeafV1Schema.parse(wait)).toMatchObject(wait);
  expect(WorkflowWaitMetadataV1Schema.parse({ links })).toEqual({ links });
  console.info('RAW_WAIT_EXISTING_CONTROLS=4 authored+metadata');
  const unsupportedLinks = [{ label: 'Source', intent: { kind: 'workspace_file',
    workspaceId: 'checkout', machineId: 'desk', path: '.happier/designs/pricing/work.json', viewer: 'text' } }];
  expect(WorkflowWaitLeafV1Schema.safeParse({ ...wait, links: unsupportedLinks }).success).toBe(false);
  expect(WorkflowWaitMetadataV1Schema.safeParse({ links: unsupportedLinks }).success).toBe(false);
});
