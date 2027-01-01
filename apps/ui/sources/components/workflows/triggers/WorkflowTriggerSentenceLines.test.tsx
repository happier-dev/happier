import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { buildTriggerDefinition, type TriggerWhenValue } from './sessionTriggerForm';
import { formatSessionLifecycleScope } from './formatTriggerSummary';
import { buildWorkflowTriggerStartOptions, type WorkflowTriggerEventOption } from './workflowTriggerStarts';

vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    { maxHeight: 640, maxWidth: 600, placement: 'bottom' },
  ),
);
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    { maxHeight: 640, maxWidth: 600, placement: 'bottom' },
  ),
);

const phoneWindow = vi.hoisted(() => ({ on: false }));
// Window size is an environment adapter: a test may present a phone-sized window; otherwise the real reading stands.
vi.mock('@/utils/platform/useViewportClass', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/utils/platform/useViewportClass')>();
  return { ...original, useViewportClass: () => (phoneWindow.on ? 'compact' : original.useViewportClass()) };
});

const { WorkflowFieldPair } = await import('../editor/WorkflowStepDataEditor');
const { WorkflowSentenceRowsContext, WorkflowSentenceWhenHeadingContext } = await import('../sentence/WorkflowSentenceChip');
const { WorkflowTriggerSentenceLines } = await import('./WorkflowTriggerSentenceLines');
const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
const { TriggerPluginEventRows } = await import('./TriggerPluginEventRows');
const { FloatingOverlay } = await import('@/components/ui/overlays/FloatingOverlay');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

afterEach(standardCleanup);

it('names the Machine a saved session trigger listens on', async () => {
  const { storage } = await import('@/sync/domains/state/storage');
  const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const previous = storage.getState();
  storage.setState({ machineListByServerId: { home: [createMachineFixture({ id: 'oven-machine',
    metadata: createMachineMetadataFixture({ host: 'oven', displayName: 'Bakery laptop' }) })] }, machineListStatusByServerId: { home: 'idle' } });
  const screen = await renderScreen(<WorkflowTriggerBlock testID="habit" title="A session finishes a turn" enabled incomplete={false}
    when={{ kind: 'turnEnds', subject: { kind: 'machine', serverId: 'home', machineId: 'oven-machine' } }}
    startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}} machineId={null} serverId="home" />);
  try {
    expect(screen.getTextContent()).toContain('Bakery laptop');
  } finally {
    await screen.unmount();
    storage.setState(previous, true);
  }
});

describe('editing a sentence trigger filter', () => {
  it.each([false, true])('keeps its open editor and unfinished clause through completion changes (rows: %s)', async (rows) => {
    let current: TriggerWhenValue = {
      kind: 'turnEnds', subject: { kind: 'project', serverId: 'portable-home', projectKey: 'project-one' },
    };
    function Habit() {
      const [when, setWhen] = React.useState<TriggerWhenValue>(current);
      current = when;
      const incomplete = buildTriggerDefinition({ when, enabled: true, sessionId: null }) === null;
      const scope = formatSessionLifecycleScope(when.kind === 'turnEnds' ? when.subject : undefined);
      return (
        <WorkflowSentenceRowsContext.Provider value={rows}>
          <WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]} onAdd={() => {}}
            onStartsOpenChange={() => {}} editable={false}
            lines={[{ key: 'habit', startId: null, startTitle: 'A session finishes a turn',
              detail: scope.title, detailWord: scope.word, enabled: true, incomplete,
              onSelectStart: () => {}, onRemove: () => {},
              renderRows: () => <WorkflowTriggerBlock testID="habit" title="A session finishes a turn"
                when={when} enabled incomplete={incomplete} startOptions={[]} onSelectStart={() => {}}
                onChangeWhen={setWhen} onRemove={() => {}} machineId={null} serverId={null} />,
            }]} />
        </WorkflowSentenceRowsContext.Provider>
      );
    }
    const screen = await renderScreen(<Habit />);
    try {
      expect(buildTriggerDefinition({ when: current, enabled: true, sessionId: null })).not.toBeNull();
      await screen.pressByTestIdAsync('p-sentence-trigger:habit-detail');
      expect(screen.findByTestId('p-sentence-trigger:habit-detail-step-io')).not.toBeNull();
      await screen.pressByTestIdAsync('automation-event-filter-add-clause');
      expect(current).toMatchObject({ filterInvalid: true });
      expect(screen.findByTestId('habit')).not.toBeNull();
      const valueID = 'automation-event-filter-clause-draft-0-value';
      expect(screen.findByTestId(valueID)).not.toBeNull();
      await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
      await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-option-/changedFiles');
      await screen.pressByTestIdAsync(`${valueID}:true`);
      expect(buildTriggerDefinition({ when: current, enabled: true, sessionId: null })).toMatchObject({
        filter: { v: 1, all: [{ field: '/changedFiles', op: 'eq', value: true }] },
      });
      expect(screen.findByTestId('habit')).not.toBeNull();
      expect(screen.findByTestId(`${valueID}:true`)?.props.accessibilityState?.checked).toBe(true);
      // Becoming incomplete again must keep the same editable operand, rather than recreating the editor.
      await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
      await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-option-/launchProfileId');
      expect(current).toMatchObject({ filterInvalid: true });
      expect(screen.findByTestId('habit')).not.toBeNull();
      expect(screen.findByTestId(valueID)?.props.value).toBe('');
    } finally { await screen.unmount(); }
  });
});

