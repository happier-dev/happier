import { describe, expect, it, vi } from 'vitest';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  validateWorkflowEditorDraft,
  workflowIssuesForBlock,
} from '@/sync/domains/workflows/workflowAuthoring';
import {
  insertWorkflowActionFieldValue,
  listWorkflowActionFieldTextParts,
  readWorkflowActionFieldText,
  writeWorkflowActionFieldText,
} from './workflowActionTextField';
import { collectWorkflowFieldIssueTexts, formatWorkflowIssueText } from './workflowIssueText';
import { t } from '@/text';
import { createWorkflowPromptSuggestions } from './workflowPromptSuggestions';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

const analysis: WorkflowStep = {
  kind: 'step',
  id: 'analyze',
  name: 'Analysis',
  document: { text: 'Analyze', references: [], attachments: [] },
  input: [],
  result: { kind: 'text' },
};
const result = {
  kind: 'result' as const,
  producer: { blockId: 'analyze', scope: { kind: 'current' as const } },
  path: [],
};
const tokenFor = (label: string, index: number) =>
  formatInlineReferenceTokenV1({ label, ref: `workflowInput:${index}` });
const labelFor = () => 'Analysis result';
/** Reads an input that is still declared before the one that was removed. */
const GONE_IN_ALL = { kind: 'all', conditions: ['childText', 'kept'].map((name) => ({
  kind: 'compare', operator: 'eq', left: { kind: 'input', name }, right: { kind: 'literal', value: 'blue' } })) };

it('asks for a step when the workflow has none yet', () => {
  const draft = { ...createWorkflowEditorDraft({ draftId: 'no-step' }), blocks: [] };
  expect(validateWorkflowEditorDraft(draft).issues.map((issue) => formatWorkflowIssueText(issue, draft))).toEqual([t('workflows.editor.stepsRequired')]);
});

