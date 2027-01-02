import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Modal } from '@/modal';
import { t } from '@/text';

import { WorkflowTriggerBlock } from './WorkflowTriggerBlock';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { createWorkflowTriggerIncompleteSeed, REPOSITORY_PULL_REQUEST_EVENT_REF } from './workflowTriggerStarts';

afterEach(standardCleanup);

const nativeEvent = {
  key: 'presence',
  kind: 'machine',
  machineId: 'event-machine',
  event: 'online',
  sourceRevision: 1,
  occurredAt: 10,
  coverage: 'live',
} as const;

it.each(['schedule', 'session:turnEnds'])('opens the Settings of a newly added %s trigger', async (start) => {
  let latestDraft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { adds: [], updates: {}, removes: [] };
  function Editor() {
    const [draft, setDraft] = React.useState(latestDraft);
    latestDraft = draft;
    return <WorkflowTriggerSection testIDPrefix="add-start" set={null} presentation="sentence"
      draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
      whereTarget={{ machineId: 'target-machine', directory: '/work' }} whereSummary={null} inputs={[]} />;
  }
  const screen = await renderScreen(<Editor />);
  const menu = () => screen.findAllByType(DropdownMenu)
    .find(node => node.props.testID === 'add-start-sentence-add-trigger-menu')!;
  await act(async () => { menu().props.onOpenChange(true); });
  await act(async () => { menu().props.onSelect(start); });
  expect(latestDraft.adds).toHaveLength(1);
  const detail = `add-start-sentence-trigger:new:${latestDraft.adds[0]!.clientId}-detail`;
  expect(screen.findHostByTestId(`${detail}-step-io`)).not.toBeNull();
  expect(screen.findHostByTestId(`${detail}-destination`)).not.toBeNull();
  if (start === 'schedule') expect(screen.findHostByTestId('add-start-trigger-runs-on')).not.toBeNull();
});

it.each(['card', 'sentence'] as const)('sets up a pull request trigger of a repository file with the repository of its checkout (%s)', async (presentation) => {
  const prefix = presentation === 'sentence' ? 'repo-sentence-add-trigger-menu' : 'repo-triggers-add-menu';
  function Editor() {
    const [draft, setDraft] = React.useState<React.ComponentProps<typeof WorkflowTriggerSection>['draft']>({ adds: [], updates: {}, removes: [] });
    return <WorkflowTriggerSection testIDPrefix="repo" set={null} {...(presentation === 'sentence' ? { presentation } : {})}
      startContext={{ repositoryFile: { githubRepository: 'acme/shop' } }}
      draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
      whereTarget={{ machineId: 'target-machine', directory: '/work' }} whereSummary={null} inputs={[]} />;
  }
  const screen = await renderScreen(<Editor />);
  const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === prefix)!;
  expect(menu().props.items.map((item: { title: string }) => item.title)).toEqual([
    t('workflows.triggers.card.schedule'), t('workflows.destination.repository.pullRequestStart')]);
  await act(async () => { menu().props.onOpenChange(true); });
  await act(async () => { menu().props.onSelect(menu().props.items[1].id); });
  const block = screen.findAllByType(WorkflowTriggerBlock)[0]!;
  expect(block.props.initialEventSeed).toEqual({ eventRef: REPOSITORY_PULL_REQUEST_EVENT_REF, setupInput: { repository: 'acme/shop' } });
  expect(screen.getTextContent()).toContain(t('workflows.destination.repository.pullRequestNote'));
});

const literal = (value: JsonValue) => ({ kind: 'literal' as const, value });
const savedQuery = { ownerAccountId: 'data-owner', rowId: 'paid-query', revision: 3 };
const statement = { operation: 'statement.run', mode: 'read', savedQuery, parameters: [] };
const viewRef = { artifactId: 'paid-view', revision: { headerVersion: 1, bodyVersion: 2 } };

