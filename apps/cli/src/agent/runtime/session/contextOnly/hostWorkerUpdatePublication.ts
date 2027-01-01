import type { TranscriptRawAgentEventV1, WorkerUpdateV1 } from '@happier-dev/protocol';
import type { WorkerUpdateFollowMatchV1 } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { getSessionCommittedTranscriptLocalIds } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { commitRuntimeSessionEvent } from '../transcripts/publishRuntimeSessionEvent';

type WorkerEvent = Readonly<{
  localId: string;
  update: WorkerUpdateV1;
  followMatches?: readonly WorkerUpdateFollowMatchV1[];
  followInputLocalId?: string;
}>;

/** The intake owns card publication independently of native input admission. */
export function createHostWorkerUpdatePublication(params: Readonly<{
  getSession: () => ApiSessionClient;
  agentId: string;
  onWorkerUpdate?: (event: WorkerEvent) => void;
}>) {
  let releaseSource: (() => void) | undefined;
  const commitHostEvent = async (localId: string, event: TranscriptRawAgentEventV1,
    options?: Pick<Parameters<typeof commitRuntimeSessionEvent>[0], 'awaitDelivery' | 'retainOnPersistenceFailure'>): Promise<void> => {
    const session = params.getSession();
    const committed = getSessionCommittedTranscriptLocalIds(session);
    if (committed.has(localId)) return;
    await commitRuntimeSessionEvent({ session, agentId: params.agentId, localId, event, ...options });
    committed.add(localId);
  };
  const commitWorkerUpdateEvents = async (events: readonly WorkerEvent[], options: Readonly<{
    followWakeEventLocalId?: string;
    awaitDelivery?: false;
  }> = {}): Promise<void> => {
    for (const event of events) {
      await commitHostEvent(event.localId, { type: 'worker-update', update: event.update,
        ...(event.followMatches?.length ? { followMatches: [...event.followMatches] } : {}),
        ...(event.followInputLocalId ? { followInputLocalId: event.followInputLocalId } : {}),
        ...(options.followWakeEventLocalId ? { followWakeEventLocalId: options.followWakeEventLocalId } : {}) }, options);
    }
  };
  return {
    commitHostEvent,
    commitWorkerUpdateEvents,
    async commitContextOnlyWorkerEvents(localId: string, events: readonly WorkerEvent[], fallback: TranscriptRawAgentEventV1,
      followWakeEventLocalId?: string): Promise<void> {
      if (!events.some(event => event.localId === localId)) await commitHostEvent(localId, fallback);
      await commitWorkerUpdateEvents(events, followWakeEventLocalId ? { followWakeEventLocalId } : undefined);
    },
    bind(session: ApiSessionClient): void {
      releaseSource?.();
      releaseSource = session.subscribeExecutionRunWorkerUpdates?.(async event => {
        if (params.getSession() !== session) return;
        params.onWorkerUpdate?.(event);
        // The child's retained outcome can finish after local card custody.
        // Home delivery continues from the Session journal.
        await commitWorkerUpdateEvents([event], { awaitDelivery: false });
      });
    },
    dispose(): void { releaseSource?.(); releaseSource = undefined; },
  };
}