describe('Action text field seam', () => {
  it('reads a field as editable text only when it holds text, and writes edits back as the narrowest binding', () => {
    expect(readWorkflowActionFieldText(undefined, labelFor)).toEqual({
      kind: 'text',
      document: { text: '', references: [] },
      input: [],
    });
    expect(
      readWorkflowActionFieldText(
        { kind: 'literal', value: 'Ship it' },
        labelFor,
      )?.document.text,
    ).toBe('Ship it');
    expect(
      readWorkflowActionFieldText({ kind: 'literal', value: 3 }, labelFor),
    ).toBeNull();
    expect(
      readWorkflowActionFieldText({ kind: 'list', items: [] }, labelFor),
    ).toBeNull();
    // A whole value opens as one value inside the text, so the person can type around it.
    const whole = readWorkflowActionFieldText(result, labelFor)!;
    expect(whole).toEqual({
      kind: 'text',
      input: [result],
      document: {
        text: tokenFor('Analysis result', 0),
        references: [
          {
            kind: 'happier.workflowInput',
            ref: 'workflowInput:0',
            label: 'Analysis result',
            token: tokenFor('Analysis result', 0),
          },
        ],
      },
    });
    expect(writeWorkflowActionFieldText(whole, whole.document)).toEqual(result);
    const typed = writeWorkflowActionFieldText(whole, {
      ...whole.document,
      text: `Fix ${whole.document.text} now`,
    });
    expect(typed).toMatchObject({
      kind: 'text',
      input: [result],
      document: { text: `Fix ${tokenFor('Analysis result', 0)} now` },
    });
    expect(
      writeWorkflowActionFieldText(whole, {
        text: 'no values',
        references: [],
      }),
    ).toEqual({ kind: 'literal', value: 'no values' });
  });

  it('inserts a value at the caret, reusing the binding a value already has', () => {
    const field = readWorkflowActionFieldText(
      { kind: 'literal', value: 'Fix  now' },
      labelFor,
    )!;
    const once = insertWorkflowActionFieldValue(field, {
      reference: result,
      label: 'Analysis',
      selection: { start: 4, end: 4 },
    });
    expect(once).toMatchObject({
      kind: 'text',
      input: [result],
      document: { text: `Fix ${tokenFor('Analysis', 0)} now` },
    });
    const twice = insertWorkflowActionFieldValue(
      readWorkflowActionFieldText(once, labelFor)!,
      { reference: result, label: 'Analysis' },
    );
    expect(twice).toMatchObject({
      kind: 'text',
      input: [result],
      document: {
        text: `Fix ${tokenFor('Analysis', 0)} now${tokenFor('Analysis', 0)}`,
      },
    });
    if (twice.kind !== 'text') throw new Error('expected text with values inside');
    expect(listWorkflowActionFieldTextParts(twice)).toEqual([
      { kind: 'text', text: 'Fix ' },
      { kind: 'value', label: 'Analysis', reference: result },
      { kind: 'text', text: ' now' },
      { kind: 'value', label: 'Analysis', reference: result },
    ]);
    // Inserting into an empty field is the whole value, as before.
    expect(
      insertWorkflowActionFieldValue(
        readWorkflowActionFieldText(undefined, labelFor)!,
        { reference: result, label: 'Analysis' },
      ),
    ).toEqual(result);
  });

  it('offers the same @ value list as a prompt and marks a value the field can no longer read', () => {
    const action: WorkflowActionLeafV1 = {
      kind: 'action',
      id: 'hook',
      actionId: 'webhooks.call',
      input: {
        url: {
          kind: 'text',
          input: [result],
          document: {
            text: `https://x.test/${tokenFor('Analysis', 0)}`,
            references: [
              {
                kind: 'happier.workflowInput',
                ref: 'workflowInput:0',
                label: 'Analysis',
                token: tokenFor('Analysis', 0),
              },
            ],
          },
        },
        body: { kind: 'literal', value: {} },
      },
    };
    const draft = createWorkflowEditorDraft({
      draftId: 'action-text',
      blocks: [analysis, action],
    });
    const field = action.input.url!;
    if (field.kind !== 'text') throw new Error('fixture');
    const change = vi.fn();
    const suggestions = createWorkflowPromptSuggestions({
      draft,
      step: { id: action.id, input: field.input },
      query: '@',
      onChangeInput: change,
    });
    expect(
      suggestions.find((row) => row.label?.includes('Analysis'))
        ?.structuredInput,
    ).toMatchObject({ ref: 'workflowInput:0' });
    // The field's revealed issue (the Action row's `fieldIssues`) names a value it can no longer read.
    const urlIssueFor = (
      blocks: Parameters<typeof createWorkflowEditorDraft>[0]['blocks'],
    ) => {
      const next = createWorkflowEditorDraft({
        draftId: 'action-text-states',
        blocks,
      });
      return collectWorkflowFieldIssueTexts(
        workflowIssuesForBlock(validateWorkflowEditorDraft(next), action.id, next),
        next,
      ).url;
    };
    expect(urlIssueFor([analysis, action])).toBeUndefined();
    expect(urlIssueFor([action, analysis])).toEqual(expect.any(String));
    expect(urlIssueFor([action])).toEqual(expect.any(String));
  });

  it('names the field and the step when an answer no longer has the field a value reads', () => {
    const read = { ...result, path: ['score'] };
    const action: WorkflowActionLeafV1 = {
      kind: 'action',
      id: 'notify',
      actionId: 'notifications.notify_me',
      input: { message: read },
    };
    const draft = createWorkflowEditorDraft({ draftId: 'gone-field', blocks: [analysis, action] });
    const issues = workflowIssuesForBlock(validateWorkflowEditorDraft(draft), action.id, draft);
    expect(collectWorkflowFieldIssueTexts(issues, draft).message)
      .toBe(t('workflows.issue.fieldGone', { field: 'Score', step: 'Analysis' }));
  });

  it('names the removed workflow input a value still reads', () => {
    const action: WorkflowActionLeafV1 = {
      kind: 'action',
      id: 'notify',
      actionId: 'notifications.notify_me',
      input: { message: { kind: 'input', name: 'childText' } },
    };
    const draft = createWorkflowEditorDraft({ draftId: 'gone-input', blocks: [action] });
    const [issue] = workflowIssuesForBlock(validateWorkflowEditorDraft(draft), action.id, draft);
    expect(formatWorkflowIssueText(issue!, draft)).toBe(t('workflows.issue.inputGone', { input: 'Child Text' }));
  });

  it.each<readonly [place: string, block: unknown, defaults?: unknown]>([
    ['a condition', { kind: 'if', id: 'check', then: [analysis], otherwise: [], when: GONE_IN_ALL }],
    ['an Until', { kind: 'loop', id: 'repeat', body: [analysis], repetition: { kind: 'until', maxIterations: 3, stopWhen: GONE_IN_ALL } }],
    ['a round limit', { kind: 'loop', id: 'repeat', body: [analysis],
      repetition: { kind: 'until', maxIterations: { kind: 'input', name: 'childText' }, stopWhen: { kind: 'exists', value: { kind: 'input', name: 'kept' } } } }],
    ['a step that inherits its conversation', analysis, { conversation: { kind: 'input', name: 'childText' } }],
  ])('names the removed workflow input in %s', (_place, block, defaults = {}) => {
    const draft = { ...createWorkflowEditorDraft({ draftId: 'gone-input', blocks: [block as WorkflowStep] }), defaults: defaults as never,
      inputs: [{ name: 'kept', valueType: 'string' as const, required: false }] };
    const texts = validateWorkflowEditorDraft(draft).issues
      .filter(({ code }) => code === 'missing_reference' || code === 'invalid_input')
      .map((issue) => formatWorkflowIssueText(issue, draft));
    expect(texts.length).toBeGreaterThan(0);
    expect(new Set(texts)).toEqual(new Set([t('workflows.issue.inputGone', { input: 'Child Text' })]));
  });

  it.each([
    ['boolean', 'yes', 'workflows.condition.mismatchYesNo', '“yes”'],
    ['number', 'many', 'workflows.condition.mismatchNumber', '“many”'],
    ['string', 5, 'workflows.condition.mismatchText', '5'],
  ] as const)('says which value a %s input no longer compares with, inside a group too', (valueType, old, key, value) => {
    const when = { kind: 'all', conditions: [
      { kind: 'exists', value: { kind: 'input', name: 'ready' } },
      { kind: 'not', condition: { kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'ready' }, right: { kind: 'literal', value: old } } },
    ] };
    const draft = { ...createWorkflowEditorDraft({ draftId: 'retyped', blocks: [
      { kind: 'if', id: 'check', when, then: [analysis], otherwise: [] } as never,
    ] }), inputs: [{ name: 'ready', valueType, required: false }] };
    const issue = validateWorkflowEditorDraft(draft).issues.find(({ code }) => code === 'invalid_condition');
    const source = t('workflows.input.workflowInput', { name: 'Ready' });
    expect(formatWorkflowIssueText(issue!, draft)).toBe(t(key, { source, value }));
  });

  it.each([
    ['string', 'gt', true],
    ['boolean', 'lte', true],
    ['string', 'eq', false],
    ['number', 'gt', false],
  ] as const)('says that a number and a %s input cannot be compared by size (%s)', (valueType, operator, refused) => {
    const compare = { kind: 'compare', operator, left: { kind: 'input', name: 'count' }, right: { kind: 'input', name: 'threshold' } };
    const draft = { ...createWorkflowEditorDraft({ draftId: 'retyped', blocks: [
      { kind: 'if', id: 'check', when: compare, then: [analysis], otherwise: [] } as never,
    ] }), inputs: [{ name: 'count', valueType: 'number' as const, required: false }, { name: 'threshold', valueType, required: false }] };
    const issue = validateWorkflowEditorDraft(draft).issues.find(({ code }) => code === 'invalid_condition');
    expect(issue && formatWorkflowIssueText(issue, draft)).toBe(refused ? t('workflows.condition.mismatchOrder', {
      source: t('workflows.input.workflowInput', { name: 'Count' }), value: t('workflows.input.workflowInput', { name: 'Threshold' }),
    }) : undefined);
  });

  it("says a value is missing without naming the condition's place as a field", () => {
    const plain = formatWorkflowIssueText({ code: 'missing_required_input', path: '' });
    for (const place of ['when', 'onlyWhen', 'repetition/stopWhen']) {
      expect(formatWorkflowIssueText({ code: 'missing_required_input', path: `/blocks/0/${place}` })).toBe(plain);
    }
    expect(formatWorkflowIssueText({ code: 'missing_required_input', path: '/blocks/0/input/url' })).not.toBe(plain);
  });
});