it('finds the triggers a webhook delivers by “webhook” and “address”', async () => {
  const event = (localId: string, title: string, webhook: boolean): WorkflowTriggerEventOption => ({
    eventRef: { pluginId: 'acme.forge', localId }, title, pluginName: 'Acme',
    automation: { v: 1, eligible: true, source: { sourceContractVersion: 1, sourceConfigSchema: { type: 'object' },
      setupActionRef: { pluginId: 'acme.forge', localId: 'setup' },
      supportedObservationTransports: [webhook ? 'durablePush' : 'checkpointedPull'],
      ...(webhook ? { webhookContributionRef: { pluginId: 'acme.forge', localId: 'hook' } } : {}) } },
  });
  const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" lines={[]} onAdd={() => {}}
    onStartsOpenChange={() => {}} editable
    startOptions={buildWorkflowTriggerStartOptions([event('pushed', 'Repository pushed', true), event('polled', 'Report ready', false)])} />);
  try {
    const menu = screen.findAllByType(DropdownMenu).find((node) => node.props.testID === 'p-sentence-add-trigger-menu')!;
    await act(async () => { menu.props.onOpenChange(true); });
    expect(screen.getTextContent()).toContain('Repository pushed');
    expect(screen.getTextContent()).toContain('Report ready');
    const search = screen.root.findAll((node) => typeof node.props.onChangeText === 'function')[0]!;
    for (const word of ['webhook', 'address']) {
      await act(async () => { search.props.onChangeText(word); });
      expect(screen.getTextContent()).toContain('Repository pushed');
      expect(screen.getTextContent()).not.toContain('Report ready');
    }
  } finally { await screen.unmount(); }
});

it('starts without "When" under a heading that says it', async () => {
  const lines = (headed: boolean, schedule: boolean) => <WorkflowSentenceWhenHeadingContext.Provider value={headed}>
    <WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]} onAdd={() => {}} onStartsOpenChange={() => {}} editable
      lines={schedule ? [{ key: 'nightly', startId: 'schedule', startTitle: 'On a schedule', detail: null, enabled: true, incomplete: false,
        onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null }] : []} />
  </WorkflowSentenceWhenHeadingContext.Provider>;
  for (const schedule of [true, false]) {
    const plain = await renderScreen(lines(false, schedule));
    expect(plain.getTextContent().toLowerCase()).toContain('when');
    await plain.unmount();
    const headed = await renderScreen(lines(true, schedule));
    expect(headed.getTextContent().toLowerCase()).toContain(schedule ? 'on a schedule' : 'run now');
    expect(headed.getTextContent().toLowerCase()).not.toContain('when');
    await headed.unmount();
  }
});

