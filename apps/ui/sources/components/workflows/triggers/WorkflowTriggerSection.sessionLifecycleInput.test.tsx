import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { projectWorkflowTriggerEvents } from './workflowTriggerDraft';

afterEach(standardCleanup);

// Lifecycle match facts are not a browsable Event payload. Declared Workflow inputs are separate.
it.each([
  { label: 'without declared inputs', inputs: [] },
  { label: 'with a declared source Session input', inputs: [{ name: 'sourceSessionId', valueType: 'string' as const, required: true }] },
])('keeps lifecycle match facts out of the Event payload picker $label', async ({ inputs }) => {
  let latestDraft: React.ComponentProps<
    typeof WorkflowTriggerSection
  >['draft'] = { adds: [], updates: {}, removes: [] };
  function Editor() {
    const [draft, setDraft] = React.useState(latestDraft);
    latestDraft = draft;
    return (
      <WorkflowTriggerSection
        testIDPrefix="session-input"
        set={null}
        presentation="sentence"
        draft={draft}
        onChangeDraft={setDraft}
        status="ready"
        onRetry={() => {}}
        whereTarget={{ machineId: 'target-machine', directory: '/work' }}
        whereSummary={null}
        inputs={inputs}
      />
    );
  }
  const screen = await renderScreen(<Editor />);
  try {
    const menu = () =>
      screen
        .findAllByType(DropdownMenu)
        .find(
          (node) =>
            node.props.testID === 'session-input-sentence-add-trigger-menu',
        )!;
    await act(async () => {
      menu().props.onOpenChange(true);
    });
    await act(async () => {
      menu().props.onSelect('session:turnEnds');
    });
    expect(latestDraft.adds).toHaveLength(1);
    const detail = `session-input-sentence-trigger:new:${latestDraft.adds[0]!.clientId}-detail`;
    expect(screen.findHostByTestId(`${detail}-step-io`)).not.toBeNull();

    expect(
      projectWorkflowTriggerEvents(null, latestDraft).triggerEvents,
    ).toEqual([]);
    const text = screen.getTextContent();
    const destination = screen.findHostByTestId(`${detail}-destination`);
    expect(destination).not.toBeNull();
    expect(destination!.findAll((node) =>
      node.children.includes(t('automations.detail.trigger.sourceSession')),
    ).length).toBeGreaterThan(0);
    expect(text).not.toContain('Changed Files');
    expect(text).not.toContain('Context Usage Percent');
  } finally {
    await screen.unmount();
  }
});

it('asks for the source Session only when a trigger in the set does not bring it', async () => {
  function Editor() {
    const [draft, setDraft] = React.useState<React.ComponentProps<typeof WorkflowTriggerSection>['draft']>({ adds: [], updates: {}, removes: [] });
    return (
      <WorkflowTriggerSection testIDPrefix="session-input" set={null} presentation="sentence" draft={draft} onChangeDraft={setDraft}
        status="ready" onRetry={() => {}} whereTarget={{ machineId: 'target-machine', directory: '/work' }} whereSummary={null}
        inputs={[{ name: 'sourceSessionId', valueType: 'string', required: true }, { name: 'tone', valueType: 'string', required: true }]} />
    );
  }
  const screen = await renderScreen(<Editor />);
  const add = async (start: string) => {
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'session-input-sentence-add-trigger-menu')!;
    await act(async () => { menu().props.onOpenChange(true); });
    await act(async () => { menu().props.onSelect(start); });
  };
  const asksFor = (name: string) => screen.findHostByTestId(`session-input-trigger-input-${name}`) !== null;
  try {
    await add('session:turnEnds');
    await vi.waitFor(() => expect(asksFor('tone')).toBe(true));
    expect(asksFor('sourceSessionId')).toBe(false);
    await add('schedule');
    await vi.waitFor(() => expect(asksFor('sourceSessionId')).toBe(true));
  } finally {
    await screen.unmount();
  }
});
