import { describe, expect, it, vi } from 'vitest';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { formatHappierDuration } from '@happier-dev/plugin-ui/presentation';
import { PluginWebhookEndpointIdV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import type { AutomationTriggerOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { WorkflowRunOriginV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { PluginEventAutomationDeclarationV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { machinePresenceEvents, machinePresenceEventActions } from '../../../../../../packages/plugins/machine-services/src/machinePresenceEvents';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

const {
  matchesWorkflowEventFilter,
  buildWorkflowEventFilterTabs,
  readWorkflowEventTrigger,
  readWorkflowEventWhen,
  readWorkflowEventStartedRuns,
  readWorkflowEventDraftSeed,
  readWorkflowEventDraftIntent,
  readWorkflowPluginEventDraftIntent,
  readWorkflowPrivateEventFacts,
  readWorkflowEventAddsLine,
  readWorkflowEventLinkWhen,
  readWorkflowEventStartsLine,
} = await import('./workflowEventFacts');
const { prepareWorkflowSentenceEditorEntry } = await import('../authoring/workflowSentenceAuthoring');
const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
const { readWorkflowTriggerStartId } =
  await import('../triggers/workflowTriggerStarts');

const base = { occurredAt: 1, coverage: 'live', sourceRevision: 1 } as const;
const started = {
  ...base,
  key: 's:started',
  kind: 'session',
  sessionId: 's1',
  event: 'started',
} as const;
const archived = {
  ...base,
  key: 's:archived',
  kind: 'session',
  sessionId: 's1',
  event: 'archived',
} as const;
const turn = {
  ...base,
  key: 's:turn',
  kind: 'session',
  sessionId: 's1',
  event: 'parentTurnStarted',
  turnId: 't1',
} as const;
const machine = {
  ...base,
  key: 'm',
  kind: 'machine',
  machineId: 'm1',
  event: 'offline',
} as const;
const run = {
  ...base,
  key: 'r',
  kind: 'run',
  runId: 'r1',
  event: 'terminal',
  state: 'succeeded',
} as const;

describe('workflowEventFacts', () => {
  it('shows the witnessed Folder settling interval and leaves it out for older evidence', () => {
    const payload = { relativePath: 'invoice.pdf', sizeBytes: 2400, arrivedAt: 1234, sourceInstanceId: 'watched-folder' };
    function factsFor(body: typeof payload & { settleMs?: number }) {
      return readWorkflowPrivateEventFacts(buildAutomationPluginEventOccurrenceEvidenceV1({
        eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1, sourceSelectorId: 'c0569064-d4f5-4efb-9fee-8cc23c4036ff',
        occurrenceId: 'invoice-arrival', occurredAt: 1234, payload: body,
      }));
    }
    expect(factsFor({ ...payload, settleMs: 8250 })).toContainEqual(expect.objectContaining({ key: 'settlingWindow', value: formatHappierDuration(8250) }));
    expect(factsFor(payload)).not.toContainEqual(expect.objectContaining({ key: 'settlingWindow' }));
  });

  it("starts a Session fact from the trigger owner's own start, in any Session", () => {
    expect(readWorkflowTriggerStartId(readWorkflowEventWhen(started)!)).toBe(
      'session:sessionStarts',
    );
    expect(readWorkflowTriggerStartId(readWorkflowEventWhen(turn)!)).toBe(
      'session:turnStarts',
    );
    expect(readWorkflowTriggerStartId(readWorkflowEventWhen(archived)!)).toBe(
      'session:sessionArchived',
    );
    expect(readWorkflowEventTrigger(turn)).toMatchObject({
      kind: 'sessionLifecycle',
      enabled: true,
    });
    expect(readWorkflowEventTrigger(turn)).not.toHaveProperty('subject');
  });

  it('seeds both Run conditions with the exact source Run through the lifecycle trigger owner', () => {
    expect(readWorkflowEventTrigger(run)).toEqual({ kind: 'runLifecycle', enabled: true,
      source: { kind: 'workflow_run', runId: 'r1' }, condition: 'terminal' });
    expect(readWorkflowEventTrigger({ ...run, event: 'needs_attention' })).toEqual({ kind: 'runLifecycle', enabled: true,
      source: { kind: 'workflow_run', runId: 'r1' }, condition: 'needs_attention' });
  });

  it('drafts a disabled start from the exact observed plugin source and refuses a revised source', () => {
    const eventRef = { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' };
    const sourceSelectorId = 'c0569064-d4f5-4efb-9fee-8cc23c4036ff';
    const triggerId = 'folder-1';
    const automationId = 'automation-1';
    const occurredAt = 1234;
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 7, occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: {
        v: 1, kind: 'pluginEvent', eventRef, sourceSelectorId, occurredAt, occurrenceId: 'receipt.pdf', payload: { relativePath: 'receipt.pdf' },
      } }),
      evidence: { eventRef, sourceSelectorId },
    });
    if (cause.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent') throw new Error('Expected plugin Event cause');
    const fact = { kind: 'pluginEvent', key: 'event-1', coverage: 'retained', runId: 'run-1',
      occurredAt, automationId, sourceRevision: 1, cause } as const;
    const sourceConfig = { v: 1, machineId: 'machine-1', directoryPath: '/files/inbox' };
    const source = { v: 1, sourceInstanceId: 'folder:test', sourceContractVersion: 1, sourceConfig, displayLabel: '/files/inbox' } as const;
    const watcherMaterializationRef = { machineId: 'machine-1', pluginId: eventRef.pluginId, materializationId: 'installation-1' };
    const filter = { v: 1 as const, all: [{ field: '/sizeBytes', op: 'lt' as const, value: 100 }] };
    const seed = { automationId, triggerId: cause.triggerId, expectedTriggerRevision: cause.triggerRevision,
      sourceSelectorId: cause.evidence.sourceSelectorId, enabled: true, source, eventRef,
      observation: { kind: 'checkpointedPull', watcherMaterializationRef }, filter, maximumObservationAgeMs: null } as const;

    const draft = readWorkflowPluginEventDraftIntent(fact, seed);
    expect(draft?.project).toEqual({ machineId: watcherMaterializationRef.machineId, directory: sourceConfig.directoryPath });
    expect(draft).toMatchObject({
      trigger: { kind: 'pluginEvent', enabled: false, eventRef, sourceConfig, filter,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef } },
      definition: { blocks: [expect.objectContaining({ decisionMode: { kind: 'choice', choices: ['urgent', 'normal', 'ignore'] } }), expect.anything()] },
    });
    expect(readWorkflowPluginEventDraftIntent({ ...fact, cause: { ...cause, triggerRevision: 6 as typeof cause.triggerRevision } }, seed)).toBeNull();
    expect(readWorkflowPluginEventDraftIntent({ ...fact, automationId: 'another-automation' }, seed)).toBeNull();
  });

  it('opens a webhook occurrence as a disabled draft pending its existing endpoint configuration', () => {
    const eventRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const sourceSelectorId = 'c0569064-d4f5-4efb-9fee-8cc23c4036ff';
    const triggerId = 'webhook-trigger';
    const automationId = 'webhook-automation';
    const occurredAt = 1234;
    const evidence = { v: 1, kind: 'pluginEvent', eventRef, sourceSelectorId, occurredAt,
      occurrenceId: 'pull-request-opened', payload: { number: 42 } } as const;
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 7, occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      evidence: { eventRef, sourceSelectorId },
    });
    if (cause.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent') throw new Error('Expected plugin Event cause');
    const fact = { kind: 'pluginEvent', key: 'event-1', coverage: 'retained', runId: 'run-1',
      occurredAt, automationId, sourceRevision: 1, cause } as const;
    const source = { v: 1, sourceInstanceId: 'repository-42', sourceContractVersion: 1,
      sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/example' } as const;
    const seed = { automationId, triggerId: cause.triggerId, expectedTriggerRevision: cause.triggerRevision,
      sourceSelectorId: cause.evidence.sourceSelectorId, enabled: true, source, eventRef,
      observation: { kind: 'durablePush', webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse('wh_ep_AAECAwQFBgcICQoLDA0ODw'),
        webhookRoutingSourceInstanceId: 'repository-42' }, filter: null, maximumObservationAgeMs: null } as const;

    const draft = readWorkflowPluginEventDraftIntent(fact, seed);
    expect(draft?.eventEditSeed).toMatchObject({
      enabled: false, eventRef, source, observation: seed.observation,
    });
    expect(draft?.retainedEvent).toMatchObject({ runId: fact.runId, occurrenceKey: cause.occurrenceKey });
    expect(draft?.trigger).toBeUndefined();
  });

  it('names the pull request an occurrence is about by its number and title', () => {
    const eventRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const read = (pullRequest: Record<string, unknown>) => readWorkflowPrivateEventFacts(buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef, sourceSelectorId: 'c0569064-d4f5-4efb-9fee-8cc23c4036ff', occurredAt: 1, occurrenceId: 'one',
      payload: { repository: { nameWithOwner: 'acme/shop' }, pullRequest } as never,
    })).find(({ key }) => key === 'pullRequest')?.value;
    expect(read({ number: 42, title: 'Faster checkout' })).toBe('#42 Faster checkout');
    expect(read({ number: 42 })).toBe('#42');
    expect(read({ title: 'Faster checkout' })).toBeUndefined();
  });

  it('makes a workflow from a fact as a new editor draft that already starts on it', () => {
    const scope = { serverId: 'home', accountId: 'account' };
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const intent = { name: 'A turn started', ...readWorkflowEventDraftIntent(turn) };
    const route = prepareWorkflowSentenceEditorEntry(intent, lifetime);
    expect(route).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new', serverId: 'home' } });
    expect(readWorkflowDefinitionDraftSeed(route!.params.definitionDraftSeedId, scope))
      .toMatchObject({ name: 'A turn started', trigger: readWorkflowEventTrigger(turn) });
    // A Machine fact keeps its native seed and the place it was read from.
    const placed = prepareWorkflowSentenceEditorEntry({ name: 'nl-build-3 went offline', ...readWorkflowEventDraftIntent(machine,
      { machines: [{ id: 'm1', active: false, activeAt: 1, seq: 1, metadata: { host: 'm1', homeDir: '/home/m1' } } as never],
        recentMachinePaths: [] }) }, lifetime);
    expect(readWorkflowDefinitionDraftSeed(placed!.params.definitionDraftSeedId, scope))
      .toMatchObject({ nativeEvent: machine, project: { machineId: 'm1', directory: '~' } });
    // Another Account took over: nothing is opened for the old one.
    expect(prepareWorkflowSentenceEditorEntry(intent, { ...lifetime, isCurrent: () => false })).toBeNull();
  });

  it('says which start an added event brings, and links a saved workflow only from a Session start', () => {
    expect(readWorkflowEventAddsLine(turn, null)).toBe('workflows.events.adds(when=workflows.triggers.kind.turnStarts)');
    expect(readWorkflowEventAddsLine(machine, null, 'Build Mac')).toBe('workflows.events.adds(when=workflows.events.whenMachineOffline(machine=Build Mac))');
    expect(readWorkflowEventAddsLine(started, null))
      .toBe('workflows.events.adds(when=workflows.events.whenASessionStarts)');
    expect(readWorkflowEventLinkWhen(started)).toEqual(readWorkflowEventWhen(started));
    // A Run's exact source and a Machine's native setup are authored in the editor, never linked blind.
    expect(readWorkflowEventLinkWhen(run)).toBeNull();
    expect(readWorkflowEventLinkWhen(machine)).toBeNull();
  });

  it('narrows a Session start to the picked Session, everywhere the event seeds a trigger', () => {
    const subject = { kind: 'session', serverId: 'home', sessionId: 's1' } as const;
    const match = { subject, label: 'Fix flaky test' };
    expect(readWorkflowEventWhen(turn, match)).toMatchObject({ kind: 'turnStarts', subject });
    expect(readWorkflowEventTrigger(turn, match)).toMatchObject({ kind: 'sessionLifecycle', subject });
    expect(readWorkflowEventDraftIntent(turn, undefined, match)).toEqual({ trigger: readWorkflowEventTrigger(turn, match) });
    expect(readWorkflowEventLinkWhen(turn, match)).toMatchObject({ subject });
    const scope = { serverId: 'home', accountId: 'account' };
    const route = prepareWorkflowSentenceEditorEntry({ name: 'A turn started', ...readWorkflowEventDraftIntent(turn, undefined, match) },
      { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) });
    expect(readWorkflowDefinitionDraftSeed(route!.params.definitionDraftSeedId, scope)).toMatchObject({ trigger: { subject } });
    // A Run already starts from its exact source and a Machine needs its setup: nothing to narrow.
    expect(readWorkflowEventTrigger(run, match)).toEqual(readWorkflowEventTrigger(run));
  });

  it('says in one sentence when a new workflow would start, and what Add brings', () => {
    const match = { subject: { kind: 'session', serverId: 'home', sessionId: 's1' }, label: 'Fix flaky test' } as const;
    expect(readWorkflowEventStartsLine(turn, null))
      .toBe('workflows.events.wouldStart(when=workflows.triggers.kind.turnStarts)');
    expect(readWorkflowEventStartsLine(turn, match))
      .toBe('workflows.events.wouldStartInSession(when=workflows.triggers.kind.turnStarts,session=Fix flaky test)');
    expect(readWorkflowEventStartsLine(run, null)).toBe('workflows.events.wouldStart(when=workflows.triggers.kind.runEnds)');
    expect(readWorkflowEventStartsLine(machine, null, 'Build Mac')).toBe('workflows.events.wouldStart(when=workflows.events.whenMachineOffline(machine=Build Mac))');
    expect(readWorkflowEventAddsLine(turn, match))
      .toBe('workflows.events.addsInSession(when=workflows.triggers.kind.turnStarts,session=Fix flaky test)');
  });

  it.each([
    { kind: 'machine', serverId: 'home', machineId: 'm1' },
    { kind: 'project', serverId: 'home', projectKey: 'project-key' },
  ] as const)('uses $kind as the single declared Session lifecycle subject', subject => {
    const match = { subject, label: 'Selected subject' };
    expect(readWorkflowEventLinkWhen(started, match)).toMatchObject({ subject });
    expect(readWorkflowEventTrigger(started, match)).toMatchObject({ subject });
  });

  it('starts and links each observed terminal result and needs-you using its exact lifecycle event', () => {
    for (const event of ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'] as const) {
      const end = { ...turn, event };
      expect(readWorkflowEventLinkWhen(end)).toMatchObject({ kind: 'turnEnds', events: [event] });
      expect(readWorkflowEventTrigger(end)).toMatchObject({ kind: 'sessionLifecycle', events: [event] });
    }
    const attention = { ...turn, event: 'userActionRequired', requestId: 'request', requestKind: 'permission' } as const;
    expect(readWorkflowEventLinkWhen(attention)).toMatchObject({ kind: 'needsYou' });
    expect(readWorkflowEventTrigger(attention)).toMatchObject({ kind: 'sessionLifecycle', events: ['userActionRequired'] });
  });

  it('offers no configured trigger when a Machine fact lacks its declaration-owned setup seed', () => {
    expect(readWorkflowEventTrigger(machine)).toBeNull();
  });

  it("places a Machine fact's draft on that same Machine, even offline and when another one is more recent", () => {
    const listed = (id: string, active: boolean) =>
      ({ id, active, activeAt: 1, seq: 1, metadata: { host: id, homeDir: `/home/${id}` } }) as never;
    const machines = [listed('m0', true), listed('m1', false)];
    // The event's Machine: its own recent folder, else its home.
    expect(readWorkflowEventDraftIntent(machine, { machines,
      recentMachinePaths: [{ machineId: 'm0', path: '/work/other' }, { machineId: 'm1', path: '/work/repo' }] }))
      .toEqual({ nativeEvent: machine, project: { machineId: 'm1', directory: '/work/repo' } });
    expect(readWorkflowEventDraftIntent(machine, { machines, recentMachinePaths: [{ machineId: 'm0', path: '/work/other' }] }))
      .toEqual({ nativeEvent: machine, project: { machineId: 'm1', directory: '~' } });
    // A Machine this client cannot list has no place to start from: the draft stays unplaced, never on another one.
    expect(readWorkflowEventDraftIntent(machine, { machines: [listed('m0', true)], recentMachinePaths: [] }))
      .toEqual({ nativeEvent: machine });
    // Session facts carry their own trigger and no place.
    expect(readWorkflowEventDraftIntent(started, { machines, recentMachinePaths: [] }))
      .toEqual({ trigger: readWorkflowEventTrigger(started) });
  });

  it('seeds observed presence from its real declaration and leaves retained revision and source identity to setup', async () => {
    const events = Object.entries(machinePresenceEvents).map(([localId, entry]) => ({
      eventRef: { pluginId: 'happier.machine.services', localId }, title: localId, pluginName: 'Machine services',
      payloadSchema: entry.declaration.payloadSchema,
      automation: PluginEventAutomationDeclarationV1Schema.parse(entry.declaration.automation),
    }));
    for (const event of ['offline', 'online'] as const) {
      const fact = { ...machine, event, sourceRevision: 999_999 };
      const seed = readWorkflowEventDraftSeed(fact, { serverId: 'home', events });
      expect(seed).toMatchObject({ setupRequired: true, trigger: null,
        subject: { kind: 'machine', serverId: 'home', machineId: 'm1' },
        eventSeed: { eventRef: { pluginId: 'happier.machine.services', localId: `machine-${event}` },
          setupInput: { v: 1, serverId: 'home', machineId: 'm1' } },
        payloadSchema: events.find(row => row.eventRef.localId === `machine-${event}`)?.payloadSchema,
      });
      if (!seed?.setupRequired) throw new Error('Expected a declaration-owned setup seed');
      expect(seed.eventSeed).not.toHaveProperty('sourceInstanceId');
      expect(seed.eventSeed).not.toHaveProperty('monitoringMachineId');
      const action = machinePresenceEventActions[`${event === 'offline' ? 'machine-offline' : 'machine-online'}/setup`];
      // Action transport is the real system boundary; setup parsing and source identity remain production code.
      const context = { invokedAtMs: 100, signal: new AbortController().signal,
        services: { actions: { execute: async () => ({ kind: 'present', machineId: 'm1', transitions: { revision: 7 } }) } },
      } as unknown as PluginInvocationContext;
      const setup = await action.run(seed.eventSeed.setupInput, context);
      expect(setup.sourceConfig).toEqual({ v: 1, serverId: 'home', machineId: 'm1', afterRevision: 7 });
      expect(setup.sourceInstanceId).toMatch(/^presence:/);
    }
    expect(readWorkflowEventDraftSeed(machine, { serverId: 'home', events: [] })).toBeNull();
    expect(readWorkflowEventDraftSeed(machine, { serverId: null, events })).toBeNull();
    // A second declaration must not silently change which plugin's setup is invoked.
    expect(readWorkflowEventDraftSeed(machine, { serverId: 'home', events: [...events, {
      ...events[0], eventRef: { pluginId: 'another.plugin', localId: 'own-offline-event' },
    }] })).toBeNull();
  });

  it('links retained Runs by canonical occurrence identity, excluding neighboring turns, revisions and sources', () => {
    const source = { kind: 'workflow_run', runId: run.runId } as const;
    const runEvidence = { v: 1, kind: 'runLifecycle', source, condition: run.event,
      sourceRevision: run.sourceRevision, occurredAt: run.occurredAt } as const;
    const turnEvidence = { v: 1, kind: 'sessionLifecycle', event: 'parentTurnStarted',
      sourceSessionId: turn.sessionId, sourceTurnId: turn.turnId, occurredAt: turn.occurredAt } as const;
    type FactEvidence = Extract<AutomationTriggerOccurrenceEvidenceV1, { kind: 'runLifecycle' | 'sessionLifecycle' }>;
    const retained = (id: string, evidence: FactEvidence) => ({ id,
      origin: WorkflowRunOriginV1Schema.parse({ kind: 'automation', automationId: 'a1', cause: AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId: 'trigger-1', triggerRevision: 1, triggerKind: evidence.kind,
        occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'trigger-1', evidence }),
        evidence: evidence.kind === 'runLifecycle'
          ? { source: evidence.source, condition: evidence.condition, sourceRevision: evidence.sourceRevision }
          : { event: evidence.event, sourceSessionId: evidence.sourceSessionId,
              ...('sourceTurnId' in evidence ? { sourceTurnId: evidence.sourceTurnId } : {}), policy: { kind: 'everyMatch' } },
      }) }) });
    const archiveEvidence = { v: 1, kind: 'sessionLifecycle', event: 'sessionArchived',
      sourceSessionId: archived.sessionId, occurredAt: archived.occurredAt } as const;
    const exactRun = retained('run-exact', runEvidence);
    const exactTurn = retained('turn-exact', turnEvidence);
    const exactArchive = retained('archive-exact', archiveEvidence);
    const exactStart = retained('start-exact', { ...archiveEvidence, event: 'sessionStarted', occurredAt: 200 });
    const rows = [exactRun, exactTurn, exactArchive, exactStart,
      retained('other-revision', { ...runEvidence, sourceRevision: 2 }),
      retained('other-run', { ...runEvidence, source: { ...source, runId: 'r2' } }),
      retained('other-condition', { ...runEvidence, condition: 'needs_attention' }),
      retained('other-turn', { ...turnEvidence, sourceTurnId: 't2' }),
      retained('other-session', { ...turnEvidence, sourceSessionId: 's2' }),
      retained('other-archive', { ...archiveEvidence, occurredAt: 2 }),
      { id: 'direct', origin: WorkflowRunOriginV1Schema.parse({ kind: 'direct' }) }];
    expect(readWorkflowEventStartedRuns(run, rows)).toEqual([exactRun]);
    expect(readWorkflowEventStartedRuns(turn, rows)).toEqual([exactTurn]);
    expect(readWorkflowEventStartedRuns(archived, rows)).toEqual([exactArchive]);
    // Session birth is identified by its Session, independently of observation time.
    expect(readWorkflowEventStartedRuns(started, rows)).toEqual([exactStart]);
    expect(readWorkflowEventStartedRuns(machine, rows)).toEqual([]);
    const executionEvidence = { ...runEvidence, source: { kind: 'execution_run', machineId: 'm1', runId: run.runId } } as const;
    const executionChild = retained('execution-exact', executionEvidence);
    const retainedExecution = { key: 'retained-execution', kind: 'run', runId: run.runId, event: 'terminal',
      occurredAt: executionEvidence.occurredAt, sourceRevision: executionEvidence.sourceRevision,
      coverage: 'retained_cause', evidence: executionEvidence } as const;
    expect(readWorkflowEventStartedRuns(retainedExecution, [...rows, executionChild])).toEqual([executionChild]);
    expect(readWorkflowEventTrigger(retainedExecution)).toEqual({ kind: 'runLifecycle', enabled: true,
      source: executionEvidence.source, condition: 'terminal' });
  });

  it('filters by fact kind', () => {
    expect(
      [started, machine].filter((fact) =>
        matchesWorkflowEventFilter(fact, 'machine'),
      ),
    ).toEqual([machine]);
    expect(
      [started, machine].filter((fact) =>
        matchesWorkflowEventFilter(fact, 'all'),
      ),
    ).toHaveLength(2);
  });
});

describe('buildWorkflowEventFilterTabs', () => {
  it('updates counts in place as each kind arrives', () => {
    const empty = buildWorkflowEventFilterTabs({ all: 0, session: 0, machine: 0, run: 0 });
    const populated = buildWorkflowEventFilterTabs({ all: 3, session: 0, machine: 2, run: 1 });
    expect(populated.map(tab => tab.id)).toEqual(empty.map(tab => tab.id));
    expect(populated).toMatchObject([
      { id: 'all' }, { id: 'session' }, { id: 'machine', count: '2' }, { id: 'run', count: '1' },
    ]);
  });
});
