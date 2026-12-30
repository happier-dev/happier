import { describe, expect, it } from 'vitest';

import { agentEventAttentionImpact, agentEventLocalIdAttentionImpact, TranscriptRawAgentRecordV1Schema } from './transcriptRawRecordV1.js';
import { readSessionWorkEventV1, SESSION_WORK_EVENT_LOCAL_ID_PREFIX, SESSION_WORK_EVENT_SIDECAR_KEY, type SessionWorkEventV1 } from './sessionWorkEventV1.js';

const stopped: SessionWorkEventV1 = { v: 1, kind: 'stopped', accountId: 'nora', helpers: [{ name: 'Email', sessionId: 'email' }] };
const stored = (sidecar: unknown) => {
  const record = TranscriptRawAgentRecordV1Schema.parse({ type: 'event', id: 'line', data: {
    type: 'message', message: 'You stopped Email', [SESSION_WORK_EVENT_SIDECAR_KEY]: sidecar } });
  if (record.type !== 'event') throw new Error('Expected an event');
  return record.data;
};

describe('session work event', () => {
  it('comes back from a stored row', () => {
    expect(readSessionWorkEventV1(stored(stopped))).toEqual(stopped);
    const led: SessionWorkEventV1 = { ...stopped, kind: 'lead_changed', helpers: [{ name: 'Codex', sessionId: 'next' }] };
    expect(readSessionWorkEventV1(stored(led))).toEqual(led);
  });

  it('does not make the lead\'s chat unread, also where only its id can be read', () => {
    const none = agentEventLocalIdAttentionImpact(`${SESSION_WORK_EVENT_LOCAL_ID_PREFIX}1`);
    expect(none).toMatchObject({ affectsUnread: false });
    expect(agentEventAttentionImpact(stored(stopped))).toEqual(none);
    expect(agentEventAttentionImpact(stored({ ...stopped, v: 2 }))).not.toEqual(none);
  });

  it('leaves the plain sentence of a future or broken record readable', () => {
    for (const sidecar of [{ ...stopped, v: 2 }, { ...stopped, kind: 'sang' }, 'stopped']) {
      const event = stored(sidecar);
      expect(readSessionWorkEventV1(event)).toBeNull();
      expect(event).toMatchObject({ type: 'message', message: 'You stopped Email' });
    }
  });
});
