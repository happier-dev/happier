import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { useControlledWorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { WorkflowSentenceView } from './WorkflowSentenceView';
import { projectWorkflowSentenceLines } from './workflowSentenceLines';

afterEach(standardCleanup);

const wait = (id: string) => ({
  kind: 'wait',
  id,
  document: { text: `Check ${id}`, references: [], attachments: [] },
});
const step = (id: string) => ({
  kind: 'step',
  id,
  document: { text: `Do ${id}`, references: [], attachments: [] },
  input: [],
  result: { kind: 'text' },
});

// One workflow using every nested and failure shape the Sentence has to read (Plan D UD3, OD-D4).
const definition = WorkflowDefinitionV1Schema.parse({
  version: 1,
  inputs: [],
  defaults: {},
  blocks: [
    step('draft'),
    {
      kind: 'loop',
      id: 'each-card',
      repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
      body: [wait('review-card')],
    },
    {
      kind: 'group',
      id: 'publish',
      body: [wait('post')],
      always: [wait('clean-up')],
    },
    {
      ...step('ship'),
      onFailure: { then: 'continue', steps: [wait('notify')] },
    },
  ],
  onRunFailure: [{
    kind: 'group', id: 'alert', body: [wait('page-owner')], always: [wait('close-alert')],
  }],
  alwaysAtEnd: [{
    kind: 'loop', id: 'finish-up',
    repetition: {
      kind: 'evaluate', history: 'none', maxIterations: 2,
      evaluator: {
        ...step('evaluate-finish'), decisionMode: { kind: 'yesno' },
        onFailure: { then: 'continue', steps: [wait('notify-finish')] },
      },
    },
    body: [wait('archive')],
  }],
});
const draft: WorkflowEditorDraft = {
  draftId: 'nested',
  name: 'Nested',
  ...definition,
};

function Sentence(
  props: Readonly<{ onSelectBlock: (blockId: string | null) => void; draft?: WorkflowEditorDraft }>,
) {
  const draftStore = useControlledWorkflowEditorDraftStore(props.draft ?? draft);
  return (
    <WorkflowSentenceView
      draftStore={draftStore}
      onChange={vi.fn()}
      documentEditable
      selectedBlockId="draft"
      onSelectBlock={props.onSelectBlock}
      renderStepCard={() => null}
      place={{
        target: { machineId: 'machine-1', directory: '~' },
        machineName: null,
      }}
      testIDPrefix="s"
    />
  );
}

describe('WorkflowSentenceView nested and failure clauses (Plan D UD3)', () => {
  it('reads and opens both leaves of an If inside another If', async () => {
    const nestedDefinition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs: [], defaults: {},
      blocks: [{
        kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [{
          kind: 'if', id: 'digest', when: { kind: 'exists', value: { kind: 'literal', value: true } },
          then: [{
            kind: 'if', id: 'choose-digest',
            when: { kind: 'exists', value: { kind: 'literal', value: false } },
            then: [step('selected-digest')], otherwise: [step('default-digest')],
          }],
          otherwise: [wait('skip-digest')],
        }],
      }],
    });
    const onSelectBlock = vi.fn();
    const screen = await renderScreen(<Sentence onSelectBlock={onSelectBlock} draft={{ ...draft, ...nestedDefinition }} />);
    for (const id of ['s-sentence-if:digest', 's-sentence-if:choose-digest',
      's-sentence-step:selected-digest', 's-sentence-step:default-digest', 's-sentence-step:skip-digest']) {
      expect(screen.findAllHostsByTestId(id), id).toHaveLength(1);
    }
    await screen.pressByTestIdAsync('s-sentence-step:selected-digest');
    expect(onSelectBlock).toHaveBeenLastCalledWith('selected-digest');
    await screen.pressByTestIdAsync('s-sentence-step:default-digest');
    expect(onSelectBlock).toHaveBeenLastCalledWith('default-digest');
    await screen.unmount();
  });

  it('indents both branches alike under their If, each lead word on the line of what it leads', () => {
    const holds = (value: boolean) => ({ kind: 'exists', value: { kind: 'literal', value } });
    const { blocks, inputs } = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'if', id: 'outer', when: holds(true),
        then: [step('ask'), { kind: 'if', id: 'inner', when: holds(false), then: [step('tell')], otherwise: [step('mark')] }],
        otherwise: [step('stop')] },
      step('last'),
    ] });
    const lines = projectWorkflowSentenceLines(blocks, { blocks, inputs })
      .map(line => [line.depth, ...line.parts.map(part => part.kind === 'word' ? 'word' : part.block.id)]);
    expect(lines).toEqual([[0, 'outer'], [1, 'ask'], [1, 'inner'], [2, 'tell'], [2, 'mark'], [1, 'stop'], [0, 'last']]);
  });

  it('says when a failure handler applies without steps of its own, and how it ends after all of its steps', () => {
    const { blocks, inputs } = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { ...step('ship'), onFailure: { then: 'continue' } },
      { ...step('deploy'), onFailure: { then: 'stop', steps: [{ kind: 'group', id: 'undo', body: [wait('restore')] }, wait('tell')] } },
      { ...step('report'), onFailure: { then: 'stop', steps: [{ kind: 'group', id: 'tidy', body: [wait('sweep')] }] } },
    ] });
    const lines = projectWorkflowSentenceLines(blocks, { blocks, inputs })
      .map(line => [line.depth, ...line.parts.map(part => part.kind === 'word' ? part.text : part.block.id)]);
    const [fails, goesOn, stops] = [t('workflows.sentence.ifItFails'), t('workflows.sentence.thenContinue'), t('workflows.sentence.thenStopRun')];
    expect(lines).toEqual([
      [0, 'ship'], [1, fails, goesOn],
      [0, 'deploy'], [1, 'undo'], [2, 'restore'], [1, 'tell', stops],
      [0, 'report'], [1, 'tidy'], [2, 'sweep'], [1, stops],
    ]);
  });

  it('says when a loop ends and its round limit, beside the loop', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'loop', id: 'rounds', body: [step('work')],
      repetition: { kind: 'until', maxIterations: 4, stopWhen: { kind: 'compare', operator: 'eq',
        left: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] }, right: { kind: 'literal', value: 'done' } } },
    }] });
    const screen = await renderScreen(<Sentence onSelectBlock={vi.fn()} draft={{ ...draft, onRunFailure: undefined, alwaysAtEnd: undefined, ...definition }} />);
    const text = screen.getTextContent();
    expect(text).toContain(t('workflows.loop.atMostRounds', { count: 4 }));
    expect(text.indexOf('done')).toBeLessThan(text.indexOf('do work'));
    await screen.unmount();
  });

  it('says when a step runs only sometimes, beside that step', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs: [{ name: 'urgent', valueType: 'boolean', required: false }], defaults: {},
      blocks: [
        { ...step('page-owner'), onlyWhen: { kind: 'exists', value: { kind: 'input', name: 'urgent' } } },
        step('write-notes'),
      ],
    });
    const screen = await renderScreen(<Sentence onSelectBlock={vi.fn()} draft={{ ...draft, onRunFailure: undefined, alwaysAtEnd: undefined, ...definition }} />);
    const text = screen.getTextContent();
    const condition = formatWorkflowConditionSentence(definition, { kind: 'exists', value: { kind: 'input', name: 'urgent' } });
    expect(text).toContain(condition);
    expect(text.indexOf(condition)).toBeGreaterThan(text.indexOf('do page-owner'));
    expect(text.indexOf(condition)).toBeLessThan(text.indexOf('do write-notes'));
    await screen.unmount();
  });

  it('reads loop bodies, group cleanup, step failure handlers and the workflow end rows as their own clauses', async () => {
    const onSelectBlock = vi.fn();
    const screen = await renderScreen(
      <Sentence onSelectBlock={onSelectBlock} />,
    );
    for (const clause of [
      's-sentence-clause:each-card:body',
      's-sentence-clause:publish:body',
      's-sentence-clause:publish:always',
      's-sentence-clause:ship:onFailure',
      's-sentence-end:onRunFailure',
      's-sentence-end:alwaysAtEnd',
      's-sentence-clause:alert:body',
      's-sentence-clause:alert:always',
      's-sentence-clause:finish-up:body',
      's-sentence-clause:evaluate-finish:onFailure',
    ]) {
      expect(screen.findByTestId(clause), clause).not.toBeNull();
    }
    for (const nested of [
      'review-card',
      'post',
      'clean-up',
      'notify',
      'page-owner',
      'close-alert',
      'archive',
      'notify-finish',
    ]) {
      expect(
        screen.findByTestId(`s-sentence-step:${nested}`),
        nested,
      ).not.toBeNull();
    }
    // A nested step is selected like any other, in the editor's one selection.
    await screen.pressByTestIdAsync('s-sentence-step:clean-up');
    expect(onSelectBlock).toHaveBeenLastCalledWith('clean-up');
    await screen.pressByTestIdAsync('s-sentence-step:close-alert');
    expect(onSelectBlock).toHaveBeenLastCalledWith('close-alert');
    await screen.pressByTestIdAsync('s-sentence-step:archive');
    expect(onSelectBlock).toHaveBeenLastCalledWith('archive');
    await screen.pressByTestIdAsync('s-sentence-step:notify-finish');
    expect(onSelectBlock).toHaveBeenLastCalledWith('notify-finish');
    await screen.unmount();
  });
});