it('collapses the Input tab for a schedule and retains that trigger’s Settings and Output', async () => {
  const screen = await renderScreen(
    <WorkflowSentenceRowsContext.Provider value>
      <WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]} onAdd={() => {}}
        onStartsOpenChange={() => {}} editable={false}
        lines={[{ key: 'schedule', startId: null, startTitle: 'On a schedule', detail: 'Weekdays', enabled: true,
          incomplete: false, payloadless: true, onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null }]}
      />
    </WorkflowSentenceRowsContext.Provider>,
  );
  const editor = 'p-sentence-trigger:schedule-detail-step-io';
  try {
    await screen.pressByTestIdAsync('p-sentence-trigger:schedule-detail');
    expect(screen.findHostByTestId(`${editor}-tabs:settings`)).not.toBeNull();
    expect(screen.findHostByTestId(`${editor}-tabs:input`)).toBeNull();
    expect(screen.findHostByTestId(`${editor}-tabs:output`)).not.toBeNull();
  } finally { await screen.unmount(); }
});

it('offers a schedule’s Repeats as one menu when a phone opens it from the canvas sentence', async () => {
  phoneWindow.on = true;
  const when: TriggerWhenValue = { kind: 'schedule', schedule: { repeat: 'daily', hour: 9, minute: 0, day: 1 }, expression: '0 9 * * *', timezone: null };
  const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]}
    onAdd={() => {}} onStartsOpenChange={() => {}} editable
    lines={[{ key: 'schedule', startId: null, startTitle: 'On a schedule', detail: 'every day at 9:00 AM',
      enabled: true, incomplete: false, payloadless: true, onSelectStart: () => {}, onRemove: () => {},
      renderRows: () => <WorkflowTriggerBlock testID="daily" title="On a schedule" when={when} enabled incomplete={false}
        startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}} machineId={null} serverId={null} /> }]}
  />);
  try {
    await screen.pressByTestIdAsync('p-sentence-trigger:schedule-detail');
    expect(screen.findHostByTestId('daily-repeat.trigger')).not.toBeNull();
    expect(screen.findHostByTestId('daily-repeat:weekly')).toBeNull();
  } finally {
    await screen.unmount();
    phoneWindow.on = false;
  }
});

it('heads a trigger’s editor with the trigger’s own sentence and reads its destination on the card’s label track', async () => {
  const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]}
    onAdd={() => {}} onStartsOpenChange={() => {}} editable={false}
    lines={[{ key: 'schedule', startId: null, startTitle: 'On a schedule', sentence: 'Weekdays at 09:00', detail: 'Weekdays at 09:00',
      enabled: true, incomplete: false, payloadless: true, onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null }]}
  />);
  try {
    await screen.pressByTestIdAsync('p-sentence-trigger:schedule-detail');
    const editor = screen.findByTestId('p-sentence-trigger:schedule-detail-step-io');
    expect(editor?.findAll((node) => node.props.children === 'Weekdays at 09:00').length).toBeGreaterThan(0);
    expect(editor?.findAll((node) => node.props.children === 'On a schedule')).toHaveLength(0);
    const rows = screen.root.findAllByType(WorkflowFieldPair).map((row) => row.props.label);
    expect(rows).toContain(t('workflows.sentence.rows.do'));
  } finally { await screen.unmount(); }
});

it('shows the fixed Workflow destination in a trigger’s Settings without an action control', async () => {
  const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]}
    onAdd={() => {}} onStartsOpenChange={() => {}} editable={false}
    lines={[{ key: 'schedule', startId: null, startTitle: 'On a schedule', detail: 'Weekdays', enabled: true,
      incomplete: false, payloadless: true, onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null }]}
  />);
  try {
    await screen.pressByTestIdAsync('p-sentence-trigger:schedule-detail');
    const destination = screen.findByTestId('p-sentence-trigger:schedule-detail-destination');
    expect(destination).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('workflows.inputs.runSheetTitle'));
    expect(destination?.props.onPress).toBeUndefined();
  } finally { await screen.unmount(); }
});

