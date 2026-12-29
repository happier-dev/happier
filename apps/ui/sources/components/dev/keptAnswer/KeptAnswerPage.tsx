import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { Message } from '@happier-dev/session-core/messages';
import type { PendingNativeAnswerRefusalV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { PendingMessagesTranscriptBlock } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { ToolTimelineRow } from '@/components/tools/shell/views/ToolTimelineRow';
import type { DiscardedPendingMessage } from '@/sync/domains/state/storageTypes';

type ToolCallMessage = Extract<Message, { kind: 'tool-call' }>;
type ToolCallInput = Readonly<{
  id: string;
  tool: string;
  input: unknown;
  permission: NonNullable<ToolCallMessage['tool']['permission']>;
}>;

/** A call that waits, or that took its answer, as the transcript holds it. */
export function specimenCall(props: ToolCallInput): ToolCallMessage {
  const pending = props.permission.status === 'pending';
  return {
    kind: 'tool-call', id: `dev-row:${props.id}`, localId: null, createdAt: 1, children: [],
    tool: { id: props.id, name: props.tool, input: props.input, state: pending ? 'running' : 'completed', createdAt: 1, startedAt: 1,
      completedAt: pending ? null : 2, description: null, permission: props.permission, ...(pending ? {} : { result: '' }) },
  } as ToolCallMessage;
}

const NO_PENDING = Object.freeze([]);

/** The answer the agent refused, as its Session's queue keeps it. */
function refusedAnswer(id: string, discardedReason: PendingNativeAnswerRefusalV1): DiscardedPendingMessage {
  return { id: `dev-refused:${id}`, localId: `dev-refused:${id}`, createdAt: 2, updatedAt: 3, text: '', rawRecord: null, source: 'server_pending',
    pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, discardedAt: 3, discardedReason };
}

/** Dev-only: the calls of a Session above its composer, so an answer the Home keeps is seen on the whole page. */
export function KeptAnswerPage(props: React.PropsWithChildren<Readonly<{
  calls: readonly ToolCallMessage[];
  refusedId?: string | null;
  refusal?: PendingNativeAnswerRefusalV1;
}>>) {
  const source = useSessionTranscriptSource();
  return (
    <View style={styles.page}>
      <View style={styles.transcript}>
        {props.calls.map((call) => (
          <ToolTimelineRow key={call.id} tool={call.tool} metadata={null} messageId={call.id}
            sessionId={source.sessionId} serverId={source.serverId ?? undefined} />
        ))}
        {props.refusedId ? (
          <PendingMessagesTranscriptBlock sessionId={source.sessionId} serverId={source.serverId}
            pendingMessages={NO_PENDING} discardedMessages={[refusedAnswer(props.refusedId, props.refusal ?? 'permission_response_invalid')]} />
        ) : null}
      </View>
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    width: '100%',
    gap: theme.space.s24,
  },
  transcript: {
    paddingHorizontal: theme.space.s8,
    gap: theme.space.s12,
  },
}));
