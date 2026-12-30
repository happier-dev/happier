import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { WorkflowStepIoFrame } from '../editor/stepIo/WorkflowStepIoOverlay';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { projectWorkflowTriggerEvents } from './workflowTriggerDraft';

afterEach(standardCleanup);

// Turn completion does not expose a browsable Event payload.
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

it.each(['parentTurnCompleted', 'userActionRequired'] as const)('names the specific turn in the details chip for %s', async event => {
  const screen = await renderScreen(
    <WorkflowTriggerSection testIDPrefix="session-input" set={null} presentation="sentence" status="ready"
      draft={{ adds: [{ clientId: 'exact-turn', trigger: {
        kind: 'sessionLifecycle', enabled: true, events: [event],
        subject: { kind: 'session', serverId: 'srv_00000000000000000000000000000000', sessionId: 'session' },
        policy: { kind: 'currentTurn', sourceTurnId: 'turn' },
      } }], updates: {}, removes: [] }}
      onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={null} whereSummary={null} inputs={[]} />,
  );
  try {
    const chip = screen.findHostByTestId('session-input-sentence-trigger:new:exact-turn-detail');
    expect(chip!.findAll(node =>
      node.children.includes(t('workflows.triggers.card.howOftenKind.thisTurn').toLocaleLowerCase()))).not.toHaveLength(0);
    await screen.pressByTestIdAsync('session-input-sentence-trigger:new:exact-turn-detail');
    const frame = screen.findAllByType(WorkflowStepIoFrame).find(node =>
      node.props.testID === 'session-input-sentence-trigger:new:exact-turn-detail-step-io');
    expect(frame).toBeDefined();
    if (event === 'userActionRequired') {
      expect(frame?.props.inputPane).not.toBeNull();
    } else {
      expect(frame?.props.inputPane).toBeNull();
    }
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
