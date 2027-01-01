import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import { createWorkflowRunCommittedNotificationHandler, createWorkflowRunReviewEntryNotificationHandler } from './dispatchWorkflowRunUpdateNotification';

describe('createWorkflowRunCommittedNotificationHandler', () => {
  it.each([['absent', 200, { follow: null }, true], ['disabled', 404, { error: 'feature_unavailable' }, true], ['unavailable', 503, { error: 'internal' }, false]] as const)(
    'keeps implicit Workflow notifications separate from %s Follow support', async (_kind, status, body, delivers) => {
      const transport = vi.spyOn(axios, 'get').mockResolvedValue({ status, data: { ...body, futureNotificationField: true } });
      const sendToAllDevicesAsync = vi.fn(async () => true);
      const channel = NotificationChannelRecordV1Schema.parse({ v: 1, kind: 'expo_push', id: 'push', enabled: true, topics: {} });
      try {
        const handler = createWorkflowRunCommittedNotificationHandler({ expoPushSender: { sendToAllDevicesAsync },
          getSettingsSnapshot: () => ({ settings: accountSettingsParse({}),
            notificationChannelCatalog: { status: 'ready', channels: [channel], revision: 1, diagnostics: [] } }),
          followSource: { token: 'token', serverHttpBaseUrl: 'https://home.test' } });
        await handler({ run: { id: `run-${status}` }, result: { state: 'failed' } });
        expect(transport).toHaveBeenCalledOnce();
        expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(delivers ? 1 : 0);
      } finally { transport.mockRestore(); }
    },
  );
  it('emits review required only for a durable held-entry event', async () => {
    const dispatch = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
    const params = { getSettingsSnapshot: () => ({ settings: null }), dispatch };
    const review = { invocationId: 'invocation-1', attempt: '1' };
    await createWorkflowRunReviewEntryNotificationHandler(params)({ runId: 'run-1', review });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ event: {
      topic: 'workflow_run_update', runId: 'run-1', updateKind: 'review_required', review,
    } }));
    dispatch.mockClear();
    await createWorkflowRunCommittedNotificationHandler(params)({ run: { id: 'run-1' }, result: { state: 'waiting_for_review' } });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it.each([
    ['succeeded', 'completed'],
    ['failed', 'failed'],
    ['outcome_uncertain', 'outcome_uncertain'],
    ['paused', 'paused'],
    ['interrupted', 'interrupted'],
  ] as const)('projects a committed %s result to %s', async (state, updateKind) => {
    const dispatch = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
    const handler = createWorkflowRunCommittedNotificationHandler({
      getSettingsSnapshot: () => ({ settings: null, settingsSecretsReadKeys: [] }),
      dispatch,
    });

    await handler({
      run: { id: 'run-1' },
      result: { state, reason: state === 'succeeded' ? undefined : 'private-or-provider-detail' },
    });

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      event: {
        topic: 'workflow_run_update',
        runId: 'run-1',
        updateKind,
      },
    }));
  });

  it.each([
    { state: 'cancelled' }, { state: 'waiting_for_review' }, { state: 'skipped' },
    // The person who declined knows how the Run ended.
    { state: 'failed', reason: 'approval_rejected' },
  ] as const)('does not emit a workflow update for $state settlement', async (result) => {
    const dispatch = vi.fn();
    const handler = createWorkflowRunCommittedNotificationHandler({
      getSettingsSnapshot: () => ({ settings: null, settingsSecretsReadKeys: [] }),
      dispatch,
    });

    await handler({ run: { id: 'run-1' }, result });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('preserves collect-outcomes success as completed with failures', async () => {
    const dispatch = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
    const handler = createWorkflowRunCommittedNotificationHandler({
      getSettingsSnapshot: () => ({ settings: null, settingsSecretsReadKeys: [] }),
      dispatch,
    });

    await handler({
      run: { id: 'run-1' },
      result: { state: 'succeeded', completedWithFailures: true },
    });

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      event: {
        topic: 'workflow_run_update',
        runId: 'run-1',
        updateKind: 'completed_with_failures',
      },
    }));
  });

  it('does not let notification delivery failure change an already committed Run outcome', async () => {
    const handler = createWorkflowRunCommittedNotificationHandler({
      getSettingsSnapshot: () => ({ settings: null, settingsSecretsReadKeys: [] }),
      dispatch: vi.fn(async () => {
        throw new Error('notification transport unavailable');
      }),
    });

    await expect(handler({ run: { id: 'run-1' }, result: { state: 'succeeded' } }))
      .resolves.toBeUndefined();
  });

  it('does not let notification settings lookup failure change an already committed Run outcome', async () => {
    const dispatch = vi.fn();
    const handler = createWorkflowRunCommittedNotificationHandler({
      getSettingsSnapshot: () => {
        throw new Error('settings unavailable');
      },
      dispatch,
    });

    await expect(handler({ run: { id: 'run-1' }, result: { state: 'failed' } }))
      .resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