it.each([
  ['a saved question', 'schedule', DATABASE_STATEMENT_RUN_ACTION_ID_V1, Object.fromEntries(Object.entries(statement).map(([key, value]) => [key, literal(value)]))],
  ['a saved question run by an event', 'session:turnEnds', DATABASE_STATEMENT_RUN_ACTION_ID_V1, Object.fromEntries(Object.entries(statement).map(([key, value]) => [key, literal(value)]))],
  ['a saved question behind Run an Action', 'schedule', 'action.invoke', { action: literal({ pluginId: 'happier.database', localId: 'statement/run' }), input: literal(statement) }],
  ['a Board digest', 'schedule', REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: literal('board-1') }],
  ['a saved View', 'schedule', 'happier.analytics-views/actions/read', { artifactId: literal('paid-view') }],
  ['the numbers an alert watches', 'schedule', 'happier.analytics-views/actions/read-series', { viewRef: literal(viewRef),
    range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } }],
] as const)('offers the cost of %s before it runs on its own (%s)', async (_name, start, actionId, input) => {
  const definition = { defaults: {}, blocks: [{ kind: 'action', id: 'query', actionId, input }] } as React.ComponentProps<typeof WorkflowTriggerSection>['definition'];
  const draft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { adds: [], updates: {}, removes: [] };
  function Editor() {
    const [current, setDraft] = React.useState(draft);
    return <WorkflowTriggerSection testIDPrefix="paid" set={null} presentation="sentence"
      draft={current} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
      whereTarget={{ machineId: 'target-machine', directory: '/work' }} whereSummary={null} inputs={[]} definition={definition} />;
  }
  const screen = await renderScreen(<Editor />);
  expect(screen.findByTestId('paid-trigger-query-estimate')).toBeNull();
  const menu = () => screen.findAllByType(DropdownMenu)
    .find(node => node.props.testID === 'paid-sentence-add-trigger-menu')!;
  await act(async () => { menu().props.onOpenChange(true); });
  await act(async () => { menu().props.onSelect(start); });
  expect(screen.findByTestId('paid-trigger-query-estimate')).not.toBeNull();
});

describe('a seeded Machine event whose trigger catalog has not resolved (WF-ACCEPT-1119 fix 5, 1119B fix 5)', () => {
  it.each(['sentence', 'card'] as const)(
    'names the seeded event in the When, never the catalog state; the reason reads once under the clause (%s)',
    async (presentation) => {
      const incomplete = createWorkflowTriggerIncompleteSeed({ nativeEvent })!;
      const screen = await renderScreen(
        <WorkflowTriggerSection
          testIDPrefix="b"
          set={null}
          {...(presentation === 'sentence' ? { presentation } : {})}
          draft={{ adds: [], updates: {}, removes: [] }}
          onChangeDraft={vi.fn()}
          status="ready"
          onRetry={vi.fn()}
          stepsUnsaved
          whereTarget={{ machineId: nativeEvent.machineId, directory: '~' }}
          whereSummary={null}
          inputs={[]}
          incomplete={{ state: incomplete, onChange: vi.fn() }}
        />,
      );
      const clientId = incomplete.pending[0]!.clientId;
      const title =
        presentation === 'sentence'
          ? screen.findAll((node) => node.props.testID === `b-sentence-trigger:new:${clientId}-start` && typeof node.props.label === 'string')[0]?.props.label
          : screen.findByTestId(`b-trigger:new:${clientId}-title`)?.props.children;
      // The When names what was seeded, as the event feed names it.
      expect(String(title).toLowerCase()).toBe(t('workflows.events.machineOnline', { machine: t('workflows.events.someMachine') }).toLowerCase());
      // The Machine has no listed name in this harness; the reason names it as the catalog owner does.
      const machine = t('machine.unnamedMachine');
      const reasons = [
        t('workflows.triggers.card.pluginTriggersLoading', { machine }),
        t('workflows.triggers.card.pluginTriggersUnavailable', { machine }),
        t('workflows.triggers.card.noPluginTriggersOn', { machine }),
      ];
      if (presentation === 'sentence') {
        expect(screen.findByTestId('b-triggers-pending-reason')).not.toBeNull();
        const text = screen.getTextContent();
        const shown = reasons.filter((reason) => text.includes(reason));
        expect(shown).toHaveLength(1);
        expect(text.split(shown[0]!).length - 1).toBe(1);
      }
    },
  );
});

it('keeps an unresolved event starter distinct from a scheduled workflow', async () => {
  const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
    eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-failed-v1' },
    setupInput: {},
  } })!;
  const screen = await renderScreen(
    <WorkflowTriggerSection
      testIDPrefix="example"
      set={null}
      draft={{ adds: [], updates: {}, removes: [] }}
      onChangeDraft={vi.fn()}
      status="ready"
      onRetry={vi.fn()}
      stepsUnsaved
      whereTarget={null}
      whereSummary={null}
      inputs={[]}
      incomplete={{ state: incomplete, onChange: vi.fn() }}
    />,
  );
  const clientId = incomplete.pending[0]!.clientId;
  expect(screen.findAllByTestId(`example-trigger:new:${clientId}-starts.trigger`).map(node => node.props.accessibilityLabel))
    .toContain(`${t('workflows.triggers.card.when')}: Pull request checks failed`);
});

