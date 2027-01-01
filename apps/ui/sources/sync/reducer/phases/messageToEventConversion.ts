import type { AgentEvent, NormalizedMessage, UsageData } from '../../typesRaw';
import { isRecoveredHistoryTranscriptObservationProvenance } from '@happier-dev/protocol';
import type { ReducerState } from '../reducer';
import { parseMessageAsEvent } from '../messageToEvent';
import { setThinkingMergeCursor } from '../helpers/mergeCursors';
import { normalizeTranscriptSeq, type TranscriptOrderFields } from '../../domains/messages/transcriptOrdering';
import {
  readAcpToolCallSnapshotRevision,
  readMessageToolSnapshotRevision,
} from '../helpers/toolCallSnapshotRevision';

export function runMessageToEventConversion({
  state,
  nonSidechainMessages,
  changed,
  allocateId,
  processUsageData,
  enableLogging,
}: {
  state: ReducerState;
  nonSidechainMessages: NormalizedMessage[];
  changed: Set<string>;
  allocateId: () => string;
  processUsageData: (state: ReducerState, usage: UsageData, row: TranscriptOrderFields) => void;
  enableLogging: boolean;
}): {
  nonSidechainMessages: NormalizedMessage[];
  incomingToolIds: Set<string>;
  incomingToolResultIds: Set<string>;
  hasReadyEvent: boolean;
  readyEventSeqs: number[];
  latestReadyEventSeq: number | null;
  readyAt: number | null;
} {
  //
  // Phase 0.5: Message-to-Event Conversion
  // Convert certain messages to events before normal processing
  //

  if (enableLogging) {
    console.log(`[REDUCER] Phase 0.5: Message-to-Event Conversion`);
  }

  const messagesToProcess: NormalizedMessage[] = [];
  const convertedEvents: { message: NormalizedMessage; event: AgentEvent }[] = [];
  let hasReadyEvent = false;
  const readyEventSeqs: number[] = [];
  let latestReadyEventSeq: number | null = null;
  let readyAt: number | null = null;

  for (const msg of nonSidechainMessages) {
    const isRecoveredHistory = isRecoveredHistoryTranscriptObservationProvenance(
      msg.transcriptObservationProvenance,
    );
    // Check if we've already processed this message
    if (!isRecoveredHistory && msg.role === 'user' && msg.localId && state.localIds.has(msg.localId)) {
      continue;
    }
    if (state.messageIds.has(msg.id)) {
      const existingMessageId = state.messageIds.get(msg.id) ?? null;
      const existingMessage = existingMessageId ? state.messages.get(existingMessageId) ?? null : null;
      const incomingRevision = readMessageToolSnapshotRevision(msg);
      const existingRevision = readAcpToolCallSnapshotRevision(existingMessage?.tool?.input);
      if (incomingRevision === null || existingRevision === null || incomingRevision <= existingRevision) {
        continue;
      }
    }

    // Filter out ready events completely - they should not create any message
    if (msg.role === 'event' && msg.content.type === 'ready') {
      // Mark as processed to prevent duplication but don't add to messages
      state.messageIds.set(msg.id, msg.id);
      if (!isRecoveredHistory) {
        hasReadyEvent = true;
        const seq = normalizeTranscriptSeq(msg.seq);
        if (seq !== null) {
          readyEventSeqs.push(seq);
          latestReadyEventSeq = latestReadyEventSeq === null ? seq : Math.max(latestReadyEventSeq, seq);
        }
        readyAt = readyAt === null ? msg.createdAt : Math.max(readyAt, msg.createdAt);
      }
      continue;
    }

    if (!isRecoveredHistory && msg.role === 'event') {
      const resetContext = msg.content.type === 'message' && msg.content.message === 'Context was reset';
      const completedCompaction =
        (msg.content.type === 'message' && msg.content.message === 'Compaction completed') ||
        (msg.content.type === 'context-compaction' && msg.content.phase === 'completed');
      if (resetContext) {
        state.latestTodos = { todos: [], timestamp: msg.createdAt };
      }
      if (resetContext || completedCompaction) {
        const postTokens = msg.content.type === 'context-compaction' ? msg.content.tokenCountAfter : undefined;
        const measuredCompaction = typeof postTokens === 'number' && Number.isFinite(postTokens) && postTokens >= 0;
        processUsageData(state, {
          input_tokens: 0,
          output_tokens: 0,
          ...(measuredCompaction ? { context_only: true, context_used_tokens: postTokens } : {}),
        }, msg);
      }
    }

    // Try to parse message as event
    const event = parseMessageAsEvent(msg);
    if (event) {
      if (enableLogging) {
        console.log(`[REDUCER] Converting message ${msg.id} to event:`, event);
      }
      convertedEvents.push({ message: msg, event });
      // Mark as processed to prevent duplication
      state.messageIds.set(msg.id, msg.id);
      if (
        !isRecoveredHistoryTranscriptObservationProvenance(msg.transcriptObservationProvenance)
        && msg.role === 'user'
        && msg.localId
      ) {
        state.localIds.set(msg.localId, msg.id);
      }
    } else {
      messagesToProcess.push(msg);
    }
  }

  // Process converted events immediately
  for (const { message, event } of convertedEvents) {
	    const mid = allocateId();
		    state.messages.set(mid, {
		      id: mid,
		      realID: message.id,
		      seq: normalizeTranscriptSeq(message.seq),
	      localId: message.localId ?? null,
	      role: 'agent',
	      createdAt: message.createdAt,
	      event: event,
	      tool: null,
      text: null,
	      meta: message.meta,
	    });
	    if (!isRecoveredHistoryTranscriptObservationProvenance(message.transcriptObservationProvenance)) {
	      setThinkingMergeCursor(state, null, 'message-to-event');
	    }
	    changed.add(mid);
	  }

  // Update nonSidechainMessages to only include messages that weren't converted
  nonSidechainMessages = messagesToProcess;

  // Build a set of incoming tool IDs for quick lookup
  const incomingToolIds = new Set<string>();
  const incomingToolResultIds = new Set<string>();
  for (const msg of nonSidechainMessages) {
    if (msg.role === 'agent') {
      for (const c of msg.content) {
        if (c.type === 'tool-call') {
          incomingToolIds.add(c.id);
        } else if (c.type === 'tool-result') {
          incomingToolResultIds.add(c.tool_use_id);
        }
      }
    }
  }

  return { nonSidechainMessages, incomingToolIds, incomingToolResultIds, hasReadyEvent, readyEventSeqs, latestReadyEventSeq, readyAt };
}
