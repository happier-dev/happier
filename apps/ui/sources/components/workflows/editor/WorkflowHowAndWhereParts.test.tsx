import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setWorkflowInputs } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowInputDefinitionSchema, type WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { WorkflowInputsEditor } from './WorkflowInputsEditor';
import {
  createWorkflowEditorDraft,
  type WorkflowEditorDraft,
  type WorkflowEditorInput,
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
  it('reopens JSON strings quoted and keeps their type when editing whitespace', async () => {
    const inputs: WorkflowInputDefinition[] = [
      { name: 'payload', valueType: 'json', required: false, default: 'false' },
      { name: 'flag', valueType: 'json', required: false, default: false },
      { name: 'blank', valueType: 'json', required: false, default: '' },
      { name: 'message', valueType: 'string', required: false, default: 'false' },
    ];
    let draft: WorkflowEditorDraft = { ...createWorkflowEditorDraft({ draftId: 'defaults' }), inputs };
    const open = () => renderScreen(<InputsHost initial={draft} onDraft={(updated) => { draft = updated; }} />);
    let screen = await open();
    // Enter the value as authored text before closing the editor.
    await act(async () => screen.changeTextByTestId('wf-input-0-default', '"false"'));
    await screen.unmount();

    screen = await open();
    const displayed = inputs.map((_, index) => textInput(screen, `wf-input-${index}-default`).props.value);
    expect.soft(displayed).toEqual(['"false"', 'false', '""', 'false']);
    await act(async () => screen.changeTextByTestId('wf-input-0-default', `${displayed[0]} `));
    expect(draft.inputs.map(input => input.default)).toEqual(['false', false, '', 'false']);
    await screen.unmount();
  });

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

it.each(['table', 'cards', 'phone'] as const)('offers a Yes or no input its default as the start form does, in the %s', async (place) => {
  const { WorkflowDocumentGridContext } = await import('./workflowEditorStyles');
  const inputs: { current: readonly WorkflowEditorInput[] } = { current: [
    // Its type was text until now; that default stays in the draft until one is chosen.
    { name: 'ready', valueType: 'boolean', required: false, unresolvedDefaultText: 'yes' },
  ] };
  const Host = () => {
    const [value, setValue] = React.useState(inputs.current);
    return <WorkflowDocumentGridContext.Provider value={place === 'phone' ? 'compact' : 'wide'}>
      <WorkflowInputsEditor inputs={value} testIDPrefix="wf" {...(place === 'cards' ? { presentation: 'cards' as const } : {})}
        onChange={(next) => { inputs.current = next; setValue(next); }} />
    </WorkflowDocumentGridContext.Provider>;
  };
  const screen = await renderScreen(<Host />);
  // A phone opens the row's own sheet by itself while the default needs the person.
  const id = place === 'phone' ? 'wf-input-0-default-sheet' : 'wf-input-0-default';
  const chosen = () => screen.root.findAll((node) => node.props?.testIDPrefix === id && 'activeTabId' in node.props)[0]?.props.activeTabId;
  expect(chosen()).toBeNull();
  expect(screen.findByTestId(`${id}-repair`)).not.toBeNull();

  await screen.pressByTestIdAsync(`${id}:yes`);
  expect(inputs.current[0]).toEqual({ name: 'ready', valueType: 'boolean', required: false, default: true });
  expect(chosen()).toBe('yes');
  expect(screen.findByTestId(`${id}-repair`)).toBeNull();
  await screen.pressByTestIdAsync(`${id}:no`);
  expect(inputs.current[0]?.default).toBe(false);
  await screen.pressByTestIdAsync(`${id}:unset`);
  expect(inputs.current[0]?.default).toBeUndefined();
  expect(chosen()).toBe('unset');
});

it('takes an input from the month before the start, and gives it back', async () => {
  const drafts: WorkflowEditorDraft[] = [];
  const initial = { ...createWorkflowEditorDraft({ draftId: 'month' }), inputs: [
    { name: 'period', valueType: 'string' as const, required: false, default: 'May' },
    { name: 'tone', valueType: 'string' as const, required: false, enum: ['warm', 'plain'] },
  ] };
  const screen = await renderScreen(<InputsHost initial={initial} onDraft={(draft) => drafts.push(draft)} />);
  // A choice keeps its own options.
  expect(screen.findByTestId('wf-input-1-default-from-trigger')).toBeNull();
  await act(async () => { screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'wf-input-0-default-from')!.props.onSelect('previousMonth'); });
  const period = drafts.at(-1)!.inputs[0]!;
  expect(WorkflowInputDefinitionSchema.parse(JSON.parse(JSON.stringify(period)))).toMatchObject({ name: 'period', valueType: 'json',
    required: true, defaultFrom: { kind: 'previous_calendar_month', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
  expect(screen.findByTestId('wf-input-0-default')).toBeNull();
  expect(screen.getTextContent()).toContain('Previous month');

  await act(async () => {
    screen.root.find((node) => node.props?.testID === 'wf-input-0-required' && typeof node.props?.onValueChange === 'function')
      .props.onValueChange(false);
  });
  const plain = drafts.at(-1)!.inputs[0]!;
  expect(WorkflowInputDefinitionSchema.parse(JSON.parse(JSON.stringify(plain)))).toEqual({ name: 'period', valueType: 'json', required: false });
  expect(textInput(screen, 'wf-input-0-default').props.value).toBe('');
  await screen.unmount();
});

describe('More settings', () => {
  it('closed, sums up what the workflow sets beyond the card, in the words its rows use', async () => {
    const { createWorkflowEditorReadable } =
      await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const draft: WorkflowEditorDraft = {
      ...createWorkflowEditorDraft({ draftId: 'd2' }),
      roles: [
        { roleId: 'judge', name: 'Judge', instructions: roleInstructionsFromTextV1('Decide.'), runsAs: { kind: 'session' } },
        { roleId: 'second', name: 'Second opinion', instructions: roleInstructionsFromTextV1('Disagree.'), runsAs: { kind: 'session' } },
      ],
    };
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
        roles: [{ roleId: 'judge', name: 'Judge', instructions: roleInstructionsFromTextV1('Decide.'), runsAs: { kind: 'session' } }],
      });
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
    await screen.unmount();
  });
});


describe('Workflow observation fingerprint authoring', () => {
  it('keeps an imported binding visible without rewriting it and makes read-only definitions noninteractive', async () => {
    const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const reference = { kind: 'literal' as const, value: 'imported-check' };
    const initial = { ...createWorkflowEditorDraft({ draftId: 'imported', blocks: [] }), observationFingerprint: reference };
    const store = createWorkflowEditorReadable<WorkflowEditorDraft>(initial);
    const screen = await renderScreen(<WorkflowMoreSettings draftStore={store} onChange={next => store.set(next)}
      documentEditable={false} authoringFacts={undefined} testIDPrefix="wf" />);
    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    expect(screen.getTextContent()).toContain('imported-check');
    expect(screen.findByTestId('wf-more-settings-observation-trigger')).toBeNull();
    expect(screen.findByTestId('wf-more-settings-observation-clear')).toBeNull();
    expect(store.get()).toBe(initial);
    await screen.unmount();
  });

  it('chooses, replaces and clears a text, number or boolean observation', async () => {
    const { createWorkflowEditorReadable } = await import('./workflowEditorDraftStore');
    const { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } =
      await import('@/sync/domains/workflows/workflowAuthoring');
    const { WorkflowMoreSettings } = await import('./WorkflowMoreSettings');
    const store = createWorkflowEditorReadable<WorkflowEditorDraft>({ ...createWorkflowEditorDraft({ draftId: 'fingerprint', blocks: [] }), inputs: [
      { name: 'revision', valueType: 'string' as const, required: true },
      { name: 'count', valueType: 'number' as const, required: true },
      { name: 'enabled', valueType: 'boolean' as const, required: true },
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
    await choose('count');
    expect(store.get().observationFingerprint).toEqual({ kind: 'input', name: 'count' });
    await choose('enabled');
    const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: 'reopened', name: 'Skip unchanged',
      definition: buildWorkflowDefinitionCandidate(store.get()) });
    expect(reopened.observationFingerprint).toEqual({ kind: 'input', name: 'enabled' });
    await screen.pressByTestIdAsync('wf-more-settings-observation-clear');
    expect(Object.hasOwn(store.get(), 'observationFingerprint')).toBe(false);
    await screen.unmount();
  });
});
