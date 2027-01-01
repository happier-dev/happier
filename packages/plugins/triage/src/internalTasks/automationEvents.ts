import { canPickUpTodoV1 } from '@happier-dev/plugin-sdk/protocol';
import { arePluginMachineMaterializationRefsEqual, computeCanonicalDomainSeparatedDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  runCheckpointedPluginEventObserverV1,
  type BackgroundServiceContext,
  type PluginCheckpointedEventSourceAdapterV1,
  type PluginCheckpointedEventSourceDefinitionV1,
} from '@happier-dev/plugin-sdk/background-services';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  buildTaskResourceChangeEntityIdV1,
  createPluginEventAutomationSetupResultV1JsonSchema,
  readTaskBlockerAddressV1,
  readTaskIdFromAccountKvKeyV1,
  readTaskResourceChangeEntityIdV1,
  TASK_LIFECYCLE_EVENTS_V1, TaskLifecycleEventPayloadV1Schema, TaskLifecycleFactsV1Schema, TaskSubjectIdentityV1Schema,
  type TaskLifecycleEventPayloadV1,
  type HostEvents,
  type PluginEventObservationV1,
} from '@happier-dev/plugin-sdk/events';
import {
  defineProtocolArray,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { REVIEW_TRIAGE_SOURCE_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, isInternalTaskReferenceV1, reviewTriageLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { readOwnedTaskAutomationInventory, TASK_SUBJECT_KIND } from './automationSubject.js';
import type { TaskList } from './source.js';
import { readTriageEventCheckpointsV1, writeTriageEventCheckpointsV1 } from '@happier-dev/triage-sources/runtime';
import { taskEventCheckpointCollection, taskEventCheckpointRowId, type TaskEventCheckpointPut } from './eventCheckpoints.js';

const pluginId = TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1;
const closed = { policy: 'closed' } as const;
const serverId = defineProtocolString({ minLength: 1 });
const timestamp = defineProtocolNumber({ integer: true, minimum: 0 });
const setupFields = { v: defineProtocolLiteral(1), serverId };
const configFields = { ...setupFields, observingSince: timestamp };
const setupSchema = defineProtocolObject(setupFields, closed);
const configSchema = defineProtocolObject(configFields, closed);
const includeExisting = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional();
const labelledConfigSchema = defineProtocolObject({ ...configFields, includeExisting }, closed);
type SourceConfig = ReturnType<typeof labelledConfigSchema.parse>;
const taskCreated = 'task-created';
const taskLabeled = 'task-labeled';
const taskReady = 'task-ready';
const taskPayload = defineProtocolObject({ task: TaskSubjectIdentityV1Schema }, closed);
const facts = {
  [taskCreated]: {
    title: { key: 'plugins.triage.text.taskCreated', fallback: 'Task created' },
    description: { key: 'plugins.triage.text.aNewTaskIsAddedOnThis', fallback: 'A new Task is added on this Home under your ownership.' },
    schema: taskPayload,
  },
  [taskLabeled]: {
    title: { key: 'plugins.triage.text.taskLabelsChanged', fallback: 'Task labels changed' },
    description: { key: 'plugins.triage.text.labelsAreAddedToOrRemovedFrom', fallback: 'Labels are added to or removed from a Task you own.' },
    schema: defineProtocolObject({ task: TaskSubjectIdentityV1Schema, labels: defineProtocolArray(defineProtocolString()) }, closed),
  },
  [taskReady]: {
    title: { key: 'plugins.triage.text.taskBecomesReady', fallback: 'Task becomes Ready' },
    description: { key: 'plugins.triage.text.aTaskYouOwnIsReadyTo', fallback: 'A Task you own is ready to start, for example after a blocker completes.' },
    schema: taskPayload,
  },
  [TASK_LIFECYCLE_EVENTS_V1.started]: {
    title: { key: 'plugins.triage.text.taskStarted', fallback: 'Task started' },
    description: { key: 'plugins.triage.text.aTaskYouOwnIsTaken', fallback: 'An agent starts a Task you own.' },
    schema: TaskLifecycleEventPayloadV1Schema, fact: 'started',
  },
  [TASK_LIFECYCLE_EVENTS_V1.returned]: {
    title: { key: 'plugins.triage.text.taskReturned', fallback: 'Task result returned' },
    description: { key: 'plugins.triage.text.aTaskYouOwnHasAResult', fallback: 'An agent returns a result for a Task you own.' },
    schema: TaskLifecycleEventPayloadV1Schema, fact: 'returned',
  },
  [TASK_LIFECYCLE_EVENTS_V1.changesRequested]: {
    title: { key: 'plugins.triage.text.taskChangesRequested', fallback: 'Task changes requested' },
    description: { key: 'plugins.triage.text.aTaskYouOwnWasReopened', fallback: 'A Task you own reopens for changes after review.' },
    schema: TaskLifecycleEventPayloadV1Schema, fact: 'changesRequested',
  },
  [TASK_LIFECYCLE_EVENTS_V1.completed]: {
    title: { key: 'plugins.triage.text.taskCompleted', fallback: 'Task completed' },
    description: { key: 'plugins.triage.text.aTaskYouOwnWasCompleted', fallback: 'A Task you own meets its completion requirements.' },
    schema: TaskLifecycleEventPayloadV1Schema, fact: 'completed',
  },
} as const;
type TaskEvent = keyof typeof facts;
const isTaskEvent = (id: string): id is TaskEvent => Object.hasOwn(facts, id);
const eventIds = (Object.keys(facts) as TaskEvent[]);
const sourceConfigSchema = (event: TaskEvent) => event === taskLabeled ? labelledConfigSchema : configSchema;
const sourceId = (event: TaskEvent, config: SourceConfig) =>
  `tasks:${computeCanonicalDomainSeparatedDigest('happier.triage.task-event-source.v1', [event, config.serverId, String(config.observingSince)])}`;

const taskEvent = (event: TaskEvent) => ({
  declaration: {
    kind: 'event' as const,
    title: facts[event].title,
    description: facts[event].description,
    payloadSchema: facts[event].schema.jsonSchema,
    automation: {
      v: 1 as const,
      eligible: true as const,
      subjects: [{ kind: 'plugin' as const, subjectKindId: TASK_SUBJECT_KIND, identityField: 'task' }],
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['checkpointedPull' as const],
        sourceConfigSchema: sourceConfigSchema(event).jsonSchema,
        setupActionRef: { pluginId, localId: `${event}/setup` },
      },
    },
  },
});
export const taskEvents = Object.fromEntries(eventIds.map(event => [event, taskEvent(event)]));

const setupAction = (event: TaskEvent) => ({
  title: facts[event].title,
  execution: { target: 'daemon' as const },
  scopes: ['global' as const],
  surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const,
  placementBindings: [],
  dangerLevel: 'safe' as const,
  readOnly: true, returnsContent: 'none' as const,
  inputHints: { submitLabel: { key: 'bundledPlugins.shared.useThisSource', fallback: 'Use this source' }, fields: [
    { path: 'serverId', title: { key: 'bundledPlugins.shared.home', fallback: 'Home' }, widget: 'select' as const,
      inputType: { hostType: 'homeId' as const }, required: true },
  ] },
  inputSchema: setupSchema,
  resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema(event).jsonSchema),
  run(input: unknown, context: PluginInvocationContext) {
    const sourceConfig = sourceConfigSchema(event).parse({ ...setupSchema.parse(input), observingSince: context.invokedAtMs });
    return { v: 1 as const, sourceInstanceId: sourceId(event, sourceConfig), sourceContractVersion: 1,
      sourceConfig, displayLabel: 'Tasks I own' };
  },
});
export const taskEventActions = Object.fromEntries(eventIds.map(event => [`${event}/setup`, setupAction(event)]));

