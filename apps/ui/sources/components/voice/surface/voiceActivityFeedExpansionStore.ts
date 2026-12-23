import { useSyncExternalStore } from 'react';

import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { readVoiceSpokenReplies } from '@/voice/settings/spokenReplies';

type ExpansionSnapshot = Readonly<{
  attemptId: string | null;
  /** The call the person typed into. */
  typedAttemptId: string | null;
  expanded: boolean;
  handled: boolean;
  manuallySuppressed: boolean;
}>;

const DEFAULT_SNAPSHOT: ExpansionSnapshot = Object.freeze({
  attemptId: null,
  typedAttemptId: null,
  expanded: false,
  handled: false,
  manuallySuppressed: false,
});

let snapshot = DEFAULT_SNAPSHOT;
const listeners = new Set<() => void>();

function publish(next: ExpansionSnapshot): void {
  if (next.attemptId === snapshot.attemptId
    && next.typedAttemptId === snapshot.typedAttemptId
    && next.expanded === snapshot.expanded
    && next.handled === snapshot.handled
    && next.manuallySuppressed === snapshot.manuallySuppressed) return;
  snapshot = Object.freeze(next);
  for (const listener of [...listeners]) listener();
}

export function getVoiceActivityFeedExpansionSnapshot(): ExpansionSnapshot {
  return snapshot;
}

export function subscribeToVoiceActivityFeedExpansion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVoiceActivityFeedExpansion(): ExpansionSnapshot {
  return useSyncExternalStore(
    subscribeToVoiceActivityFeedExpansion,
    getVoiceActivityFeedExpansionSnapshot,
    getVoiceActivityFeedExpansionSnapshot,
  );
}

export function reconcileVoiceActivityFeedExpansion(input: Readonly<{
  attemptId: string | null;
  feedEnabled: boolean;
  autoExpand: boolean;
}>): void {
  if (input.attemptId === null) {
    if (!input.feedEnabled && snapshot.expanded) publish({ ...snapshot, expanded: false });
    return;
  }
  if (snapshot.attemptId !== input.attemptId) {
    publish({
      attemptId: input.attemptId,
      typedAttemptId: null,
      expanded: input.feedEnabled && input.autoExpand,
      handled: true,
      manuallySuppressed: false,
    });
    return;
  }
  if (!input.feedEnabled && snapshot.expanded) publish({ ...snapshot, expanded: false });
}

export function setVoiceActivityFeedExpanded(expanded: boolean): void {
  publish({
    ...snapshot,
    expanded,
    manuallySuppressed: !expanded ? true : snapshot.manuallySuppressed,
  });
}

/** The person typed into this call: its turns are now read where they typed. */
export function noteVoiceTurnTyped(attemptId: string): void {
  if (snapshot.typedAttemptId === attemptId) return;
  publish({ ...snapshot, attemptId, typedAttemptId: attemptId, expanded: true, handled: true });
}

/**
 * Whether this call's turns can be read outside its conversation: "Show the transcript while
 * talking" decides for spoken calls, and an answer that comes only as text is always readable.
 */
export function areVoiceTurnsShown(voice: VoiceSettings, attemptId: string | null): boolean {
  return voice.ui.activityFeedEnabled || readVoiceSpokenReplies(voice) === 'off'
    || (attemptId !== null && snapshot.typedAttemptId === attemptId);
}

export function toggleVoiceActivityFeedExpansion(): void {
  setVoiceActivityFeedExpanded(!snapshot.expanded);
}

export function resetVoiceActivityFeedExpansionForTests(): void {
  snapshot = DEFAULT_SNAPSHOT;
  for (const listener of [...listeners]) listener();
}
