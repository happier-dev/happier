import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';

import { renderScreen, type RenderScreenResult } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
// Navigation is the platform boundary; the picker's own catalog is what is read.
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const { WorkflowExamplesSection } = await import('./WorkflowExamplesSection');
const { HostCollection } = await import('@happier-dev/plugin-ui');

type Section = Readonly<{
  group: Readonly<{ key: string }> | null;
  items: readonly Readonly<{ key: string }>[];
}>;

/** The catalog arrives through the `workflow.starters.list` Action; its cards render once it settles. */
async function waitForExampleCards(screen: RenderScreenResult) {
  await vi.waitFor(() => expect(screen.findHostByTestId('workflow-examples:cards')).not.toBeNull());
}

describe('the full examples picker (#184 F2)', () => {
  it('groups the catalog by how each example starts, so an event starter is found with its kind, not last of all', async () => {
    const screen = await renderScreen(<WorkflowExamplesSection />);
    await waitForExampleCards(screen);
    const cards = screen
      .findAllByType(HostCollection)
      .find((node) => node.props.testID === 'workflow-examples:cards')!;
    const sections = cards.props.model.sections as readonly Section[];
    const groupOf = (key: string) =>
      sections.find((section) => section.items.some((item) => item.key === key))
        ?.group?.key;
    expect(sections.map((section) => section.group?.key)).toEqual([
      'runNow',
      'schedule',
      'event',
    ]);
    expect(groupOf('ask-once')).toBe('runNow');
    expect(groupOf('morning-digest')).not.toBe('event');
    expect(groupOf('investigate-new-sentry-issue')).toBe('event');
    // Every example is still offered once.
    expect(sections.flatMap((section) => section.items).length).toBe(
      WORKFLOW_STARTER_EXAMPLES_V1.length,
    );
  });

  it('narrows the catalog from its search field by name and description', async () => {
    const screen = await renderScreen(<WorkflowExamplesSection />);
    await waitForExampleCards(screen);
    await act(async () => screen.changeTextByTestId('workflow-examples:search', 'sentry'));
    const narrowedKeys = () => {
      const cards = screen
        .findAllByType(HostCollection)
        .find((node) => node.props.testID === 'workflow-examples:cards')!;
      return (cards.props.model.sections as readonly Section[]).flatMap(
        (section) => section.items.map((item) => item.key),
      );
    };
    // Two starters mention Sentry: the issue investigation and the check-first regression starter.
    await vi.waitFor(() => expect([...narrowedKeys()].sort()).toEqual(['check-first-sentry-regression', 'investigate-new-sentry-issue']));
  });

  it('offers the maintenance and Task-work starters side by side, in the start group they belong to (lab rule:v:template)', async () => {
    const screen = await renderScreen(<WorkflowExamplesSection />);
    await waitForExampleCards(screen);
    const cards = screen
      .findAllByType(HostCollection)
      .find((node) => node.props.testID === 'workflow-examples:cards')!;
    const sections = cards.props.model.sections as readonly Section[];
    const groupOf = (key: string) =>
      sections.find((section) => section.items.some((item) => item.key === key))
        ?.group?.key;
    // The labelled queue starts from a Task event. The other examples run when asked.
    expect(groupOf('work-a-labelled-queue')).toBe('event');
    expect(groupOf('fix-an-incident')).toBe('runNow');
    expect(groupOf('work-through-a-job')).toBe('runNow');
    expect(groupOf('daily-self-repair')).toBe('runNow');
    expect(groupOf('repo-hygiene-sweep')).toBe('runNow');
  });
});
