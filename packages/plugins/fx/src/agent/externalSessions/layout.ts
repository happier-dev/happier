export const FX_PROFILE_DIRECTORY = '.fx';
export const FX_SESSIONS_DIRECTORY = 'sessions';
export const FX_SESSION_ROOT = `${FX_PROFILE_DIRECTORY}/${FX_SESSIONS_DIRECTORY}`;
export const FX_CURRENT_SESSION_NAMESPACE = 'v2';
export const FX_CURRENT_TRANSCRIPT = 'log.jsonl';
export const FX_LEGACY_TRANSCRIPT = 'events.jsonl';
export const FX_LEGACY_METADATA = 'session.json';
export const FX_JOURNAL_INDEX = 'index.jsonl';
const FX_JOURNAL_INDEX_LOCK = 'index.lock';
export const FX_JOURNAL_BLOBS = 'blobs';

export function isFxSessionId(id: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..'
    && id.toLowerCase() !== FX_CURRENT_SESSION_NAMESPACE && id.length <= 255;
}

export function isFxJournalSessionId(id: string): boolean {
  return isFxSessionId(id) && !id.startsWith('.') && id !== FX_JOURNAL_INDEX && id !== FX_JOURNAL_INDEX_LOCK;
}
