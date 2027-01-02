import { describe, expect, it } from 'vitest';

import type { WorkflowStep } from './workflowV1.js';
import { formatWorkflowStepSessionTitle, listWorkflowBlockOrdinalsV1, readWorkflowSetupInstallPackagesV1,
  readWorkflowStepSessionTitleOrdinalV1, workflowBlockOrdinalV1,
  workflowDefinitionDisplayTitleV1, workflowStepPromptLabel } from './workflowStepLabel.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import type { WorkflowBlock } from './workflowV1.js';
import { createDeepWorkflowDefinition } from './workflowDefinition.testkit.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { walkWorkflowBlocks } from './workflowV1.js';
import { buildReviewStepsWorkflowV1 } from './builtins/reviewAndConverge.js';
import { ReviewStartInputSchema } from '../reviews/reviewStart.js';
import { formatInlineReferenceTokenV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '../runtime/input/mentionRefV1.js';

const step: WorkflowStep = {
  kind: 'step', id: 'work', document: { text: '', references: [], attachments: [] },
  input: [], result: { kind: 'text' },
};

describe('workflow step label', () => {
  it.each([
    { first: { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
      input: { message: { kind: 'literal', value: 'Done' } } }, title: 'Do an action' },
    { first: { ...step, inputMode: 'none' }, title: 'Agent step' },
  ])('keeps a valid unnamed first $first.kind as the Run title instead of a later named step (FIN F9)', ({ first, title }) => {
    const result = validateWorkflowDefinition({ defaults: { agentTarget: {
      kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    }, conversation: { kind: 'fresh' } }, blocks: [first,
      { ...step, id: 'inspect', name: 'Inspect the release', document: { ...step.document, text: 'Inspect the release' } },
    ] });
    expect(result.valid).toBe(true);
    if (!result.normalizedDefinition) throw new Error('valid_definition_required');
    expect(workflowDefinitionDisplayTitleV1(result.normalizedDefinition.blocks.slice(0, 1))).toBe(title);
    expect(workflowDefinitionDisplayTitleV1(result.normalizedDefinition.blocks)).toBe(`${title} and 1 more`);
  });
  it('names an unnamed Run after its first executable step and remaining authored steps', () => {
    const named = { ...step, name: 'Inspect the release' };
    const rest = { ...step, id: 'publish', name: 'Publish the summary' };
    const grouped: WorkflowBlock[] = [{ kind: 'parallel', id: 'lanes', name: 'Side by side', failurePolicy: 'collect_outcomes',
      branches: [{ id: 'left', blocks: [named] }, { id: 'right', blocks: [rest] }] }];
    expect(workflowDefinitionDisplayTitleV1([named])).toBe('Inspect the release');
    expect(workflowDefinitionDisplayTitleV1(grouped)).toBe('Inspect the release and 1 more');
    expect(workflowDefinitionDisplayTitleV1([{ kind: 'loop', id: 'repeat', body: [named],
      repetition: { kind: 'evaluate', maxIterations: 2, history: 'none',
        evaluator: { ...rest, result: { kind: 'decision', decisions: ['continue', 'done'] } } },
    }])).toBe('Publish the summary and 1 more');
  });
  it('numbers deep valid bodies without consuming the JavaScript call stack', () => {
    const definition = createDeepWorkflowDefinition(12_000);
    expect([...listWorkflowBlockOrdinalsV1(definition.blocks)]).toEqual([['leaf', '1']]);
    expect(workflowBlockOrdinalV1(definition.blocks, 'leaf')).toBe('1');
  });

  it('numbers the loop body before its evaluator and then before otherwise', () => {
    const leaf = (id: string): WorkflowStep => ({ ...step, id });
    const blocks: WorkflowBlock[] = [{ kind: 'loop', id: 'loop', body: [
      { kind: 'if', id: 'choice', when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [leaf('yes')], otherwise: [leaf('no')] },
    ], repetition: { kind: 'evaluate', maxIterations: 2, history: 'none',
      evaluator: { ...leaf('judge'), result: { kind: 'decision', decisions: ['continue', 'done'] } },
    } }, leaf('after')];
    expect([...listWorkflowBlockOrdinalsV1(blocks)]).toEqual([['yes', '1'], ['no', '2'], ['judge', '3'], ['after', '4']]);
  });
  it('numbers a Code and a Finish step like any other leaf', () => {
    const blocks: WorkflowBlock[] = [
      { kind: 'code', id: 'read', code: 'return 1;', input: [] },
      { kind: 'if', id: 'choice', when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [{ ...step, id: 'work' }], otherwise: [{ kind: 'finish', id: 'done', outcome: 'no_work' }] },
    ];
    expect([...listWorkflowBlockOrdinalsV1(blocks)]).toEqual([['read', '1'], ['work', '2'], ['done', '3']]);
  });

  it('keeps the prompt fallback separate from the full authored Session name', () => {
    const name = 'Implement '.repeat(12).trim();
    const named = { ...step, name, document: { ...step.document, text: `\n ${'A'.repeat(61)}\nDetails` } };
    const label = `${'A'.repeat(60)}…`;
    expect(workflowStepPromptLabel(named)).toBe(label);
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: '3' })).toBe(`3 · ${name}`);
  });

  it('names an unnamed step by the words of its Markdown, a link without its address, before shortening', () => {
    const label = (text: string) => workflowStepPromptLabel({ document: { ...step.document, text } });
    expect(label('Read the [Ninth look Team continuity note](https://home.test/artifacts/0f8fad5b-d9cd-469f-a165-70867728950e) first.'))
      .toBe('Read the Ninth look Team continuity note first.');
    expect(label('## Check the **release** `a|b`\nDetails')).toBe('Check the release a|b');
    expect(label('---\nDetails')).toBeNull();
  });

  it('keeps the characters of a mention that look like Markdown', () => {
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.file, 'pkg/__init__.py');
    const token = '@pkg/__init__.py';
    expect(workflowStepPromptLabel({ document: { ...step.document, text: `Update ${token} now`,
      references: [{ kind: MENTION_KIND_V1.file, ref, token, label: '__init__.py' }] } })).toBe('Update __init__.py now');
  });

  it('uses the placed chip labels before shortening an unnamed prompt for a Run', () => {
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const token = formatInlineReferenceTokenV1({ label: 'Previous draft', ref });
    const label = 'Review the revised release notes and compare them with the approved plan';
    const unnamed: WorkflowStep = { ...step, document: {
      ...step.document,
      text: `\r\n Check ${token} and report findings\r\nUse the checklist`,
      references: [{ kind: MENTION_KIND_V1.workflowInput, ref, token, label }],
    }, input: [{ kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: [] }] };
    const title = `${`Check ${label} and report findings`.slice(0, 60)}…`;
    expect(workflowStepPromptLabel(unnamed)).toBe(title);
    expect(workflowDefinitionDisplayTitleV1([unnamed])).toBe(title);
  });

  it('names an unnamed step Session from its prompt and ordinal instead of the project folder (FIN M3)', () => {
    const unnamed = { ...step, document: { ...step.document, text: '\n Inspect the parser\nKeep the details' } };
    expect(formatWorkflowStepSessionTitle({ step: unnamed, stepOrdinal: '1' })).toBe('1 · Inspect the parser');
    expect(formatWorkflowStepSessionTitle({ step: unnamed, stepOrdinal: '1', item: { value: 'alpha', position: 1 } }))
      .toBe('1 · Inspect the parser · alpha');
    expect(formatWorkflowStepSessionTitle({ step, stepOrdinal: '1' })).toBeNull();
    expect(readWorkflowStepSessionTitleOrdinalV1(formatWorkflowStepSessionTitle({ step: unnamed, stepOrdinal: '12', item: { value: 'alpha', position: 1 } }))).toBe(12);
    expect(readWorkflowStepSessionTitleOrdinalV1('Inspect the parser')).toBeNull();
  });

  it('titles a reviewer Session after what it reviews, not after the step that started it', () => {
    const { definition } = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ cwd: '/repo', instructions: 'Review it.',
      reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'reviewer' } }] }),
    { reviewId: 'review', roundOrdinal: 1 }, undefined, undefined, undefined, 'Fix totals · acme/reviews #1');
    const reviewer = [...walkWorkflowBlocks(definition.blocks, 'execution')].find(block => block.kind === 'step');
    if (reviewer?.kind !== 'step') throw new Error('reviewer_step_required');
    expect(formatWorkflowStepSessionTitle({ step: reviewer, stepOrdinal: '2' })).toBe('Review: Fix totals · acme/reviews #1');
  });

  it('names tester Sessions without the number of a step nobody chose, and keeps several apart', () => {
    const titles = (testers: readonly string[]) => {
      const { definition } = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ cwd: '/repo', instructions: 'Try it.', reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'one' } }], steps: [{ kind: 'try',
        reviewers: testers.map(sessionId => ({ kind: 'session', session: { serverId: 'home', sessionId } })), instructions: 'Try it.',
        tryIt: { app: { url: 'http://localhost:5173/' }, targets: [{ targetId: 'laptop', kind: 'browser' }] } }] }),
      { reviewId: 'review', roundOrdinal: 1 });
      return [...walkWorkflowBlocks(definition.blocks, 'execution')].flatMap(block => block.kind === 'step'
        ? [formatWorkflowStepSessionTitle({ step: block, stepOrdinal: workflowBlockOrdinalV1(definition.blocks, block.id)! })] : []);
    };
    expect(titles(['one'])).toEqual(['Try the app']);
    expect(titles(['one', 'two'])).toEqual(['Try the app · 1', 'Try the app · 2']);
  });

  it('labels per-item Sessions from scalar values or the canonical occurrence position', () => {
    const named = { ...step, name: 'Inspect' };
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: '1', item: { value: '  parser.ts  ', position: 4 } })).toBe('1 · Inspect · parser.ts');
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: '1', item: { value: 42, position: 4 } })).toBe('1 · Inspect · 42');
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: '1', item: { value: { name: 'Not an occurrence label' }, position: 4 } })).toBe('1 · Inspect · 4');
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: '1', item: { value: ' ', position: 4 } })).toBe('1 · Inspect · 4');
    expect(formatWorkflowStepSessionTitle({ step, stepOrdinal: '1', item: { value: 'parser.ts', position: 4 } })).toBeNull();
  });

  it('numbers leaves continuously in authored execution order and leaves containers unnumbered (lab E1)', () => {
    const leaf = (id: string): WorkflowBlock => ({ kind: 'step', id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
    const blocks: WorkflowBlock[] = [
      leaf('gather'),
      { kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes', branches: [
        { id: 'changelog', blocks: [leaf('write')] },
        { id: 'issues', blocks: [{ kind: 'loop', id: 'each', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [
          leaf('check'),
          { kind: 'if', id: 'failed', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [leaf('reopen')], otherwise: [] },
        ] }] },
        { id: 'tests', blocks: [leaf('test')] },
      ] },
      { kind: 'workflow', id: 'review', workflowRef: 'builtin:review-and-converge', input: {} },
      leaf('publish'),
      { kind: 'action', id: 'announce', actionId: 'notifications.notify_me', input: {} },
    ];
    expect(Object.fromEntries(listWorkflowBlockOrdinalsV1(blocks))).toEqual({
      gather: '1', write: '2', check: '3', reopen: '4', test: '5', review: '6', publish: '7', announce: '8',
    });
    for (const container of ['lanes', 'each', 'failed']) expect(workflowBlockOrdinalV1(blocks, container)).toBeNull();
    // A step Session's title carries exactly the number its heading and map node show.
    const named = { ...(leaf('reopen') as Extract<WorkflowBlock, { kind: 'step' }>), name: 'Reopen with notes' };
    expect(formatWorkflowStepSessionTitle({ step: named, stepOrdinal: workflowBlockOrdinalV1(blocks, 'reopen')! })).toBe('4 · Reopen with notes');
  });
});

