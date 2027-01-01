import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';

export function readTriageTaskWorkerStopWord(state: SessionStateV1): string | undefined {
  return state.workStatus.state === 'stopped' ? state.workStatus.word : state.archivedStopWord;
}

const STOPPED_LABEL_KEY = 'plugins.triage.tasks.job.stopped';

export function describeTriageStoppedTask(word: string | undefined, text?: PluginTranslate): string {
  return word ?? text?.(STOPPED_LABEL_KEY, COPY.stopped) ?? COPY.stopped;
}

/** Only the host facts used by row status and grouping; detail labels remain full Session consumers. */
export type TriageAgentStateV1 = Readonly<Pick<SessionStateV1, 'lifecycle' | 'operational' | 'agent' | 'title'> & {
  workStatus: Pick<SessionStateV1['workStatus'], 'state' | 'bucket' | 'tone'>;
  workerStopWord?: string;
}>;

/**
 * The one sentence the story rail's agent step says about a linked Session's
 * live state (r0.42), read from the host's canonical Session awareness
 * projection. The host owns priority, tone and activity; this projection only
 * supplies Triage's story copy inside the host's chosen Work bucket.
 */
export type TriageAgentStatusV1 = Readonly<{
  /** Which of the status sentences this is, so a mark can follow the same decision as the words. */
  kind: TriageAgentStatusKindV1;
  labelKey: string;
  label: string;
  labelParams?: Readonly<Record<string, string>>;
  agent?: SessionStateV1['agent'];
  /** On a job's row: every agent at work in it, the one named above first. */
  agents?: readonly NonNullable<SessionStateV1['agent']>[];
  /** What the Session is about, in the host's words (the Agents lens says it after the state). */
  sessionTitle?: string;
  tone: SessionStateV1['workStatus']['tone'];
  /** The agent is working now; the status pulses (reduced motion keeps it still). */
  live: boolean;
}>;

const COPY = {
  permission: 'Needs your permission',
  action: 'Needs your attention',
  failed: 'Failed',
  working: 'Working',
  input: 'Waiting for your reply',
  ready: 'Finished',
  offline: 'Offline',
  archived: 'Archived',
  stopped: 'Stopped',
} as const;

export type TriageAgentStatusKindV1 = keyof typeof COPY;

function status(id: TriageAgentStatusKindV1, state: TriageAgentStateV1): TriageAgentStatusV1 {
  const namedAttention = state.agent !== undefined && state.workStatus.bucket === 'needs_you'
    && (id === 'permission' || id === 'action' || id === 'input');
  return {
    kind: id,
    labelKey: id === 'stopped' ? STOPPED_LABEL_KEY : `plugins.triage.surface.detail.agent.${namedAttention ? 'needsYou' : id}`,
    label: namedAttention ? '{agent} needs you' : COPY[id],
    ...(namedAttention ? { labelParams: { agent: state.agent!.displayName } } : {}),
    ...(state.agent === undefined ? {} : { agent: state.agent }),
    ...(state.title === undefined ? {} : { sessionTitle: state.title }),
    // One word, one colour: a failed Session the host also counts under what needs the reader stays red.
    tone: id === 'failed' ? 'danger' : state.workStatus.tone,
    live: state.workStatus.bucket === 'working',
  };
}

/** A resting Session can finish its turn while the Task still needs to be accepted. */
export function readRestingTriageTaskAgentStatusV1(agent: TriageAgentStatusV1 | null): TriageAgentStatusV1 | null {
  return agent?.kind === 'ready'
    ? { ...agent, kind: 'stopped', labelKey: STOPPED_LABEL_KEY, label: COPY.stopped }
    : null;
}

/** Where a linked Session works, as a reader names it: its worktree, else its project. */
export function readTriageSessionWhereV1(state: SessionStateV1 | null): string | undefined {
  return state?.workspace?.worktreeName ?? state?.workspace?.projectName;
}

export function describeTriageAgentStatusV1(state: TriageAgentStateV1): TriageAgentStatusV1 | null {
  switch (state.workStatus.bucket) {
    case 'working': return status('working', state);
    case 'offline': return status('offline', state);
    case 'needs_you':
      switch (state.operational) {
        case 'permission_required': return status('permission', state);
        case 'action_required': return status('action', state);
        case 'pending_input': return status('input', state);
        case 'failed': return status('failed', state);
        default: break;
      }
      break;
    case 'finished':
    case 'idle':
      if (state.lifecycle === 'archived') return status('archived', state);
      if (state.lifecycle === 'cancelled' || state.workStatus.state === 'stopped') return status('stopped', state);
      if (state.lifecycle === 'failed') return status('failed', state);
      if (state.operational === 'pending_input') return status('input', state);
      if (state.operational === 'ready') return status('ready', state);
      break;
  }
  return null;
}

/** Which linked Session a list row speaks for: the one asking for the reader, then one at work, then the first that can be said. */
const ROW_AGENT_PRIORITY: readonly SessionStateV1['workStatus']['bucket'][] = ['needs_you', 'working'];

/**
 * The one agent state a PRs & Issues row shows for all of its linked Sessions (the table's Agent column).
 * It reuses the story rail's sentence owner, so a row and its detail never word the same Session differently.
 */
export function readTriageEntryAgentStatusV1(states: readonly TriageAgentStateV1[]): TriageAgentStatusV1 | null {
  const state = readTriageEntryAgentStateV1(states);
  return state === undefined ? null : describeTriageAgentStatusV1(state);
}

/** A job's row speaks for all of its Sessions: the state that needs the reader most, beside each agent at work. */
export function readTriageJobAgentStatusV1(states: readonly TriageAgentStateV1[]): TriageAgentStatusV1 | null {
  const lead = readTriageEntryAgentStateV1(states);
  const shown = lead === undefined ? null : describeTriageAgentStatusV1(lead);
  if (shown === null) return null;
  const agents = new Map<string, NonNullable<SessionStateV1['agent']>>();
  for (const state of [lead!, ...states]) {
    if (state.agent !== undefined && ROW_AGENT_PRIORITY.includes(state.workStatus.bucket) && !agents.has(state.agent.displayName)) {
      agents.set(state.agent.displayName, state.agent);
    }
  }
  if (agents.size < 2) return shown;
  const { labelParams: _name, ...status } = shown;
  return { ...status, agents: [...agents.values()],
    ...(lead!.workStatus.bucket === 'needs_you' && shown.kind !== 'failed'
      ? { labelKey: 'plugins.triage.surface.detail.agent.asksYou', label: 'Asks you' } : {}) };
}

export function readTriageEntryAgentStateV1<T extends TriageAgentStateV1>(states: readonly T[]): T | undefined {
  for (const bucket of ROW_AGENT_PRIORITY) {
    const match = states.find((state) => state.workStatus.bucket === bucket);
    if (match !== undefined && describeTriageAgentStatusV1(match) !== null) return match;
  }
  // An archived Session is history: it speaks for the row only when nothing else can.
  return states.find(state => state.lifecycle !== 'archived' && describeTriageAgentStatusV1(state) !== null)
    ?? states.find(state => describeTriageAgentStatusV1(state) !== null);
}
