import { sessionRuntimeScheduledWakesEqual, type AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

type ActivityEvent = Extract<AgentSessionRuntimeEvent, { kind: 'runtime-activity-snapshot' }>;
type RuntimeEndedEvent = Extract<AgentSessionRuntimeEvent, { kind: 'runtime-ended' }>;
type RuntimeEndedFact = Pick<RuntimeEndedEvent, 'cause' | 'retryable'>;
export type ClaudeRuntimeActivityProjection = Readonly<Pick<ActivityEvent, 'state' | 'activeCount' | 'scheduledWake'>>;

export type ClaudeRuntimeActivityPublisher = Readonly<{
  publish(projection: ClaudeRuntimeActivityProjection): Promise<void>;
  publishRuntimeEnded(fact: RuntimeEndedFact): void;
  subscribe(handler: (event: AgentSessionRuntimeEvent) => void): () => void;
}>;

export function createClaudeRuntimeActivityPublisher(params: Readonly<{
  sessionId: string;
}>): ClaudeRuntimeActivityPublisher {
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;
  let current: ClaudeRuntimeActivityProjection = { state: 'idle', activeCount: 0 };
  let publicationTail: Promise<void> = Promise.resolve();

  const stamp = () => ({
    sessionId: params.sessionId,
    emittedAtMs: Date.now(),
    sequence: sequence++,
  });
  const eventFor = (projection: ClaudeRuntimeActivityProjection): ActivityEvent => ({
    kind: 'runtime-activity-snapshot',
    ...stamp(),
    ...projection,
  });

  const emit = (event: AgentSessionRuntimeEvent): void => {
    let firstError: unknown;
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError !== undefined) throw firstError;
  };

  return Object.freeze({
    publish(projection) {
      const commit = async (): Promise<void> => {
        if (
          current.state === projection.state
          && current.activeCount === projection.activeCount
          && sessionRuntimeScheduledWakesEqual(current.scheduledWake, projection.scheduledWake)
        ) return;
        emit(eventFor(projection));
        current = projection;
      };
      const result = publicationTail.then(commit, commit);
      publicationTail = result.catch(() => undefined);
      return result;
    },
    publishRuntimeEnded(fact) {
      emit({ kind: 'runtime-ended', ...stamp(), ...fact });
    },
    subscribe(handler) {
      listeners.add(handler);
      handler(eventFor(current));
      return () => listeners.delete(handler);
    },
  });
}