it('names an unresolved Folder starter after closing its setup (LAB-PARITY D8)', async () => {
  const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
    eventRef: { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' },
    setupInput: {},
  } })!;
  const screen = await renderScreen(
    <WorkflowTriggerSection testIDPrefix="folder" set={null} draft={{ adds: [], updates: {}, removes: [] }}
      onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()} stepsUnsaved
      whereTarget={{ machineId: 'target-machine', directory: '/work' }} whereSummary={null}
      inputs={[]} incomplete={{ state: incomplete, onChange: vi.fn() }} />,
  );
  const clientId = incomplete.pending[0]!.clientId;
  await screen.pressByTestIdAsync('automation-plugin-event-cancel');
  expect(screen.findAllByTestId(`folder-trigger:new:${clientId}-starts.trigger`).map(node => node.props.accessibilityLabel))
    .toContain(`${t('workflows.triggers.card.when')}: ${t('workflows.triggers.summary.folderFileArrivedName')}`);
});

it('turns a configured Event draft on with its switch alone', async () => {
  const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
  const onChangeDraft = vi.fn();
  const screen = await renderScreen(
    <WorkflowTriggerSection
      testIDPrefix="observed" set={null}
      draft={{ adds: [{ clientId: 'folder', trigger: {
        kind: 'pluginEvent', enabled: false, eventRef: { pluginId: 'example.events', localId: 'document-added' },
        sourceInstanceId: 'folder', sourceContractVersion: 1, sourceConfig: { directoryPath: '/files/inbox' },
        displayLabel: '/files/inbox', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
          machineId: 'event-machine', pluginId: 'example.events', materializationId: 'document-watcher',
        } },
      } }], updates: {}, removes: [] }}
      onChangeDraft={onChangeDraft} status="ready" onRetry={vi.fn()} stepsUnsaved
      whereTarget={null} whereSummary={null} inputs={[]}
    />,
  );
  try {
    const change = screen.findByTestId('observed-trigger:new:folder-toggle')?.props.onValueChange;
    expect(typeof change).toBe('function');
    await act(async () => { change(true); });
    expect(confirm).not.toHaveBeenCalled();
    expect(onChangeDraft).toHaveBeenCalledOnce();
    expect(onChangeDraft).toHaveBeenCalledWith(expect.objectContaining({ adds: [expect.objectContaining({
      clientId: 'folder', trigger: expect.objectContaining({ enabled: true, sourceInstanceId: 'folder' }),
    })] }));
  } finally {
    confirm.mockRestore();
    await screen.unmount();
  }
});


it.each(['sentence', 'list'] as const)('opens the same trigger inspector with its declared Input from %s', async (entry) => {
  const screen = await renderScreen(
    <WorkflowTriggerSection
      testIDPrefix="event" presentation={entry === 'sentence' ? 'sentence' : undefined} set={null}
      draft={{ adds: [{ clientId: 'repository-update', trigger: {
        kind: 'pluginEvent', enabled: true, eventRef: { pluginId: 'test.forge', localId: 'updated' },
        sourceInstanceId: 'repository', sourceContractVersion: 1, sourceConfig: {},
        displayLabel: 'Repository', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'socket', watcherMaterializationRef: {
          machineId: 'event-machine', pluginId: 'test.forge', materializationId: 'repo-watcher',
        } },
      }, payloadSchema: { type: 'object', properties: {
        branch: { title: 'Declared branch', type: 'string' },
        labels: { title: 'Declared labels', type: 'array', items: { type: 'string' } },
        content: { title: 'Undeclared scalar', type: 'object' },
      } } }], updates: {}, removes: [] }}
      onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()} stepsUnsaved
      whereTarget={null} whereSummary={null} inputs={[]}
    />,
  );
  try {
    if (entry === 'sentence') {
      await screen.pressByTestIdAsync('event-sentence-trigger:new:repository-update-detail');
    } else {
      const row = 'event-trigger:new:repository-update';
      expect(screen.findByTestId(`${row}-starts.trigger`)).not.toBeNull();
      expect(screen.findHostByTestId(`${row}-more`)).not.toBeNull();
      const menu = screen.findAllByType(DropdownMenu)
        .find(node => node.props.items.some((item: { testID?: string }) => item.testID === `${row}-more-open`));
      expect(menu).toBeDefined();
      await act(async () => { menu!.props.onOpenChange(true); });
      await act(async () => { menu!.props.onSelect('open'); });
      expect(screen.findHostByTestId(`${row}-inspector-step-io`)).not.toBeNull();
    }
    expect(screen.getTextContent()).toContain('Declared branch');
    expect(screen.getTextContent()).toContain('Declared labels');
    expect(screen.getTextContent()).not.toContain('Undeclared scalar');
  } finally { await screen.unmount(); }
});