describe('Machine setup install naming', () => {
  // The frozen Setup leaf a Bot template software install starts, as its reviewed Plan carries it.
  function setupLeaf(steps: readonly unknown[], nativeFacts: readonly unknown[] = []): WorkflowBlock {
    const target = { homeId: 'home', machineId: 'machine', sources: [{ kind: 'direct', setup: { items: [] } }], desiredRevision: 1,
      recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: { v: 1, basis: { kind: 'setup', machineId: 'machine', desiredRevision: 1 },
        steps, nativeFacts, planDigest: 'digest' } }], exclusions: [] };
    return { kind: 'action', id: 'setup-0', actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, input: {
      homeId: { kind: 'literal', value: 'home' }, machineId: { kind: 'literal', value: 'machine' },
      targets: { kind: 'literal', value: [target] as never },
    } } as WorkflowBlock;
  }
  const pkg = (packages: readonly Readonly<{ name: string; version?: string }>[], state = 'present') =>
    ({ id: 'package-apt', kind: 'package', manager: 'apt', state, packages });

  it('names an unnamed Setup Run after the software it installs', () => {
    expect(workflowDefinitionDisplayTitleV1([setupLeaf([pkg([{ name: 'sl' }])])])).toBe('Install sl');
    expect(workflowDefinitionDisplayTitleV1([setupLeaf([pkg([{ name: 'ripgrep', version: '14.1' }, { name: 'jq' }])])]))
      .toBe('Install 2 packages');
    expect(readWorkflowSetupInstallPackagesV1(setupLeaf([pkg([{ name: 'sl' }])]))).toEqual({ requested: ['sl'], installs: ['sl'] });
  });

  it('keeps package install names specific and uses the ordinary Action title for other Setup changes', () => {
    // A package already there is still what the Run is for, but not something it installs.
    expect(readWorkflowSetupInstallPackagesV1(setupLeaf([pkg([{ name: 'sl' }]), pkg([{ name: 'jq' }])],
      [{ stepId: 'a', status: 'satisfied' }, { stepId: 'b', status: 'drifted' }]))).toEqual({ requested: ['sl', 'jq'], installs: ['jq'] });
    expect(workflowDefinitionDisplayTitleV1([setupLeaf([pkg([{ name: 'hello' }])], [{ stepId: 'a', status: 'satisfied' }])]))
      .toBe('Install hello');
    // Removals and other kinds of change keep the ordinary wording.
    expect(readWorkflowSetupInstallPackagesV1(setupLeaf([pkg([{ name: 'sl' }], 'absent')]))).toBeNull();
    expect(readWorkflowSetupInstallPackagesV1(setupLeaf([pkg([{ name: 'sl' }]), { id: 'f', kind: 'file', path: '/etc/x' }]))).toBeNull();
    expect(workflowDefinitionDisplayTitleV1([setupLeaf([{ id: 'f', kind: 'file', path: '/etc/x' }])])).toBe('Do an action');
  });
});