it('opens a Run-origin trigger without an editable start in the shared inspector', async () => {
  const when: TriggerWhenValue = { kind: 'runLifecycle', source: { kind: 'workflow_run', runId: 'source-run' }, condition: 'terminal' };
  const setEnabled = vi.fn();
  const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]}
    onAdd={() => {}} onStartsOpenChange={() => {}} editable
    lines={[{ key: 'run', startId: null, startTitle: 'When the run ends', detail: null, enabled: true,
      incomplete: false, onSelectStart: () => {}, onRemove: () => {},
      renderRows: () => <WorkflowTriggerBlock testID="run" title="When the run ends" when={when} enabled incomplete={false}
        startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}} onToggleEnabled={setEnabled}
        machineId={null} serverId={null} /> }]} />);
  const trigger = 'p-sentence-trigger:run-detail';
  try {
    await screen.pressByTestIdAsync(trigger);
    expect(screen.findHostByTestId(`${trigger}-step-io`)).not.toBeNull();
    expect(screen.findByTestId('run-title')).toBeNull();
    const toggle = screen.findByTestId('run-toggle');
    expect(toggle).not.toBeNull();
    await act(async () => toggle?.props.onValueChange(false));
    expect(setEnabled).toHaveBeenCalledOnce();
  } finally { await screen.unmount(); }
});

it('names a trigger once and shows no Input until its event declares fields', async () => {
  const when: TriggerWhenValue = { kind: 'turnEnds' };
  const Line = ({ fields }: Readonly<{ fields: boolean }>) => <WorkflowTriggerSentenceLines testIDPrefix="p" startOptions={[]}
    onAdd={() => {}} onStartsOpenChange={() => {}} editable={false}
    lines={[{ key: 'event', startId: null, startTitle: 'File arrived in folder', detail: 'Inbox', enabled: true, incomplete: false,
      readInputSchema: () => fields ? { type: 'object', properties: { path: { type: 'string', title: 'Path' } } } : null,
      onSelectStart: () => {}, onRemove: () => {},
      renderRows: () => <WorkflowTriggerBlock testID="event" title="File arrived in folder" when={when} enabled incomplete={false}
        startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}} onToggleEnabled={() => {}}
        machineId={null} serverId={null} /> }]} />;
  const editor = 'p-sentence-trigger:event-detail-step-io';
  const screen = await renderScreen(<Line fields={false} />);
  try {
    await screen.pressByTestIdAsync('p-sentence-trigger:event-detail');
    expect(screen.findHostByTestId(`${editor}-input-pane`)).toBeNull();
    // The surface's head names it; the rows keep the switch without a second title.
    expect(screen.findByTestId('event-title')).toBeNull();
    expect(screen.findByTestId('event-toggle')).not.toBeNull();
    await screen.update(<Line fields />);
    expect(screen.findHostByTestId(`${editor}-input-pane`)).not.toBeNull();
    expect(screen.getTextContent()).toContain('Path');
  } finally { await screen.unmount(); }
});

