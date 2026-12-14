import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setWorkflowInputs } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { WorkflowInputsEditor } from './WorkflowInputsEditor';
import {
  createWorkflowEditorDraft,
  type WorkflowEditorDraft,
} from '@/sync/domains/workflows/workflowEditorDraft';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
// Test Renderer has no native recycler viewport; keep the real picker and menu logic beneath it.
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true });
});
// Native/web portals are a platform boundary; the real menu and row logic stay.
vi.mock('@/components/ui/popover', async (importOriginal) => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 360, placement: 'bottom' });
});
afterEach(standardCleanup);

/** The card's own wiring: the table's edits land in the draft through the inputs owner. */
function InputsHost(
  props: Readonly<{
    initial: WorkflowEditorDraft;
    onDraft: (draft: WorkflowEditorDraft) => void;
  }>,
) {
  const [draft, setDraft] = React.useState(props.initial);
  return (
    <WorkflowInputsEditor
      inputs={draft.inputs}
      testIDPrefix="wf"
      onChange={(next) => {
        const updated = setWorkflowInputs(draft, next);
        props.onDraft(updated);
        setDraft(updated);
      }}
    />
  );
}

function textInput(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
) {
  return screen.root.find(
    (node) =>
      node.props?.testID === testID &&
      typeof node.props?.onChangeText === 'function',
  );
}

describe('Workflow inputs table', () => {
  it('edits each cell in place and round-trips through the inputs owner', async () => {
    const branch: WorkflowInputDefinition = {
      name: 'branch',
      valueType: 'string',
      required: false,
    };
    const initial = {
      ...createWorkflowEditorDraft({ draftId: 'd1' }),
      inputs: [branch],
    };
    const drafts: WorkflowEditorDraft[] = [];
    const screen = await renderScreen(
      <InputsHost initial={initial} onDraft={(draft) => drafts.push(draft)} />,
    );

    await act(async () => {
      textInput(screen, 'wf-input-0-default').props.onChangeText('main');
    });
    await act(async () => {
      textInput(screen, 'wf-input-0-description').props.onChangeText(
        'The branch whose checks to run',
      );
    });
    await act(async () => {
      textInput(screen, 'wf-input-0-name').props.onChangeText('base');
    });
    expect(drafts.at(-1)?.inputs).toEqual([
      {
        name: 'base',
        valueType: 'string',
        required: false,
        default: 'main',
        description: 'The branch whose checks to run',
      },
    ]);

    // Required has no fallback: the default goes, and its cell stops offering one.
    await act(async () => {
      screen.root
        .find(
          (node) =>
            node.props?.testID === 'wf-input-0-required' &&
            typeof node.props?.onValueChange === 'function',
        )
        .props.onValueChange(true);
    });
    expect(drafts.at(-1)?.inputs[0]).toMatchObject({
      name: 'base',
      required: true,
      default: undefined,
    });
    expect(screen.findByTestId('wf-input-0-default')).toBeNull();

    await screen.pressByTestIdAsync('wf-inputs-add');
    expect(drafts.at(-1)?.inputs.map((input) => input.name)).toEqual([
      'base',
      'input',
    ]);

    await screen.pressByTestIdAsync('wf-input-1-more');
    await screen.pressByTestIdAsync('wf-input-1-remove');
    expect(drafts.at(-1)?.inputs.map((input) => input.name)).toEqual(['base']);
    await screen.unmount();
  });
});

