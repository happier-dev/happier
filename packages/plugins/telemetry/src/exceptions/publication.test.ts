import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import type { ExceptionIssueRow } from './issueWriter.js';
import { createExceptionIssuePublisher } from './publication.js';
import { TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';

function makeActiveInstance(sourceInstanceId: string) {
  return {
    v: 1 as const,
    lifecycle: 'active' as const,
    configured: {
      v: 1 as const,
      instance: {
        source: TELEMETRY_EXCEPTION_SOURCE_V1,
        sourceInstanceId,
      },
      binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
      localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
      configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
    },
  };
}

function makeIssueRow(rowId: string): ExceptionIssueRow {
  return {
    rowId,
    revision: 3,
    value: {
      id: rowId,
      environmentId: 'env-prod',
      fingerprint: rowId,
      status: 'open' as const,
      title: 'TypeError: checkout failed',
      count: 4,
      firstSeenAtMs: 1_700_000_000_000,
      lastSeenAtMs: 1_700_000_010_000,
      asOfMs: 1_700_000_010_000,
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_010_000,
    },
  };
}

describe('createExceptionIssuePublisher cost contracts', () => {
  it('loads active source instances once for a batch and publishes each transition to both', async () => {
    const firstInstanceId = '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b20';
    const secondInstanceId = '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b21';
    const readInstances = vi.fn(async () => ({
      kind: 'read',
      status: 'complete',
      instances: [makeActiveInstance(firstInstanceId), makeActiveInstance(secondInstanceId)],
    }));
    const send = vi.fn(async (_notice: Parameters<PluginInvocationContext['services']['notifications']['send']>[0]) => ({
      notice: { id: 'notice-1' },
    }));
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: vi.fn(async (ref: { pluginId?: string; localId?: string } | string) => {
            if (typeof ref === 'object' && ref.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) {
              return readInstances();
            }
            return { ok: true };
          }),
        },
        notifications: { send },
        events: { admit: vi.fn(async () => ({ v: 1, admitted: true })) },
      },
    } as unknown as PluginInvocationContext;

    const batch = createExceptionIssuePublisher(context)();
    await Promise.all([
      batch({ phase: 'open', row: makeIssueRow('issue-fp-1'), regressed: false }),
      batch({ phase: 'open', row: makeIssueRow('issue-fp-2'), regressed: false }),
    ]);

    expect(readInstances).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.map(([notice]) => notice.clientRequestId).sort()).toEqual([
      `${firstInstanceId}:issue-fp-1:3`,
      `${firstInstanceId}:issue-fp-2:3`,
      `${secondInstanceId}:issue-fp-1:3`,
      `${secondInstanceId}:issue-fp-2:3`,
    ]);
  });
});
