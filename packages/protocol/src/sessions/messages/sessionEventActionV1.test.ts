import { describe, expect, it } from 'vitest';

import { readSessionEventOpenUrlActionV1, SESSION_EVENT_ACTION_SIDECAR_KEY } from './sessionEventActionV1.js';
import { TranscriptRawRecordV1Schema } from './transcriptRawRecordV1.js';
import { SessionRuntimeIssueV1Schema } from '../control/runtimeIssueV1.js';

const url = 'https://accounts.google.com/signin/continue?plt=x';

function eventRecord(sidecar: unknown) {
  return {
    role: 'agent',
    content: { type: 'event', id: 'e1', data: { type: 'message', message: `Verify: ${url}`, [SESSION_EVENT_ACTION_SIDECAR_KEY]: sidecar } },
  };
}

describe('session notice open-url action', () => {
  it('reads the link a notice carries through the stored transcript reader', () => {
    const action = { kind: 'open_url', labelKey: 'verify_account', url };
    const record = TranscriptRawRecordV1Schema.parse(eventRecord(action));
    expect(readSessionEventOpenUrlActionV1(record.content.type === 'event' ? record.content.data : null)).toEqual(action);
  });

  it('ignores a malformed or non-web link and keeps the row parseable', () => {
    for (const sidecar of [{ kind: 'open_url', url: 'javascript:alert(1)' }, { kind: 'open_url' }, 'nope']) {
      expect(readSessionEventOpenUrlActionV1({ type: 'message', [SESSION_EVENT_ACTION_SIDECAR_KEY]: sidecar })).toBeNull();
      expect(TranscriptRawRecordV1Schema.safeParse(eventRecord(sidecar)).success).toBe(true);
    }
  });

  it('is the shape a runtime issue carries as its usage-limit action', () => {
    const issue = SessionRuntimeIssueV1Schema.parse({
      v: 1, scope: 'primary_session', status: 'failed', code: 'acp_turn_failed', source: 'agent_status_error', occurredAt: 1,
      sanitizedPreview: 'Account verification required',
      usageLimit: { v: 1, quotaScope: 'account', recoverability: 'wait', resetAtMs: null, retryAfterMs: null,
        action: { kind: 'open_url', labelKey: 'verify_account', url } },
    });
    expect(readSessionEventOpenUrlActionV1({ [SESSION_EVENT_ACTION_SIDECAR_KEY]: issue.usageLimit?.action }))
      .toEqual({ kind: 'open_url', labelKey: 'verify_account', url });
  });
});
