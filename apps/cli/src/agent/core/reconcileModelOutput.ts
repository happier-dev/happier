import type { AgentMessage } from './AgentBackend';

export type ModelOutputReconciliationState = {
  turnText: string;
  segmentText: string;
};

export type ModelOutputChange = Readonly<
  | { kind: 'none' }
  | { kind: 'append'; text: string }
  | { kind: 'replace'; scope: 'segment' | 'turn'; text: string }
>;

export function resetModelOutputSegment(state: ModelOutputReconciliationState): void {
  state.segmentText = '';
}

/**
 * Whether `msg` ends the current assistant segment. Streamed reasoning after visible text starts a
 * new model step, so the reply that follows is a new row; an authoritative reasoning snapshot only
 * restates the current message and never splits it.
 */
export function isModelOutputSegmentBoundary(
  msg: AgentMessage,
  state: Pick<ModelOutputReconciliationState, 'segmentText'>,
): boolean {
  switch (msg.type) {
    case 'event': {
      if (msg.name !== 'thinking' || !state.segmentText) return false;
      const payload = msg.payload;
      const text = payload && typeof payload === 'object' ? (payload as { text?: unknown }).text : undefined;
      return typeof text === 'string' && text.length > 0;
    }
    case 'tool-call':
    case 'tool-result':
    case 'fs-edit':
    case 'terminal-output':
    case 'patch-apply-begin':
    case 'patch-apply-end':
      return true;
    case 'status':
      return msg.status === 'starting' || msg.status === 'running';
    default:
      return false;
  }
}

/**
 * Reconcile a provider output message into one turn buffer and return its text operation.
 * Segment-scoped fullText is authoritative only for the current assistant segment; turn-scoped
 * fullText replaces the complete turn when it diverges from the accumulated response.
 */
export function reconcileModelOutput(
  state: ModelOutputReconciliationState,
  msg: Extract<AgentMessage, { type: 'model-output' }>,
): ModelOutputChange {
  let delta = typeof msg.textDelta === 'string' ? msg.textDelta : '';
  const fullText = typeof msg.fullText === 'string' ? msg.fullText : '';

  if (!delta && fullText) {
    const fullTextScope = msg.fullTextScope ?? 'turn';
    const reconciledText = fullTextScope === 'segment' ? state.segmentText : state.turnText;
    if (fullText.startsWith(reconciledText)) {
      delta = fullText.slice(reconciledText.length);
    } else {
      const retainedPrefix = state.turnText.slice(0, state.turnText.length - state.segmentText.length);
      state.turnText = fullTextScope === 'segment' ? retainedPrefix + fullText : fullText;
      state.segmentText = fullTextScope === 'turn' && fullText.startsWith(retainedPrefix)
        ? fullText.slice(retainedPrefix.length)
        : fullText;
      return { kind: 'replace', scope: fullTextScope, text: fullText };
    }
  }

  if (delta) {
    state.turnText += delta;
    state.segmentText += delta;
  }
  return delta ? { kind: 'append', text: delta } : { kind: 'none' };
}