describe('More settings', () => {
  it('closed, sums up what the workflow sets beyond the card, in the words its rows use', async () => {
    const { createWorkflowEditorReadable } =
      await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const draft: WorkflowEditorDraft = {
      ...createWorkflowEditorDraft({ draftId: 'd2' }),
      roles: [
        { roleId: 'judge', name: 'Judge', instructions: 'Decide.' },
        { roleId: 'second', name: 'Second opinion', instructions: 'Disagree.' },
      ],
    } as WorkflowEditorDraft;
    const store = createWorkflowEditorReadable(draft);
    const screen = await renderScreen(
      <WorkflowMoreSettings
        draftStore={store}
        onChange={(next) => store.set(next)}
        documentEditable
        authoringFacts={undefined}
        testIDPrefix="wf"
      />,
    );
    const summary = screen.findByTestId('wf-more-settings-summary');
    expect(screen.getTextContent()).toContain(
      'Judge, Second opinion',
    );
    expect(summary).not.toBeNull();

    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    // Open, the summary gives way to the rows themselves, and the Roles row reads the same names.
    expect(screen.findByTestId('wf-more-settings-summary')).toBeNull();
    expect(
      screen.root.find(
        (node) =>
          node.props?.testID === 'wf-more-settings-roles' &&
          typeof node.props?.onPress === 'function',
      ).props.accessibilityLabel,
    ).toContain('Judge, Second opinion');

    // A change the rows make reaches the closed line.
    await act(async () => {
      store.set({
        ...store.get(),
        roles: [{ roleId: 'judge', name: 'Judge', instructions: 'Decide.' }],
      } as WorkflowEditorDraft);
    });
    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    expect(screen.getTextContent()).toContain(
      `${t('workflows.page.sections.rolesRow')}: Judge`,
    );
    expect(screen.getTextContent()).not.toContain('Second opinion');
    await screen.unmount();
  });

  it('edits Priority and the Concurrency limit as the trigger set reads them, committing the limit once', async () => {
    const { createWorkflowEditorReadable } =
      await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const store = createWorkflowEditorReadable(createWorkflowEditorDraft({ draftId: 'd3' }));
    const changes: unknown[] = [];
    let dispatch: { priority: 'normal' | 'high'; maxActiveRuns: number | null } = { priority: 'normal', maxActiveRuns: null };
    const render = () => (
      <WorkflowMoreSettings
        draftStore={store}
        onChange={(next) => store.set(next)}
        documentEditable
        authoringFacts={undefined}
        triggerDispatch={{ ...dispatch, onChange: (next) => { changes.push(next); dispatch = { ...dispatch, ...next }; } }}
        testIDPrefix="wf"
      />
    );
    const screen = await renderScreen(render());
    // Closed: the calm defaults lead the summary.
    expect(screen.getTextContent()).toContain(t('workflows.page.sections.prioritySummaryNormal'));
    expect(screen.getTextContent()).toContain(t('workflows.page.sections.concurrencySummaryNone'));

    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    await screen.pressByTestIdAsync('wf-more-settings-dispatch-priority:high');
    expect(changes).toEqual([{ priority: 'high' }]);

    // Typing commits nothing; leaving the field commits the limit once.
    const field = () => textInput(screen, 'wf-more-settings-dispatch-concurrency');
    await act(async () => { field().props.onChangeText('3'); });
    expect(changes).toHaveLength(1);
    await act(async () => { field().props.onBlur(); });
    expect(changes).toEqual([{ priority: 'high' }, { maxActiveRuns: 3 }]);
    await screen.update(render());
    expect(field().props.value).toBe('3');

    // Zero is refused in place and never written; a blank field clears the cap.
    await act(async () => { field().props.onChangeText('0'); });
    await act(async () => { field().props.onBlur(); });
    expect(changes).toHaveLength(2);
    expect(screen.getTextContent()).toContain(t('workflows.page.sections.concurrencyInvalid'));
    await act(async () => { field().props.onChangeText(''); });
    await act(async () => { field().props.onSubmitEditing(); });
    expect(changes.at(-1)).toEqual({ maxActiveRuns: null });

    // A value replaced from outside (Undo) replaces an edit in progress.
    await act(async () => { field().props.onChangeText('9'); });
    dispatch = { priority: 'high', maxActiveRuns: 5 };
    await screen.update(render());
    expect(field().props.value).toBe('5');
    // Post a summary is omitted when no authorized connected source trigger is present (e.g. internal Task trigger).
    expect(screen.findByTestId('wf-more-settings-dispatch-post-summary')).toBeNull();
    await screen.unmount();
  });

  it('exposes Q11 Post a summary (default off) only when an authorized connected source trigger is present', async () => {
    const { createWorkflowEditorReadable } =
      await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const store = createWorkflowEditorReadable(createWorkflowEditorDraft({ draftId: 'd4' }));
    const changes: unknown[] = [];
    let dispatch: { priority: 'normal' | 'high'; maxActiveRuns: number | null; postSummaryToSource: boolean } = {
      priority: 'normal', maxActiveRuns: null, postSummaryToSource: false,
    };
    const render = () => (
      <WorkflowMoreSettings
        draftStore={store}
        onChange={(next) => store.set(next)}
        documentEditable
        authoringFacts={undefined}
        triggerDispatch={{ ...dispatch, onChange: (next) => { changes.push(next); dispatch = { ...dispatch, ...next }; } }}
        testIDPrefix="wf-gh"
      />
    );
    const screen = await renderScreen(render());
    // Off by default: closed summary does not claim posting.
    expect(screen.getTextContent()).not.toContain(t('workflows.page.sections.postSummarySummaryOn'));
    await screen.pressByTestIdAsync('wf-gh-more-settings-toggle');
    // One yes-or-no choice is one switch (lab rule:v:finish), off by default.
    const toggle = () => screen.findAll((node) => node.props?.testID === 'wf-gh-more-settings-dispatch-post-summary'
      && typeof node.props.onValueChange === 'function')[0]!;
    expect(toggle().props.value).toBe(false);
    await act(async () => { toggle().props.onValueChange(true); });
    expect(changes).toEqual([{ postSummaryToSource: true }]);
    await screen.update(render());
    await screen.pressByTestIdAsync('wf-gh-more-settings-toggle');
    expect(screen.getTextContent()).toContain(t('workflows.page.sections.postSummarySummaryOn'));
    await screen.unmount();
  });
});