describe('the sentence When clause as labelled rows (phone builder sheet)', () => {
  it('puts a workflow with no trigger on the When row, with its add chip in that row', async () => {
    const screen = await renderScreen(
      <WorkflowSentenceRowsContext.Provider value>
        <WorkflowTriggerSentenceLines
          testIDPrefix="p"
          lines={[]}
          startOptions={[]}
          onAdd={() => {}}
          onStartsOpenChange={() => {}}
          editable
        />
      </WorkflowSentenceRowsContext.Provider>,
    );
    const whenRows = screen
      .findAllByType(WorkflowFieldPair)
      .filter((pair) => pair.props.label === t('workflows.sentence.rows.when'));
    expect(whenRows).toHaveLength(1);
    expect(
      whenRows[0]!.findAll(
        (node) => node.props.testID === 'p-sentence-add-trigger',
      ).length,
    ).toBeGreaterThan(0);
  });

  // NF-29: after "When" the start reads in sentence case ("When a session finishes a turn"); a name keeps its capitals.
  it('lowers a leading article after When but keeps an acronym', async () => {
    const line = (key: string, startTitle: string) => ({ key, startId: null, startTitle, detail: null, enabled: true,
      incomplete: false, onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null });
    const screen = await renderScreen(
      <WorkflowTriggerSentenceLines
        testIDPrefix="p"
        lines={[line('a', 'A session finishes a turn'), line('b', 'CI fails')]}
        startOptions={[]}
        onAdd={() => {}}
        onStartsOpenChange={() => {}}
        editable={false}
      />,
    );
    const label = (key: string) => screen.findAll((node) => node.props.testID === `p-sentence-trigger:${key}-start`)[0]?.props.label;
    expect(label('a')).toBe('a session finishes a turn');
    expect(label('b')).toBe('CI fails');
  });

  // MF-4: an Event's setup opened from the detail chip is the popover's own step, as in the Link sheet, never a
  // card nested under the trigger's When (which would repeat the Event it sets up).
  it('keeps Event setup closed until a Machine is chosen, then comes back on Cancel', async () => {
    const eventRef = { pluginId: 'acme.deploy', localId: 'released' };
    const build = (machineId: string | null) => (
      <WorkflowTriggerSentenceLines
        testIDPrefix="p"
        lines={[{ key: 'e', startId: null, startTitle: 'Released', detail: null, enabled: true, incomplete: true,
          onSelectStart: () => {}, onRemove: () => {}, renderRows: () => (
            <WorkflowTriggerBlock testID="b" title="Released" when={{ kind: 'pluginEvent', value: null, eventRef }}
              enabled incomplete startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}}
              machineId={machineId} serverId={null} />
          ) }]}
        startOptions={[]}
        onAdd={() => {}}
        onStartsOpenChange={() => {}}
        editable={false}
      />
    );
    const screen = await renderScreen(build(null));
    try {
      await screen.pressByTestIdAsync('p-sentence-trigger:e-detail');
      expect(screen.findByTestId('b-toggle')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('automations.form.trigger.eventCatalogNeedsMachine'));
      expect(screen.findAllByType(TriggerPluginEventRows)[0]!.props.editing).toBe(false);
      expect(screen.findByTestId('automation-plugin-event-cancel')).toBeNull();
      await screen.update(build('studio'));
      await screen.pressByTestIdAsync('b-configure-event');
      const rows = screen.findAllByType(TriggerPluginEventRows)[0]!;
      expect(rows.props.editing).toBe(true);
      // The step replaces the trigger's rows: no switch, no When above it, and no floating card around its own.
      expect(screen.findByTestId('b-toggle')).toBeNull();
      expect(screen.findAllByType(FloatingOverlay).filter((overlay) => overlay.findAllByType(TriggerPluginEventRows).length > 0
        && overlay.findAllByType(FloatingOverlay).length > 1)).toHaveLength(0);
      await act(async () => rows.props.onEditingChange(false));
      expect(screen.findByTestId('b-toggle')).not.toBeNull();
    } finally { await screen.unmount(); }
  });
});

it('lets the Folder Watch machine prerequisite wrap in the Source field', async () => {
  const screen = await renderScreen(
    <WorkflowTriggerBlock testID="folder" title="Folder Watch"
      when={{ kind: 'pluginEvent', value: null, eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1 }}
      enabled incomplete startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}}
      machineId={null} serverId={null} />,
  );
  try {
    const field = screen.findHostByTestId('folder-configure-event')!;
    const instruction = field.findAll(node => typeof node.type === 'string'
      && node.props.children === t('automations.form.trigger.eventCatalogNeedsMachine'));
    expect(instruction).toHaveLength(1);
    expect(instruction[0]!.props.numberOfLines).toBeUndefined();
  } finally { await screen.unmount(); }
});

