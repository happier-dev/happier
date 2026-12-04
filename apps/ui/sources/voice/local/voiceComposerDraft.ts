type DraftUpdater = (draft: string) => string;
type DraftConsumer = (update: DraftUpdater) => void;

const pendingTranscripts = new Map<string, string>();
const consumers = new Map<string, DraftConsumer>();

function deliverPendingTranscript(sessionId: string): void {
  const consume = consumers.get(sessionId);
  const text = pendingTranscripts.get(sessionId);
  if (!consume || !text) return;

  pendingTranscripts.delete(sessionId);
  consume((draft) => {
    const prefix = draft.trimEnd();
    return prefix ? prefix + ' ' + text : text;
  });
}

export function insertVoiceTranscriptIntoComposer(sessionId: string, transcript: string): void {
  const text = transcript.trim();
  if (!text) return;

  const pending = pendingTranscripts.get(sessionId);
  pendingTranscripts.set(sessionId, pending ? pending + ' ' + text : text);
  deliverPendingTranscript(sessionId);
}

export function subscribeToVoiceComposerDraft(sessionId: string, consume: DraftConsumer): () => void {
  // A transcript can arrive after the user has left the session. Deliver it when its composer returns.
  consumers.set(sessionId, consume);
  deliverPendingTranscript(sessionId);
  return () => {
    if (consumers.get(sessionId) === consume) consumers.delete(sessionId);
  };
}
