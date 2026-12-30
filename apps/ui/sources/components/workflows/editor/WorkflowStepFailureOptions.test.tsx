import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { MACHINE_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { renderScreen } from '@/dev/testkit';
import {
  createWorkflowEditorDraft,
  type WorkflowEditorDraft,
} from '@/sync/domains/workflows/workflowEditorDraft';

import { WorkflowStepFailureOptions } from './WorkflowStepFailureOptions';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
);

const agent = {
  kind: 'step' as const,
  id: 'work',
  document: { text: 'Work', references: [], attachments: [] },
  input: [],
  result: { kind: 'text' as const },
};

function draftWith(blocks: readonly unknown[]): WorkflowEditorDraft {
  return createWorkflowEditorDraft({
    draftId: 'retry-draft',
    name: 'Retries',
    blocks: blocks as never,
  });
}

/** One block's retry options as Step options mounts them, holding the draft each change writes. */
async function renderRetry(initial: WorkflowEditorDraft, blockId: string) {
    let latest = initial;
    function Host() {
        const [draft, setDraft] = React.useState(initial);
        return (
            <WorkflowStepFailureOptions draft={draft} block={findWorkflowBlock(draft, blockId)!} testIDPrefix="options"
                onChange={(next) => { latest = next; setDraft(next); }} />
        );
    }
    const screen = await renderScreen(<Host />);
    return { screen, retry: () => (findWorkflowBlock(latest, blockId) as { retry?: unknown }).retry };
}

describe('the error branch of a step', () => {
  it('adds the first step of the branch and opens each of its steps', async () => {
    let latest = draftWith([agent]);
    const opened: string[] = [];
    function Host() {
      const [draft, setDraft] = React.useState(latest);
      return <WorkflowStepFailureOptions draft={draft} block={findWorkflowBlock(draft, 'work')!} testIDPrefix="options"
        onChange={(next) => { latest = next; setDraft(next); }} onOpenBlock={(id) => { opened.push(id); }} />;
    }
    const branch = () => {
      const block = findWorkflowBlock(latest, 'work');
      return block?.kind === 'step' ? block.onFailure : undefined;
    };
    const screen = await renderScreen(<Host />);
    await screen.pressByTestIdAsync('options-add-failure-step');
    const first = branch()!.steps![0]!.id;
    expect(branch()).toMatchObject({ then: 'stop', steps: [{ kind: 'step' }] });
    expect(opened).toEqual([first]);
    await screen.pressByTestIdAsync('options-add-failure-step');
    expect(branch()!.steps!.map((step) => step.id)).toEqual([first, opened[1]]);
    await screen.pressByTestIdAsync(`options-failure-step-${first}`);
    expect(opened).toEqual([first, opened[1], first]);
    await screen.unmount();
  });
});

describe('retry consent beside Attempts (F18)', () => {
  it('asks before an Agent step repeats its work, and never grants consent from the Attempts number', async () => {
    const { screen, retry } = await renderRetry(draftWith([agent]), 'work');
    // Retries are off and say why; the number field waits for consent.
    expect(screen.findByTestId('options-retry.increment')).toBeNull();
    expect(screen.findByTestId('options-retry-allow')).not.toBeNull();
    await screen.pressByTestIdAsync('options-retry-allow');
    expect(retry()).toEqual({ maxAttempts: 2, allowSideEffects: true });
    expect(screen.findByTestId('options-retry.increment')?.props.accessibilityLabel).toBe('common.increase workflows.stepFailure.attempts');
    await screen.pressByTestIdAsync('options-retry.increment');
    expect(retry()).toEqual({ maxAttempts: 3, allowSideEffects: true });
    await screen.pressByTestIdAsync('options-retry-off');
    expect(retry()).toBeUndefined();
    await screen.unmount();
  });

  it('keeps an unconsented retry unconsented when its Attempts change, and offers consent beside it', async () => {
    const { screen, retry } = await renderRetry(
      draftWith([{ ...agent, retry: { maxAttempts: 3 } }]),
      'work',
    );
    await screen.pressByTestIdAsync('options-retry.increment');
    expect(retry()).toEqual({ maxAttempts: 4 });
    await screen.pressByTestIdAsync('options-retry-allow');
    expect(retry()).toEqual({ maxAttempts: 4, allowSideEffects: true });
    await screen.unmount();
  });

  it('lets a retry-safe Action repeat without asking', async () => {
    const { screen, retry } = await renderRetry(
      draftWith([
        {
          kind: 'action',
          id: 'list',
          actionId: MACHINE_LIST_ACTION_ID_V1,
          input: {},
        },
      ]),
      'list',
    );
    expect(screen.findByTestId('options-retry-allow')).toBeNull();
    // One attempt is no retry: the stepper cannot go below it, and going back to it removes the field.
    expect(screen.findByTestId('options-retry.decrement')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('options-retry.increment');
    await screen.pressByTestIdAsync('options-retry.increment');
    expect(retry()).toEqual({ maxAttempts: 3 });
    await screen.pressByTestIdAsync('options-retry.decrement');
    await screen.pressByTestIdAsync('options-retry.decrement');
    expect(retry()).toBeUndefined();
    await screen.unmount();
  });
});
