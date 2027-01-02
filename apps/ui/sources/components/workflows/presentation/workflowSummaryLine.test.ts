import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key, params) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  });
});

import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { formatWorkflowConditionSentence } from './workflowConditionPresentation';
import { formatWorkflowSummaryLine, formatWorkflowSummaryStepName } from './workflowSummaryLine';

const step = (id: string, name: string | undefined, text: string) => ({
  kind: 'step' as const,
  id,
  ...(name === undefined ? {} : { name }),
  document: { text, references: [], attachments: [] },
  input: [],
  result: { kind: 'text' as const },
});

/** The line under a workflow's title (owner 2026-11-15): generated from the workflow, never stored. */
describe('formatWorkflowSummaryLine', () => {
  it.each([
    ['ECHO Prior result: [Check (JavaScript)](happier-ref:workflowInput:0)', 'ECHO Prior result: Check (JavaScript)'],
    ['ECHO Prior result: [Check v1.2?!](happier-ref:workflowInput:0). Continue.', 'ECHO Prior result: Check v1.2?!'],
  ])('reads an inline label as part of the first sentence: %s', (prompt, label) => {
    const block = step('review', undefined, prompt);
    const draft = createWorkflowEditorDraft({ draftId: 'd', name: 'Review', blocks: [block] });
    expect(formatWorkflowSummaryLine(draft, { trigger: null })).toBe(label);
    expect(formatWorkflowSummaryStepName(block)).toBe(label);
  });

  it('reads a Markdown link by its name, without its address', () => {
    expect(formatWorkflowSummaryStepName(step('read', undefined, 'Read the [continuity note](https://home.test/artifacts/one). Then go on.\nMore')))
      .toBe('read the continuity note');
  });

  it('names a mentioned file as its chip does and does not end the sentence inside its name', () => {
    const file = { kind: MENTION_KIND_V1.file, ref: buildMentionRefForKindV1(MENTION_KIND_V1.file, 'docs/launch-plan.md'), token: '@docs/launch-plan.md', label: 'launch-plan.md' };
    const block = step('update', undefined, `Update ${file.token} with the dates. Keep it short.`);
    expect(formatWorkflowSummaryStepName({ ...block, document: { ...block.document, references: [file] } })).toBe('update launch-plan.md with the dates');
  });

  it('reads when it runs, then each top-level step, as one line', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'Fix what broke',
      blocks: [
        step('a', 'Find the cause', 'Run the checks.'),
        step('b', 'Fix it', 'Fix it.'),
        step('c', 'Tell me', 'Notify me.'),
      ] as never,
    });
    expect(
      formatWorkflowSummaryLine(draft, { trigger: 'Every weekday at 09:00' }),
    ).toBe('Every weekday at 09:00 → find the cause → fix it → tell me');
  });

  it('lowers the start of each later step but keeps a name, an acronym and "I"', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'Names',
      blocks: ['First', 'GitHub check', 'PR review', 'A last look', 'I approve', 'A'].map(
        (name, index) => step(`s${index}`, name, name),
      ) as never,
    });
    expect(formatWorkflowSummaryLine(draft, { trigger: null })).toBe(
      'First → GitHub check → PR review → a last look → I approve → A',
    );
  });

  it('starts with the steps when nothing starts it automatically', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'Ask',
      blocks: [step('a', 'Ask once', 'Answer.')] as never,
    });
    expect(formatWorkflowSummaryLine(draft, { trigger: null })).toBe(
      'Ask once',
    );
  });

  it('names an unnamed step by its prompt\'s first sentence, never "Agent step"', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'Ack',
      blocks: [
        step(
          'a',
          undefined,
          'Return a short QA acknowledgement. Do not change files.',
        ),
      ] as never,
    });
    const line = formatWorkflowSummaryLine(draft, { trigger: null });
    expect(line).toBe('Return a short QA acknowledgement');
    expect(line).not.toContain('workflows.editor.addStep');
  });

  it('keeps a word that is all capitals as written', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'PR',
      blocks: [step('a', 'Open', 'x'), step('b', 'PR review', 'y')] as never,
    });
    expect(formatWorkflowSummaryLine(draft, { trigger: null })).toBe(
      'Open → PR review',
    );
  });

  it('names the condition of a step that runs only sometimes, and of an If nobody named', () => {
    const urgent = { kind: 'exists', value: { kind: 'input', name: 'urgent' } } as const;
    const draft = {
      ...createWorkflowEditorDraft({
        draftId: 'd',
        name: 'Page',
        blocks: [
          step('a', 'Look', 'Look.'),
          { ...step('b', 'Page the owner', 'Page.'), onlyWhen: urgent },
          { kind: 'if', id: 'c', when: urgent, then: [step('d', 'Escalate', 'x')], otherwise: [] },
        ] as never,
      }),
      inputs: [{ name: 'urgent', valueType: 'boolean', required: false }],
    } as WorkflowEditorDraft;
    const condition = formatWorkflowConditionSentence(draft, urgent);
    const [look, page, branch] = formatWorkflowSummaryLine(draft, { trigger: null })!.split(' → ');
    expect(look).toBe('Look');
    expect(page).toMatch(/^page the owner /);
    expect(page).toContain(JSON.stringify({ condition }));
    expect(branch).toBe(`workflows.sentence.if ${condition}`);
  });

  it('says nothing for an empty workflow', () => {
    const draft = createWorkflowEditorDraft({
      draftId: 'd',
      name: 'New',
      blocks: [step('a', undefined, '')] as never,
    });
    expect(formatWorkflowSummaryLine(draft, { trigger: null })).toBeNull();
  });
});
