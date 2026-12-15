import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { projectWorkflowTriggerEvents } from './workflowTriggerDraft';

afterEach(standardCleanup);

// A session event's filter facts only decide whether it matches; a run never receives them, so the
// trigger's details and a step's Input (fed by the trigger event projection) both say it passes no values.
it('says a session trigger passes no values to its steps, as the step Input list does', async () => {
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
        inputs={[]}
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
    expect(text).toContain(t('workflows.run.stepIo.triggerNoPayload'));
    expect(text).not.toContain('Changed Files');
    expect(text).not.toContain('Context Usage Percent');
  } finally {
    await screen.unmount();
  }
});