type Checkpoint = {
  observations: PluginEventObservationV1[];
  markers: Map<string, string>;
  puts: TaskEventCheckpointPut[];
  missing: string[];
  incomplete: boolean;
};
// The SDK groups observations by source identity and configuration. Keep each
// mode's readiness and acknowledgments with that group, including shared sources.
function stateKey(definition: PluginCheckpointedEventSourceDefinitionV1): string {
  const config = labelledConfigSchema.safeParse(definition.sourceConfig);
  return JSON.stringify([definition.sourceInstanceId, config.success ? config.data.includeExisting : undefined]);
}

type SourceState = {
  sourceInstanceId: string;
  accountId?: string;
  full: boolean;
  pending: Set<string>;
  settled: Map<string, string>;
  attempt?: Checkpoint;
  readiness?: ReadinessIndex;
};
type Task = TaskList['todos'][number];
type ReadinessIndex = {
  tasks: Map<string, { ready?: boolean; dependencies: Set<string>; parent?: string }>;
  dependents: Map<string, Set<string>>;
};

function updateReadinessIndex(index: ReadinessIndex, taskId: string, item?: { task: Task; ownerAccountId: string; ready: boolean | undefined }): boolean | undefined {
  const previous = index.tasks.get(taskId);
  const dependencies = new Set(item === undefined ? [] : (item.task.blockedBy ?? []).flatMap(blocker => {
    const address = readTaskBlockerAddressV1(blocker, item.ownerAccountId);
    if (address !== null) return [buildTaskResourceChangeEntityIdV1(address)];
    return typeof blocker === 'string' || isInternalTaskReferenceV1(blocker) ? [] : [triageEntryRowKey(blocker)];
  }));
  const parent = item?.task.parentId === undefined ? undefined
    : buildTaskResourceChangeEntityIdV1({ ownerAccountId: item.ownerAccountId, taskId: item.task.parentId });
  if (parent !== undefined) dependencies.add(parent);
  for (const blocker of previous?.dependencies ?? []) {
    if (dependencies.has(blocker)) continue;
    const dependents = index.dependents.get(blocker)!;
    dependents.delete(taskId);
    if (dependents.size === 0) index.dependents.delete(blocker);
  }
  if (item === undefined) index.tasks.delete(taskId);
  else {
    const { ready } = item;
    index.tasks.set(taskId, { ...(ready === undefined ? {} : { ready }), dependencies, ...(parent === undefined ? {} : { parent }) });
    for (const blocker of dependencies) {
      if (previous?.dependencies.has(blocker)) continue;
      const dependents = index.dependents.get(blocker);
      if (dependents) dependents.add(taskId);
      else index.dependents.set(blocker, new Set([taskId]));
    }
  }
  return previous?.ready;
}

