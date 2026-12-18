import type { Dispatch, SetStateAction } from 'react';
import { readManagedGithubRepositoryEventV1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { McpUntrustedExternalEventEnvelopeV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { formatWorkflowFieldLabel } from '../presentation/workflowValuePresentation';
import { readWorkflowFolderEventFacts } from './workflowFolderEventFacts';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AutomationSessionLifecycleSubjectV1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { deriveAutomationOccurrenceKeyV1, type AutomationPluginEventOccurrenceEvidenceV1, type AutomationTriggerOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { WorkflowProjectTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { WorkflowActivityFact } from '@/sync/domains/workflows/workflowActivityTypes';
import { t } from '@/text';
import type { WorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { WorkflowTriggerEventOption } from '@/components/workflows/triggers/workflowTriggerStarts';
import { subjectStarterEventSeed } from '@/components/workflows/triggers/subjectTriggerStarters';
import { resolveWorkflowProjectTargetOnMachine } from '@/components/workflows/screens/resolveContextualWorkflowTarget';
import {
  buildTriggerDefinition,
  isSessionLifecycleWhen,
  type SessionLifecycleWhen,
  type TriggerWhenValue,
} from '@/components/workflows/triggers/sessionTriggerForm';
import { formatTriggerSummary, readSessionLifecycleKind } from '@/components/workflows/triggers/formatTriggerSummary';
import { lowerTriggerSentenceStart } from '@/components/workflows/triggers/lowerTriggerSentenceStart';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { matchesPluginEventAutomationEditSeed, type PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import { buildConfiguredPluginEventAutomationTriggerInput } from '@/components/automations/editor/pluginEventAutomationDraft';

/** Selected Event facts from the private occurrence. Do not use the current source configuration to describe history. */
export function readWorkflowPrivateEventFacts({ eventRef, payload }: AutomationPluginEventOccurrenceEvidenceV1) {
  const folder = readWorkflowFolderEventFacts({ eventRef, payload });
  const fields: Record<string, unknown> = folder ?? {};
  if (!folder) {
    if (!isJsonObject(payload)) return [];
    const github = readManagedGithubRepositoryEventV1(eventRef);
    if (github !== null) {
      fields.repository = isJsonObject(payload.repository) ? payload.repository.nameWithOwner : undefined;
      if (github === 'pull_request' && isJsonObject(payload.pullRequest)) {
        const { author, headRef, baseRef } = payload.pullRequest;
        fields.author = isJsonObject(author) ? author.login : undefined;
        fields.branch = headRef;
        fields.baseBranch = baseRef;
      }
      if (github === 'push') fields.ref = payload.ref;
    } else if (eventRef.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1) {
      const external = McpUntrustedExternalEventEnvelopeV1Schema.safeParse(payload);
      if (!external.success) return [];
      fields.event = external.data.name;
      if (isJsonObject(payload.data)) {
        const { reporter, priority, run, status, step } = payload.data;
        fields.reporter = isJsonObject(reporter) ? reporter.name : reporter;
        fields.priority = priority;
        fields.run = run;
        fields.status = status;
        fields.step = step;
      }
    }
  }
  return Object.entries(fields).flatMap(([key, value]) => typeof value === 'string' || typeof value === 'number'
    ? [{ key, label: formatWorkflowFieldLabel(key), value: String(value) }] : []);
}

/** The Events filter chips, in order: everything, then one chip per kind of fact the feed carries. */
export const WORKFLOW_EVENT_FILTERS = [
  'all',
  'session',
  'machine',
  'run',
] as const;
export type WorkflowEventFilter = (typeof WORKFLOW_EVENT_FILTERS)[number];

export function buildWorkflowEventFilterTabs(counts: Readonly<Record<WorkflowEventFilter, number>>) {
  return WORKFLOW_EVENT_FILTERS.map(id => ({
    id,
    label: t(`workflows.events.filters.${id}`),
    ...(id === 'all' || counts[id] === 0 ? {} : { count: String(counts[id]) }),
  }));
}

export function readWorkflowEventSessionId(fact: WorkflowActivityFact | undefined): string | null {
  if (fact?.kind === 'session') return fact.sessionId;
  if (fact?.coverage !== 'retained_cause' || fact.evidence.source.kind !== 'execution_run') return null;
  return fact.evidence.source.sessionId ?? null;
}

export function matchesWorkflowEventFilter(
  fact: WorkflowActivityFact,
  filter: WorkflowEventFilter,
): boolean {
  return filter === 'all' || fact.kind === filter;
}

/**
 * The trigger a fact can start: the Sessions start the trigger owner already authors ("A session starts", "A
 * turn starts", "A session is archived"), in any Session. Run facts use the existing exact-source lifecycle
 * trigger. Machine facts need declaration-owned setup before they can become a configured trigger.
 */
export function readWorkflowEventWhen(
  fact: WorkflowActivityFact,
  match?: WorkflowEventMatch | null,
  filter?: AutomationEventFilterV1 | null,
): TriggerWhenValue | null {
  if (fact.kind === 'run') return { kind: 'runLifecycle',
    source: fact.coverage === 'retained_cause' ? fact.evidence.source : { kind: 'workflow_run', runId: fact.runId }, condition: fact.event };
  if (fact.kind !== 'session') return null;
  const event = readSessionLifecycleEvent(fact);
  const kind = readSessionLifecycleKind([event]);
  return { kind, ...(kind === 'turnEnds' ? { events: [event] } : {}), ...(match ? { subject: match.subject } : {}),
    ...(filter ? { filter } : {}) };
}

function readSessionLifecycleEvent(fact: Extract<WorkflowActivityFact, { kind: 'session' }>) {
  return fact.event === 'started' ? 'sessionStarted' : fact.event === 'archived' ? 'sessionArchived' : fact.event;
}

/** The person may narrow one event to one of its declared Session lifecycle subjects. */
export type WorkflowEventMatch = Readonly<{ subject: AutomationSessionLifecycleSubjectV1; label: string }>;
export type WorkflowEventMatchKind = AutomationSessionLifecycleSubjectV1['kind'];
export type WorkflowEventMatchPick = Readonly<{ eventKey: string; kind: WorkflowEventMatchKind }>;
export type WorkflowEventMatchSelection = Readonly<{
  pickedSubject: WorkflowEventMatchPick | null;
  setPickedSubject: Dispatch<SetStateAction<WorkflowEventMatchPick | null>>;
}>;

export function readWorkflowEventTrigger(
  fact: WorkflowActivityFact,
  match?: WorkflowEventMatch | null,
): AutomationTriggerDefinitionInput | null {
  const when = readWorkflowEventWhen(fact, match);
  return when === null
    ? null
    : buildTriggerDefinition({ when, enabled: true, sessionId: null });
}

/** The event sentence shared by rows and seeded triggers. */
export function formatWorkflowMachineEventTitle(fact: Readonly<{ event: 'online' | 'offline' }>, machineName?: string | null): string {
  return t(fact.event === 'online' ? 'workflows.events.machineOnline' : 'workflows.events.machineOffline',
    { machine: machineName ?? t('workflows.events.someMachine') });
}

/**
 * Native facts stay unconfigured until the editor's Runs-on catalog can identify their Event. With `placement`
 * (read on the person's press), a Machine fact's draft starts on that same Machine, so its catalog names the
 * pending When; the place stays editable. Without a listed Machine and folder the draft stays unplaced.
 */
export function readWorkflowEventDeploymentEnvironment(fact: WorkflowActivityFact): DeploymentEnvironmentRefV1 | null {
  if (fact.kind !== 'deployment' || fact.homeServerIdentityId === null) return null;
  return { serverId: fact.homeServerIdentityId, projectSourceId: fact.projectSourceId, environmentId: fact.environmentId };
}

export function readWorkflowEventDraftIntent(
  fact: Parameters<typeof readWorkflowEventTrigger>[0],
  placement?: Omit<Parameters<typeof resolveWorkflowProjectTargetOnMachine>[0], 'machineId'>,
  match?: WorkflowEventMatch | null,
): Pick<WorkflowDefinitionDraftSeed, 'trigger' | 'nativeEvent' | 'eventSeed' | 'project'> | null {
  if (fact.kind === 'deployment') {
    const deploymentEnvironment = readWorkflowEventDeploymentEnvironment(fact);
    if (deploymentEnvironment === null) return null;
    const eventSeed = subjectStarterEventSeed('deploymentFailed', { deploymentEnvironment });
    return eventSeed === undefined ? null : { eventSeed };
  }
  if (fact.kind === 'machine') {
    const project = placement === undefined ? null
      : resolveWorkflowProjectTargetOnMachine({ ...placement, machineId: fact.machineId });
    return project === null ? { nativeEvent: fact } : { nativeEvent: fact, project };
  }
  const trigger = readWorkflowEventTrigger(fact, match);
  return trigger === null ? null : { trigger };
}

/** Use the existing source only while its retained occurrence still identifies the current configuration. */
export function readWorkflowPluginEventDraftIntent(
  fact: Extract<WorkflowActivityFact, { kind: 'pluginEvent' }>,
  seed: PluginEventAutomationEditSeed,
): Pick<WorkflowDefinitionDraftSeed, 'trigger' | 'definition' | 'project' | 'retainedEvent' | 'eventEditSeed'> | null {
  if (!matchesPluginEventAutomationEditSeed(seed, fact)) return null;
  const starter = getWorkflowStarterExamplesV1().find(example => example.eventSeed !== undefined
    && arePluginContributionIdentitiesEqual(example.eventSeed.eventRef, seed.eventRef));
  const retained = {
    ...(starter ? { definition: starter.definition } : {}),
    retainedEvent: {
      automationId: fact.automationId, runId: fact.runId, occurrenceKey: fact.cause.occurrenceKey,
      eventRef: seed.eventRef, sourceInstanceId: seed.source.sourceInstanceId, sourceContractVersion: seed.source.sourceContractVersion,
    },
  };
  if (seed.observation.kind === 'durablePush') {
    // Reopen the endpoint through its existing authoring owner; this read grants no writer input.
    return { ...retained, eventEditSeed: { ...seed, enabled: false } };
  }
  const trigger = buildConfiguredPluginEventAutomationTriggerInput({ ...seed, enabled: false, observationTransport: seed.observation });
  if (trigger === null) return null;
  // The folder starter reads a relative path in its Workflow workspace. Start it in the observed folder.
  const config = seed.source.sourceConfig;
  const project = starter?.key === 'summarize-arrived-file' ? WorkflowProjectTargetV1Schema.safeParse({
    machineId: seed.observation.watcherMaterializationRef.machineId,
    directory: config !== null && typeof config === 'object' && 'directoryPath' in config ? config.directoryPath : undefined,
  }) : null;
  return {
    ...retained,
    trigger,
    ...(project?.success ? { project: project.data } : {}),
  };
}

/**
 * "Make a workflow from this": a new workflow in the ordinary editor that already starts on the fact (its trigger, or a
 * Machine fact's native seed on that Machine). The editor owns Save (`workflow.definition.create`).
 */
export function prepareWorkflowEventEditorEntry(
  fact: Parameters<typeof readWorkflowEventTrigger>[0],
  name: string,
  lifetime: ServerAccountScopeLifetime,
  placement?: Parameters<typeof readWorkflowEventDraftIntent>[1],
  match?: WorkflowEventMatch | null,
): ReturnType<typeof prepareWorkflowSentenceEditorEntry> {
  const seed = readWorkflowEventDraftIntent(fact, placement, match);
  return seed === null ? null : prepareWorkflowSentenceEditorEntry({ name, ...seed }, lifetime);
}

/**
 * The start "Add to a workflow…" links to a saved workflow: a Session start, which the trigger editor offers as is.
 * A Run's exact source and a Machine's native setup are authored in the editor (Make a workflow), never linked blind.
 */
export function readWorkflowEventLinkWhen(fact: WorkflowActivityFact, match?: WorkflowEventMatch | null): SessionLifecycleWhen | null {
  const when = readWorkflowEventWhen(fact, match);
  return when !== null && isSessionLifecycleWhen(when) ? when : null;
}

function readWorkflowEventStartClause(fact: WorkflowActivityFact, match: WorkflowEventMatch | null | undefined, machineName?: string): string | null {
  if (fact.kind === 'machine') return t(fact.event === 'online' ? 'workflows.events.whenMachineOnline' : 'workflows.events.whenMachineOffline',
    { machine: machineName ?? t('workflows.events.someMachine') });
  const trigger = readWorkflowEventTrigger(fact);
  if (trigger === null || (trigger.kind !== 'sessionLifecycle' && trigger.kind !== 'runLifecycle')) return null;
  const useUnscopedSessionStart = fact.kind === 'session' && fact.event === 'started' && !match;
  return lowerTriggerSentenceStart(useUnscopedSessionStart
    ? t('workflows.events.whenASessionStarts') : formatTriggerSummary(trigger, { form: 'clause' }));
}

export function readWorkflowEventStartsLine(fact: WorkflowActivityFact, match: WorkflowEventMatch | null | undefined, machineName?: string): string | null {
  const when = readWorkflowEventStartClause(fact, match, machineName);
  if (when === null) return null;
  return fact.kind === 'session' && match
    ? t('workflows.events.wouldStartInSession', { when, session: match.label })
    : t('workflows.events.wouldStart', { when });
}

export function readWorkflowEventAddsLine(fact: WorkflowActivityFact, match: WorkflowEventMatch | null | undefined, machineName?: string): string | null {
  const when = readWorkflowEventStartClause(fact, match, machineName);
  if (when === null) return null;
  return fact.kind === 'session' && match
    ? t('workflows.events.addsInSession', { when, session: match.label })
    : t('workflows.events.adds', { when });
}

/** Authoring intent only: the ordinary Event setup Action acquires source identity and cursor. */
export function readWorkflowEventDraftSeed(
  fact: Parameters<typeof readWorkflowEventTrigger>[0],
  catalog: Readonly<{ serverId: string | null; events: readonly Pick<WorkflowTriggerEventOption, 'eventRef' | 'automation' | 'payloadSchema'>[] }>,
): Readonly<{ setupRequired: true; trigger: null;
    subject: Extract<AutomationSubjectV1, { kind: 'machine' }>;
    eventSeed: NonNullable<WorkflowDefinitionDraftSeed['eventSeed']>; payloadSchema?: WorkflowDefinitionDraftSeed['payloadSchema'] }>
  | Readonly<{ setupRequired: false; trigger: AutomationTriggerDefinitionInput }>
  | null {
  if (fact.kind !== 'machine') {
    const trigger = readWorkflowEventTrigger(fact);
    return trigger === null ? null : { setupRequired: false, trigger };
  }
  if (catalog.serverId === null) return null;
  const matching = catalog.events.filter(event => event.automation?.source.nativeActivity?.kind === 'machinePresence'
    && event.automation.source.nativeActivity.transition === fact.event);
  // A shortcut cannot choose between independently declared Events on the person's behalf.
  if (matching.length !== 1) return null;
  const event = matching[0];
  return { setupRequired: true, trigger: null, payloadSchema: event.payloadSchema,
    subject: { kind: 'machine', serverId: catalog.serverId, machineId: fact.machineId },
    eventSeed: { eventRef: event.eventRef,
      setupInput: { v: 1, serverId: catalog.serverId, machineId: fact.machineId } } };
}

/** The occurrence owner decides identity; timestamps are never proximity joins. */
function readWorkflowEventOccurrence(fact: WorkflowActivityFact): AutomationTriggerOccurrenceEvidenceV1 | null {
  if (fact.coverage === 'retained_cause') return fact.evidence;
  const base = { v: 1, occurredAt: fact.occurredAt } as const;
  if (fact.kind === 'run') return { ...base, kind: 'runLifecycle',
    source: { kind: 'workflow_run', runId: fact.runId }, condition: fact.event, sourceRevision: fact.sourceRevision };
  if (fact.kind !== 'session') return null;
  switch (fact.event) {
    case 'started': return { ...base, kind: 'sessionLifecycle', event: 'sessionStarted', sourceSessionId: fact.sessionId };
    case 'archived': return { ...base, kind: 'sessionLifecycle', event: 'sessionArchived', sourceSessionId: fact.sessionId };
    case 'userActionRequired': return fact.requestId === undefined ? null : {
      ...base, kind: 'sessionLifecycle', event: fact.event, sourceSessionId: fact.sessionId,
      sourceTurnId: fact.turnId, requestId: fact.requestId, requestKind: fact.requestKind };
    default: return { ...base, kind: 'sessionLifecycle', event: fact.event,
      sourceSessionId: fact.sessionId, sourceTurnId: fact.turnId };
  }
}

/** Selected-detail join over the already demanded Run page; no body reads or feed-wide matching. */
export function readWorkflowEventStartedRuns<T extends Pick<WorkflowRunSummaryV1, 'origin'>>(
  fact: WorkflowActivityFact,
  runs: readonly T[],
): readonly T[] {
  if (fact.kind === 'pluginEvent') {
    const run = runs.find(({ origin }) => origin.kind === 'automation' && origin.automationId === fact.automationId
      && origin.cause?.kind === 'trigger' && origin.cause.occurrenceKey === fact.cause.occurrenceKey);
    return run === undefined ? [] : [run];
  }
  const evidence = readWorkflowEventOccurrence(fact);
  if (evidence === null) return [];
  return runs.filter(run => {
    const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
    return cause?.kind === 'trigger' && cause.occurrenceKey === deriveAutomationOccurrenceKeyV1({
      triggerId: cause.triggerId, evidence,
    });
  });
}