it.each(['sentence', 'card'] as const)('shows unsaved Folder activation beside an enabled draft switch in %s', async (presentation) => {
  function Editor() {
    const [draft, setDraft] = React.useState<React.ComponentProps<typeof WorkflowTriggerSection>['draft']>({
      adds: [{ clientId: 'inbox', trigger: {
        kind: 'pluginEvent', enabled: true,
        eventRef: { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' },
        sourceInstanceId: 'inbox', sourceContractVersion: 1, sourceConfig: { directoryPath: '/files/inbox' },
        displayLabel: '/files/inbox', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
          machineId: 'event-machine', pluginId: 'happier.machine.services', materializationId: 'folder-watcher',
        } },
      } }], updates: {}, removes: [],
    });
    return <WorkflowTriggerSection testIDPrefix="staged" set={null}
      presentation={presentation === 'sentence' ? presentation : undefined}
      draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
      whereTarget={null} whereSummary={null} inputs={[]} />;
  }
  const screen = await renderScreen(<Editor />);
  const headline = t('workflows.triggers.summary.eventClause.folderFileArrived');
  if (presentation === 'sentence') {
    const start = screen.findAll(node => node.props.testID === 'staged-sentence-trigger:new:inbox-start'
      && typeof node.props.label === 'string')[0];
    expect(start?.props.label).toBe(headline);
    await screen.pressByTestIdAsync('staged-sentence-trigger:new:inbox-detail');
  }
  const row = 'staged-trigger:new:inbox';
  const start = screen.findAll(node => node.props.testID === `${row}-starts`
    && typeof node.props.onSelect === 'function')[0];
  expect(start?.props.selectedLabel).toBe(headline);
  const toggle = () => screen.findAll(node => node.props.testID === `${row}-toggle`
    && typeof node.props.onValueChange === 'function')[0]!;
  expect(toggle().props.value).toBe(true);
  expect(toggle().parent?.findAll(node => node.props.testID === `${row}-unsaved`
    && node.props.children === t('workflows.page.saveStatus.unsaved')).length ?? 0).toBeGreaterThan(0);
  await screen.unmount();
});

it.each(['triage_issue_source_removed', 'deployment_unavailable'] as const)(
  'shows the owner’s source status in the trigger sentence and Settings (%s)', async (code) => {
    const eventRef = { pluginId: 'test.issues', localId: 'updated' };
    const sourceSelectorId = '00000000-0000-4000-8000-000000000001';
    const reporterMaterializationRef = { pluginId: eventRef.pluginId, machineId: 'event-machine', materializationId: 'watcher' };
    const watcher = { ...reporterMaterializationRef, machineInstallationId: 'installation' };
    const set = WorkflowTriggerSetV1Schema.parse({
      automationId: 'automation-1', revision: 1, enabled: true, health: 'available',
      target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000002' },
      triggers: [{
        id: 'trigger-1', kind: 'pluginEvent', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
        eventRef, sourceSelectorId, sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher },
        sourceCatalogStatus: null, triggerDefinitionEnvelope: 'sealed',
        sourceStatus: {
          automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 1, eventRef, sourceSelectorId,
          reporterMaterializationRef, reporterSourceCustody: { kind: 'development', registeredRootId: 'root' },
          state: code === 'triage_issue_source_removed' ? 'attention' : 'backingOff', code,
          observedCount: 0, admittedCount: 0, skippedCount: 0, lastObservedAt: null, lastDispositionAt: null,
          nextRetryAt: null, revision: 1,
        },
      }],
    });
    const removed = code === 'triage_issue_source_removed';
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="saved-event" set={set} presentation="sentence"
      draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()}
      whereTarget={null} whereSummary={null} inputs={[]} />);
    try {
      const unavailable = t('workflows.triggers.activity.history.sourceUnavailable');
      expect.soft(screen.getTextContent().includes(unavailable)).toBe(removed);
      await screen.pressByTestIdAsync('saved-event-sentence-trigger:saved:trigger-1-detail');
      const source = screen.findAll(node => node.props.testID === 'saved-event-trigger:saved:trigger-1-configure-event'
        && typeof node.props.value === 'string')[0];
      expect(source?.props.value).toBe(removed ? unavailable : t('automations.form.trigger.sourceConfigured'));
      expect(typeof source?.props.onPress).toBe('function');
    } finally { await screen.unmount(); }
  },
);
