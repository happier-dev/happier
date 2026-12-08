import { describe, expect, it } from 'vitest';

import { readSessionEventActionV1, SESSION_EVENT_ACTION_SIDECAR_KEY } from './sessionEventActionV1.js';
import { TranscriptRawRecordV1Schema } from './transcriptRawRecordV1.js';

const url = 'https://accounts.google.com/signin/continue?plt=x';

function eventRecord(sidecar: unknown) {
  return {
    role: 'agent',
    content: { type: 'event', id: 'e1', data: { type: 'message', message: `Verify: ${url}`, [SESSION_EVENT_ACTION_SIDECAR_KEY]: sidecar } },
  };
}

describe('session notice action', () => {
  it('reads the link a notice carries', () => {
    const action = { kind: 'open_url', labelKey: 'verify_account', url };
    expect(readSessionEventActionV1({ type: 'message', message: 'x', [SESSION_EVENT_ACTION_SIDECAR_KEY]: action })).toEqual(action);
  });

  it('reads a continue-with-history action', () => {
    const action = { kind: 'continue_with_history' };
    expect(readSessionEventActionV1({ type: 'message', message: 'x', [SESSION_EVENT_ACTION_SIDECAR_KEY]: action })).toEqual(action);
  });

  it('ignores a malformed, unknown or non-web action and keeps the row parseable', () => {
    for (const sidecar of [
      { kind: 'open_url', url: 'javascript:alert(1)' },
      { kind: 'open_url' },
      { kind: 'continue_with_history', extra: true },
      { kind: 'future_action' },
      'nope',
    ]) {
      expect(readSessionEventActionV1({ type: 'message', [SESSION_EVENT_ACTION_SIDECAR_KEY]: sidecar })).toBeNull();
      expect(TranscriptRawRecordV1Schema.safeParse(eventRecord(sidecar)).success).toBe(true);
    }
  });
});