function addAffectedReadiness(index: ReadinessIndex, changed: ReadonlySet<string>, ownerAccountId: string, result: Set<string>) {
  const membership = new Set(changed);
  const descendants = new Set(changed);
  for (const key of membership) {
    const address = readTaskResourceChangeEntityIdV1(key);
    const parent = address?.ownerAccountId === ownerAccountId ? index.tasks.get(address.taskId)?.parent : undefined;
    if (parent) membership.add(parent);
    for (const dependent of index.dependents.get(key) ?? []) {
      if (index.tasks.get(dependent)?.parent === key) continue;
      result.add(dependent);
      descendants.add(buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId: dependent }));
    }
  }
  for (const key of descendants) {
    for (const dependent of index.dependents.get(key) ?? []) {
      if (index.tasks.get(dependent)?.parent !== key) continue;
      result.add(dependent);
      descendants.add(buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId: dependent }));
    }
  }
}

export function createTaskEventSourceAdapter(
  host: HostEvents, now: () => number = Date.now,
): PluginCheckpointedEventSourceAdapterV1<{ event: TaskEvent; config: SourceConfig }, Checkpoint> {
  const active = new Map<string, SourceState>();
  type Wake = (sourceInstanceId?: string) => Promise<void>;
  let wake: Wake | undefined;
  let account: ReturnType<HostEvents['subscribe']> | undefined;
  let reconnect: ReturnType<HostEvents['subscribe']> | undefined;

  const syncSubscriptions = () => {
    if (!wake || active.size === 0) {
      account?.dispose();
      reconnect?.dispose();
      account = reconnect = undefined;
      return;
    }
    account ??= host.subscribe({ eventId: '@happier/account/entities-invalidated', scope: { kind: 'account' } }, async event => {
      const local = new Set<string>();
      let full = false;
      for (const hint of event.payload.accountKvChanges ?? []) {
        if ('full' in hint) full = true;
        else for (const key of hint.keys) {
          const id = readTaskIdFromAccountKvKeyV1(key);
          if (id !== null) local.add(id);
        }
      }
      const addressed = event.payload.entityIds.flatMap(id => {
        const address = readTaskResourceChangeEntityIdV1(id);
        return address === null ? [] : [address];
      });
      const outside = (event.payload.reviewIds ?? []).map(reviewId =>
        triageEntryRowKey({ source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1(reviewId) }));
      if (!full && local.size === 0 && addressed.length === 0 && outside.length === 0) return;
      const woken: Promise<void>[] = [];
      for (const state of active.values()) {
        const qualified = addressed.filter(task => state.accountId === undefined || task.ownerAccountId === state.accountId);
        const index = state.readiness;
        const dependentIds = new Set<string>();
        if (index && state.accountId !== undefined) {
          const ownerAccountId = state.accountId;
          const changed = new Set([
            ...outside,
            ...addressed.map(buildTaskResourceChangeEntityIdV1),
            ...[...local].map(taskId => buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId })),
          ]);
          addAffectedReadiness(index, changed, ownerAccountId, dependentIds);
        }
        if (!full && local.size === 0 && qualified.length === 0 && dependentIds.size === 0) continue;
        state.full ||= full;
        for (const taskId of local) state.pending.add(taskId);
        for (const { taskId } of qualified) state.pending.add(taskId);
        for (const taskId of dependentIds) state.pending.add(taskId);
        if (wake) woken.push(wake(state.sourceInstanceId));
      }
      await Promise.all(woken);
    });
    reconnect ??= host.subscribe({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' } }, async event => {
      if (event.payload.reason !== 'reconnect') return;
      for (const state of active.values()) state.full = true;
      await wake?.();
    });
  };

  return {
    subscribeWake(notify) {
      wake = notify;
      syncSubscriptions();
      return { dispose() { wake = undefined; syncSubscriptions(); active.clear(); } };
    },
    decode(definition) {
      if (definition.eventRef.pluginId !== pluginId || definition.sourceContractVersion !== 1) return null;
      const event = definition.eventRef.localId;
      if (!isTaskEvent(event)) return null;
      const config = sourceConfigSchema(event).safeParse(definition.sourceConfig);
      return config.success && definition.sourceInstanceId === sourceId(event, config.data) ? { event, config: config.data } : null;
    },
    async observe({ context, definition, source: { event, config } }) {
      const id = definition.sourceInstanceId;
      const key = stateKey(definition);
      const workExisting = event === taskLabeled && config.includeExisting === true;
      let state = active.get(key);
      if (state === undefined) {
        state = { sourceInstanceId: id, full: true, pending: new Set(), settled: new Map(),
          ...(event === taskReady || workExisting ? { readiness: { tasks: new Map(), dependents: new Map() } } : {}) };
        active.set(key, state);
        syncSubscriptions();
      }
      const resultFor = (checkpoint: Checkpoint) => ({
        observations: checkpoint.observations, checkpoint, complete: true, nextEligibleAt: null,
        ...(checkpoint.incomplete ? { status: { state: 'attention' as const, code: 'task_event_inventory_incomplete' } } : {}),
      });
      if (state.attempt) return resultFor(state.attempt);
      const { full, pending, accountId } = state;
      if (!full && !pending.size) return { observations: [], complete: true, nextEligibleAt: null };
      state.full = false;
      state.pending = new Set();
      let list: Awaited<ReturnType<typeof readOwnedTaskAutomationInventory>>;
      try {
        list = await readOwnedTaskAutomationInventory(context, {
          ...(event === taskReady || workExisting ? { includeAutomationReadiness: true as const } : {}),
          ...(full || accountId === undefined ? {} : {
            selection: { kind: 'ids' as const, tasks: [...pending].map(taskId => ({ ownerAccountId: accountId, taskId })) },
          }),
        });
        if (list.scope.serverId !== config.serverId || (accountId !== undefined && list.scope.accountId !== accountId)) {
          throw new PluginError({ code: 'task_scope_mismatch' });
        }
      } catch (error) {
        state.full ||= full;
        for (const taskId of pending) state.pending.add(taskId);
        throw error;
      }

      state.accountId = list.scope.accountId;
      let observations: PluginEventObservationV1[] = [];
      const receivedAt = now();
      const unavailable = list.unavailableTasks;
      const present = new Set(unavailable.map(task => task.taskId));
      const markers = new Map<string, string>();
      const ownerAccountId = list.scope.accountId;
      for (const item of list.todos) {
        present.add(item.id);
        const ready = item.canPickUp;
        const prior = state.readiness?.tasks.get(item.id);
        const oldParent = prior?.parent;
        const rememberedReady = canPickUpTodoV1(item.state, true) && item.readiness?.ready === false && item.readiness.reason === 'blocker_unreadable'
          ? prior?.ready ?? ready : ready;
        const previous = state.readiness === undefined ? undefined
          : updateReadinessIndex(state.readiness, item.id, { task: item, ownerAccountId, ready: rememberedReady });
        if (!full && state.readiness && item.parentId !== undefined) {
          const parent = buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId: item.parentId });
          if (parent !== oldParent) {
            const affected = new Set<string>();
            addAffectedReadiness(state.readiness, new Set([parent]), ownerAccountId, affected);
            for (const id of affected) if (!pending.has(id)) state.pending.add(id);
          }
        }
        const declaration = facts[event];
        type Fact = { occurredAt: number; version: number; about?: TaskLifecycleEventPayloadV1['about'] };
        let fact: Fact | undefined;
        if (event === taskCreated) {
          const intent = 'creationIntent' in item ? item.creationIntent : undefined;
          if ((intent ?? (item.about === undefined ? 'ordinary' : 'adopted')) === 'ordinary') {
            fact = { occurredAt: item.createdAt, version: 0 };
          }
        }
        else if (event === taskLabeled) {
          if (workExisting ? item.state === 'unstarted' && ready === true : canPickUpTodoV1(item.state, true)) {
            fact = item.labelChange;
          }
        } else if ('fact' in declaration) {
          const lifecycle = TaskLifecycleFactsV1Schema.optional().parse('lifecycle' in item ? item.lifecycle : undefined);
          fact = lifecycle?.[declaration.fact];
        } else {
          if (ready) {
            if (previous === false) fact = { occurredAt: receivedAt, version: item.version ?? 0 };
            else if (accountId !== undefined && previous === undefined && item.createdAt > config.observingSince) {
              fact = { occurredAt: item.createdAt, version: item.version ?? 0 };
            }
          }
        }
        if (fact === undefined || !workExisting && fact.occurredAt <= config.observingSince) continue;
        const occurrenceId = computeCanonicalDomainSeparatedDigest('happier.triage.task-event.v1',
          [config.serverId, ownerAccountId, item.id, event, String(fact.version), String(fact.occurredAt)]);
        if (state.settled.get(item.id) === occurrenceId) continue;
        markers.set(item.id, occurrenceId);
        const task = { ownerAccountId, taskId: item.id };
        observations.push({
          eventRef: { pluginId, localId: event }, sourceInstanceId: id, sourceContractVersion: 1,
          occurrenceId, occurredAt: fact.occurredAt, observationReceivedAt: receivedAt, observedDelta: 1,
          // Equal membership needs identical evidence after adoption/reconnect.
          payload: event === taskLabeled ? { task, labels: [...new Set(item.labels)].sort() }
            : { task, ...(fact.about === undefined ? {} : { about: fact.about }) },
        });
      }
      const puts: TaskEventCheckpointPut[] = [];
      // Readiness is an edge of the live dependency graph. The remaining
      // events have an occurrence owned by the persisted Task fact.
      if (event !== taskReady && observations.length > 0) {
        const sourceInstanceId = computeCanonicalDomainSeparatedDigest('happier.triage.task-event-checkpoint-source.v1', [key]);
        const candidates = [...markers].map(([taskId, occurrenceId]) => ({
          id: taskEventCheckpointRowId(sourceInstanceId, taskId), sourceInstanceId, occurrenceId,
        }));
        try {
          const retained = await readTriageEventCheckpointsV1(taskEventCheckpointCollection(context),
            sourceInstanceId, candidates.map(candidate => candidate.id), context.signal);
          const alreadySettled = new Set<string>();
          for (const candidate of candidates) {
            const row = retained.get(candidate.id);
            if (row?.value.occurrenceId === candidate.occurrenceId) alreadySettled.add(candidate.occurrenceId);
            else puts.push({ kind: 'put', value: candidate, expectedRevision: row?.revision ?? 'absent' });
          }
          observations = observations.filter(observation => !alreadySettled.has(observation.occurrenceId));
        } catch (error) {
          state.full ||= full;
          for (const taskId of pending) state.pending.add(taskId);
          throw error;
        }
      }
      const missing = [...(full ? new Set([...state.settled.keys(), ...(state.readiness?.tasks.keys() ?? [])]) : pending)]
        .filter(taskId => !present.has(taskId));
      if (state.readiness !== undefined) for (const taskId of missing) updateReadinessIndex(state.readiness, taskId);
      state.attempt = { observations, markers, puts, missing, incomplete: unavailable.length > 0 };
      return resultFor(state.attempt);
    },
    async save({ context, definition, checkpoint }) {
      const state = active.get(stateKey(definition));
      if (!state || state.attempt !== checkpoint) return;
      if (checkpoint.puts.length > 0) {
        try {
          await writeTriageEventCheckpointsV1(taskEventCheckpointCollection(context), checkpoint.puts, context.signal, 'task');
        } catch (error) {
          // A later wake re-reads the revisions, including any batches that landed.
          state.full = true;
          delete state.attempt;
          throw error;
        }
      }
      for (const id of checkpoint.missing) state.settled.delete(id);
      for (const [id, occurrence] of checkpoint.markers) state.settled.set(id, occurrence);
      delete state.attempt;
      if (state.full || state.pending.size > 0) void wake?.(definition.sourceInstanceId);
    },
    async retire({ context, definitions }) {
      const materialization = context.materialization;
      const current = new Set(definitions.flatMap(definition =>
        materialization !== undefined && definition.observationTransport.kind === 'checkpointedPull'
          && arePluginMachineMaterializationRefsEqual(materialization, definition.observationTransport.watcherMaterializationRef)
          ? [stateKey(definition)] : []));
      for (const id of active.keys()) if (!current.has(id)) active.delete(id);
      syncSubscriptions();
      return { complete: true };
    },
    retryAt: () => null,
  };
}

async function runTaskEvents(context: BackgroundServiceContext): Promise<void> {
  await runCheckpointedPluginEventObserverV1({ context, source: createTaskEventSourceAdapter(context.services.events.host) });
}
export const taskEventBackgroundServices = [
  { declaration: { id: 'task-events', title: 'Task Events', placement: 'daemon' as const }, runner: runTaskEvents },
];