it.each([
  [EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, 'ask'],
  [null, 'run'],
  [undefined, null],
] as const)('shows the configured Event approval choice (%s) with the source', async (defaultApprovalProfileId, choice) => {
  const eventRef = { pluginId: 'acme.deploy', localId: 'released' };
  const screen = await renderScreen(
    <WorkflowTriggerBlock testID="event" title="Event" when={{ kind: 'pluginEvent', value: {
      kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'source', sourceContractVersion: 1,
      sourceConfig: {}, displayLabel: 'Releases', filter: null, maximumObservationAgeMs: null,
      observationTransport: {
        kind: 'durablePush', webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookRoutingSourceInstanceId: 'source',
      }, defaultApprovalProfileId,
    } }} enabled incomplete={false} startOptions={[]} onSelectStart={() => {}}
      onChangeWhen={() => {}} onRemove={() => {}} machineId={null} serverId={null} />,
  );
  expect(screen.getTextContent()).toContain('Releases');
  if (choice === null) {
    expect(screen.getTextContent()).not.toContain(t('workflows.triggers.guided.profile.stranger.title'));
  } else {
    expect(screen.getTextContent()).toContain(t(`workflows.triggers.guided.profile.stranger.${choice}`));
  }
});

it('keeps the end of configured Folder Watch paths visible in their Source fields', async () => {
  const parent = '/srv/processing/a-very-long-shared-folder-prefix-and-processing-location';
  const paths = [`${parent}/inbound`, `${parent}/outbound`];
  const screen = await renderScreen(
    <>
      {paths.map(path => (
        <WorkflowTriggerBlock key={path} testID={path} title="Folder Watch" when={{
          kind: 'pluginEvent',
          value: {
            kind: 'pluginEvent', enabled: true,
            eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1,
            sourceInstanceId: path, sourceContractVersion: 1, sourceConfig: { directoryPath: path },
            displayLabel: path, filter: null, maximumObservationAgeMs: null,
            observationTransport: {
              kind: 'checkpointedPull',
              watcherMaterializationRef: {
                pluginId: FOLDER_FILE_ARRIVED_EVENT_REF_V1.pluginId, machineId: 'studio', materializationId: 'watcher',
              },
            },
          },
        }} enabled incomplete={false} startOptions={[]} onSelectStart={() => {}}
          onChangeWhen={() => {}} onRemove={() => {}} machineId="studio" serverId={null} />
      ))}
    </>,
  );
  try {
    for (const path of paths) {
      const field = screen.findHostByTestId(`${path}-configure-event`)!;
      expect(field.props.accessibilityLabel).toContain(path);
      expect(field.findAll(node => typeof node.type === 'string'
        && node.props.numberOfLines === 1 && node.props.ellipsizeMode === 'head')).toHaveLength(1);
    }
  } finally { await screen.unmount(); }
});

describe('an Event trigger set up in flow (Steps card)', () => {
  it.each([
    { name: 'a regular Event', eventRef: { pluginId: 'acme.deploy', localId: 'released' }, folderSetup: false },
    { name: 'a new Folder Watch', eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1, folderSetup: true },
  ])('replaces the trigger rows with setup for $name, and restores them on Cancel', async ({ eventRef, folderSetup }) => {
    const screen = await renderScreen(
      <WorkflowTriggerBlock testID="b" title="Event trigger" when={{ kind: 'pluginEvent', value: null, eventRef }}
        enabled incomplete startOptions={[]} onSelectStart={() => {}} onChangeWhen={() => {}} onRemove={() => {}}
        machineId="studio" serverId={null} folderSetup={folderSetup} />,
    );
    try {
      if (!folderSetup) await screen.pressByTestIdAsync('b-configure-event');
      expect(screen.findByTestId('automation-plugin-event-cancel')).not.toBeNull();
      expect(screen.findByTestId('b-title')).toBeNull();
      expect(screen.findByTestId('b-starts')).toBeNull();
      expect(screen.findByTestId('b-toggle')).toBeNull();
      expect(screen.findByTestId('b-more')).toBeNull();
      expect(screen.findAllByType(FloatingOverlay)).toHaveLength(0);
      await screen.pressByTestIdAsync('automation-plugin-event-cancel');
      expect(screen.findByTestId('b-title')).not.toBeNull();
      expect(screen.findByTestId('b-more')).not.toBeNull();
      expect(screen.findByTestId('b-configure-event')).not.toBeNull();
    } finally { await screen.unmount(); }
  });
});