describe('Workflow observation fingerprint authoring', () => {
  it('keeps an imported binding visible without rewriting it and makes read-only definitions noninteractive', async () => {
    const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const reference = { kind: 'literal' as const, value: 'imported-check' };
    const initial = { ...createWorkflowEditorDraft({ draftId: 'imported', blocks: [] }), observationFingerprint: reference };
    const store = createWorkflowEditorReadable(initial);
    const screen = await renderScreen(<WorkflowMoreSettings draftStore={store} onChange={next => store.set(next)}
      documentEditable={false} authoringFacts={undefined} testIDPrefix="wf" />);
    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    expect(screen.getTextContent()).toContain('imported-check');
    expect(screen.findByTestId('wf-more-settings-observation-trigger')).toBeNull();
    expect(screen.findByTestId('wf-more-settings-observation-clear')).toBeNull();
    expect(store.get()).toBe(initial);
    await screen.unmount();
  });

  it('chooses, replaces and clears a typed binding through the definition draft owner', async () => {
    const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const store = createWorkflowEditorReadable({ ...createWorkflowEditorDraft({ draftId: 'fingerprint', blocks: [] }), inputs: [
      { name: 'revision', valueType: 'string' as const, required: true },
      { name: 'head', valueType: 'string' as const, required: true },
    ] });
    const screen = await renderScreen(<WorkflowMoreSettings draftStore={store} onChange={next => store.set(next)}
      documentEditable authoringFacts={undefined} testIDPrefix="wf" />);
    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    const choose = async (name: string) => {
      await screen.pressByTestIdAsync('wf-more-settings-observation-trigger');
      const optionId = 'wf-more-settings-observation-option-' + JSON.stringify({ kind: 'input', name });
      await vi.waitFor(() => expect(screen.findByTestId(optionId)).not.toBeNull());
      await screen.pressByTestIdAsync(optionId);
      await vi.waitFor(() => expect(store.get().observationFingerprint).toEqual({ kind: 'input', name }));
    };
    await choose('revision');
    expect(store.get().observationFingerprint).toEqual({ kind: 'input', name: 'revision' });
    await choose('head');
    expect(store.get().observationFingerprint).toEqual({ kind: 'input', name: 'head' });
    await screen.pressByTestIdAsync('wf-more-settings-observation-clear');
    expect(Object.hasOwn(store.get(), 'observationFingerprint')).toBe(false);
    await screen.unmount();
  });
});
