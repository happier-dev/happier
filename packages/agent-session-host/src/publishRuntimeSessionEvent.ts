import { randomUUID } from 'node:crypto';

import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { getGeneratedSessionEventNoticePrefix } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import type { SessionTranscriptObservationProvenanceV1, TranscriptRawAgentEventV1 } from '@happier-dev/protocol';
import type { AgentTranscriptSessionEventPublicationResult } from '@happier-dev/plugin-sdk/agents/runtime';
import type { CommittedTranscriptAdmission } from './transcriptPort.js';

import { commitRequiredRuntimeTranscriptMessage, type RuntimeTranscriptProjectionSession } from './runtimeTranscriptCommit.js';

export async function publishRuntimeSessionEvent(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  agentId: string;
  event: TranscriptRawAgentEventV1;
}>): Promise<AgentTranscriptSessionEventPublicationResult> {
  await commitRuntimeSessionEvent({
    ...params,
    localId: `${getGeneratedSessionEventNoticePrefix(params.event)}${randomUUID()}`,
  });
  return Object.freeze({ status: 'custodied' });
}

export async function commitRuntimeSessionEvent(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  agentId: string;
  localId: string;
  event: TranscriptRawAgentEventV1;
  createdAt?: number;
  updatedAt?: number;
  meta?: Record<string, unknown>;
  provenance?: SessionTranscriptObservationProvenanceV1;
  admission?: CommittedTranscriptAdmission;
  awaitDelivery?: boolean;
  retainOnPersistenceFailure?: false;
}>): Promise<Readonly<{ localId: string; committedSequence?: number }>> {
  const event = TranscriptRawAgentEventV1Schema.parse(params.event);
  const localId = params.localId;
  if (localId.trim().length === 0) throw new Error('Runtime Session event local id must not be empty');
  const { committedSequence } = await commitRequiredRuntimeTranscriptMessage({
    session: params.session,
    provider: params.agentId,
    localId,
    body: {
      id: localId,
      type: 'event',
      data: event,
    },
    provenance: params.provenance ?? { kind: 'non_dependent', source: 'external' },
    eventKind: event.type,
    ...(params.createdAt === undefined ? {} : { createdAt: params.createdAt }),
    ...(params.updatedAt === undefined ? {} : { updatedAt: params.updatedAt }),
    ...(params.meta === undefined ? {} : { meta: params.meta }),
    ...(params.admission === undefined ? {} : { admission: params.admission }),
    ...(params.awaitDelivery === undefined ? {} : { awaitDelivery: params.awaitDelivery }),
    ...(params.retainOnPersistenceFailure === undefined ? {} : { retainOnPersistenceFailure: params.retainOnPersistenceFailure }),
  });
  return Object.freeze({ localId, ...(committedSequence === undefined ? {} : { committedSequence }) });
}
