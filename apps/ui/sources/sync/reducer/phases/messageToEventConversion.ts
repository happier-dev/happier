import type { AgentEvent, NormalizedMessage } from '../../typesRaw';
import { isRecoveredHistoryTranscriptObservationProvenance } from '@happier-dev/protocol';
import type { ReducerState } from '../reducer';
import { parseMessageAsEvent } from '../messageToEvent';
import { setThinkingMergeCursor } from '../helpers/mergeCursors';
import { normalizeTranscriptSeq } from '../../domains/messages/transcriptOrdering';
import {
  readAcpToolCallSnapshotRevision,
  readMessageToolSnapshotRevision,
} from '../helpers/toolCallSnapshotRevision';

export function runMessageToEventConversion({
  state,
  nonSidechainMessages,
  changed,
  allocateId,
  enableLogging,
}: {
  state: ReducerState;
  nonSidechainMessages: NormalizedMessage[];
  changed: Set<string>;
  allocateId: () => string;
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

    // Handle context reset events - reset state and let the message be shown
    if (
      !isRecoveredHistory &&
      msg.role === 'event' &&
      msg.content.type === 'message' &&
      msg.content.message === 'Context was reset'
    ) {
      // Reset todos to empty array and reset usage to zero
      state.latestTodos = {
        todos: [],
        timestamp: msg.createdAt, // Use message timestamp, not current time
      };
      state.latestUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreation: 0,
        cacheRead: 0,
        contextSize: 0,
        contextSizeIsReported: false,
        ...(typeof state.latestUsage?.contextWindowTokens === 'number'
          ? { contextWindowTokens: state.latestUsage.contextWindowTokens }
          : {}),
        timestamp: msg.createdAt, // Use message timestamp to avoid blocking older usage data
      };
      // Don't continue - let the event be processed normally to create a message
    }

    // Handle compaction completed events - reset context but keep todos
    if (
      !isRecoveredHistory &&
      msg.role === 'event' &&
      (
        (msg.content.type === 'message' && msg.content.message === 'Compaction completed') ||
        (msg.content.type === 'context-compaction' && msg.content.phase === 'completed')
      )
    ) {
      // Reset usage/context to zero but keep todos unchanged
      state.latestUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreation: 0,
        cacheRead: 0,
        contextSize: 0,
        contextSizeIsReported: false,
        ...(typeof state.latestUsage?.contextWindowTokens === 'number'
          ? { contextWindowTokens: state.latestUsage.contextWindowTokens }
          : {}),
        timestamp: msg.createdAt, // Use message timestamp to avoid blocking older usage data
      };
      // Don't continue - let the event be processed normally to create a message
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
