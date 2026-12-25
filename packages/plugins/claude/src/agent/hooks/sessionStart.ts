/**
 * Whether Claude's log for this `SessionStart` already holds an earlier conversation. `/branch` (`fork`) opens
 * a new log that starts with a copy of the old one, every record under its own old id.
 */
export function sessionStartKeepsConversation(payload: Readonly<Record<string, unknown>>): boolean {
  return payload.source === 'resume' || payload.source === 'fork';
}
